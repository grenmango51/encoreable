/**
 * One evidence pass: replay a rebuilt battle with the simulator hooked, and
 * remove every spread the verified part of it rules out. The simulator is
 * asked, per surviving spread and in the real position, at:
 *
 *   - every damage calculation. At the moment the real hit is computed, the same
 *     `getDamage` is run again for every surviving attacking and defending stat,
 *     under the dry-run guards `damageLadder` established: a
 *     cloned move, no dice consumed, no messages, state restored. The in-flight
 *     move is cloned, so weather, Helping Hand, screens and boosts are exactly
 *     the real ones. `modifyDamage` is memoised on the value it receives, since
 *     everything after that point is the same whatever the stats were: across
 *     the rows of one target and source state wherever no stat a row is handed
 *     is read outside the attacking and defending stat's own steps.
 *     `ENCOREABLE_VERIFY_ROWS` set runs every row that took a memoised value
 *     again in full, and throws where the two differ: a check of the memo.
 *   - every HP change. Each candidate carries the set of exact HP values it
 *     could be sitting on, because the replay shows the opponent only as a
 *     percentage. A change maps each value through every damage roll, and the
 *     line the log printed next keeps only what the simulator's own `getHealth`
 *     would have printed.
 *   - every held-item check, for a pinch Berry that fired or stayed uneaten.
 *
 * Speed order comes from `speed.mjs`. Where the simulator cannot be asked - an
 * HP change of unknown shape - the candidate may move anywhere the next printed
 * line allows, which loses precision and never eliminates a spread that fits.
 * With every guess pinned, the pass also names one exact HP path through the
 * verified turns and the damage roll behind each hit on it, which is what the
 * next round is handed.
 */

import { createRequire } from 'module';

import { battleLines, firstDivergence, maskTimestamps } from '../protocol.mjs';
import { install } from '../rng-control.mjs';
import {
  HP_FIELD, ROLLS, SOFT_PRETURN, cloneMove, couldDisguise, hpRank, identName, identSide, override, rememberEmptyHandlers, restoreItems as restoreItemsAsTaken,
  restoreMove, sameButHp, saveLog, snapItems as snapItemsAsTaken, setsIllusion, splitTurns, withDice,
} from '../reconstruct.mjs';
import {
  FLAT, KEYS, KEY_DIM, KEY_HP, SPAN, STAT_IDS, aliveOf, containsSpread, fullEvs, maskKeys, newTie, orderSpeeds, packBits, pairName, rangesOfValues, spreadCount,
  supported, tieHas, tieWords, valuesOf,
} from './knowledge.mjs';
import { attachSpeed } from './speed.mjs';
import { readBy } from './reader-stack.mjs';
import { groundingItemReads, itemEquivMap } from './equipment.mjs';
import { bigHit, count, costing, damageReading, eventsNow } from './census.mjs';

const require = createRequire(import.meta.url);
const { BattleStream, Pokemon, Side, toID } = require('pokemon-showdown');

// The simulator asks of every Pokemon on the field whether it has HP left -
// `Side.allies` keeps those that do - at nearly every event it runs. That says
// nothing about how much: a read of HP made inside it is not counted as a damage
// calculation reading HP, for every HP state a row is handed is at least 1
// (one that is not is never merged with another).
const LIVENESS = Symbol.for('encoreable.liveness');
let livenessDepth = 0;
{
  const allies = Side.prototype.allies;
  Side.prototype.allies = function (all, ...rest) {
    if (all) return allies.call(this, all, ...rest);
    livenessDepth++;
    try { return allies.call(this, all, ...rest); } finally { livenessDepth--; }
  };
  Side.prototype.allies[LIVENESS] = delta => { livenessDepth += delta; };
}

// A verifier runs the slow path in addition to the ordinary reading.
// Keep those events in the meter and out of the closed search's limits.
// A check inside another check only costs the difference once.
export let checkedRowEvents = 0;
// An HP-independent Damage answer avoids another simulator call.
// The search still receives the allowance that call would have earned,
// and the per-class limits charge its cost just as on a cold reading.
let sharedDamageEvents = 0;
export const readingEvents = () => eventsNow() - checkedRowEvents + sharedDamageEvents;
function checkRow(fn) {
  const start = readingEvents();
  try { return fn(); }
  finally {
    const cost = readingEvents() - start;
    checkedRowEvents += cost;
    count('row verification events', cost);
  }
}

export let reusedRowEvents = 0;
export const creditReused = (events) => { reusedRowEvents += events; };

export const { evidencePass, trainingEvidence, replayRaw, NATURE_STATS, NATURE_ITSELF, SURVIVAL } =
  reader({ SPAN, KEYS, KEY_DIM, KEY_HP, maskKeys });

// Only maximum HP needs a persistent coordinate. Each other stat has
// one class containing every stored value over all natures and inputs.
// The damage reader already tags each amount with the stored values that
// gave it. Its nature projection recovers the individual inputs per HP.
export const EV_INPUTS = 95;
// Simulator events this pass may take. It then stops at the next command
// with what it has proved.
const EV_BUDGET = 1_000_000;
const inputOf = set => Object.fromEntries(STAT_IDS.map(s =>
  [s, (set.ivs?.[s] ?? 31) + Math.floor((set.evs?.[s] ?? 0) / 4)]));
let evReader;
export async function evEvidence({ knowledge, natures, covered, holdDamage, linkedOrigins, ...options }) {
  const size = EV_INPUTS;
  if (!evReader) {
    const hp = Uint8Array.from({ length: size }, (_, i) => i);
    const zero = new Uint8Array(size);
    evReader = reader({ SPAN: size, KEYS: size, KEY_HP: hp, KEY_DIM: { def: zero, spd: zero },
      maskKeys: mask => Array.from(hp).filter(i => mask[i]), ev: true });
  }
  const inputs = new Map();
  // The first pass has already checked some HP displays and hits.
  // Keep the union of every input any surviving EV/IV pair supplies,
  // separately for each nature when the first pass distinguished them.
  const masks = new Map(), full = new Uint8Array(size).fill(1);
  const mask = pairs => {
    if (!pairs) return full;
    if (!masks.has(pairs)) {
      let support = 0n;
      for (const [ev, ivs] of pairs.entries()) support |= BigInt((ivs ?? 0xffffffff) >>> 0) << BigInt(ev >> 2);
      masks.set(pairs, support ? Uint8Array.from(full, (_, i) => Number((support >> BigInt(i)) & 1n)) : full);
    }
    return masks.get(pairs);
  };
  for (const [id, { known, pairs, conditional }] of knowledge) {
    const keys = mask(pairs?.hp).slice();
    const dom = Object.fromEntries(FLAT.map(s => [s, new Uint8Array(size).fill(1, 0, 1)]));
    const stats = Object.keys(pairs || {}).filter(s => s !== 'hp');
    const byNature = n => Object.fromEntries(stats.map(s => [s,
      mask(conditional?.[s]?.find(g => g.natures.includes(n))?.pairs || pairs[s])]));
    inputs.set(id, { known, keys, dom, ties: {},
      natures: known ? null : new Map(natures.map(n => [n, { keys, dom, inputs: byNature(n) }])) });
  }
  const start = eventsNow();
  const result = await evReader.evidencePass({ ...options, knowledge: inputs, cache: new Map(), simCache: new Map(),
    record: false, natureHits: { project: true, covered, holdDamage, linkedOrigins, until: start + EV_BUDGET } });
  count('EV shared reader events', eventsNow() - start);
  return result;
}

function reader({ SPAN, KEYS, KEY_DIM, KEY_HP, maskKeys, ev = false }) {
const investments = ev ? inputOf : set => fullEvs(set.evs);
const HP_BITS = 4096;
const INV_SPAN = 1 / SPAN;
// Multiple nature passes through the same scaffold can visit millions
// of HP groups. Keep the simulator answers in memo(), but bound the
// optional expansion into per-group transitions. A miss just decodes
// the same answers again. Charge a row even when it has zero pairs.
const TRANSITION_CACHE = 96 * 1024 * 1024;
const transitionCaches = new WeakMap();
function transitionCache(cache) {
  let state = transitionCaches.get(cache);
  if (!state) {
    state = { byHit: new Map(), remaining: TRANSITION_CACHE };
    transitionCaches.set(cache, state);
  }
  return state;
}
// Nature passes share a cache only within one input log. Bound this
// optional expansion separately from HP transitions, since each answer
// can hold the rolls for several different equipment assignments.
const alternativeCaches = new WeakMap();
// Work represented by a cache hit, estimated at the cost of the
// original query. Only for sizing subsequent closed-sheet searches.
// The event meter and grade still count actual dispatches only.
function alternativeRows(cache, signature) {
  let state = alternativeCaches.get(cache);
  if (!state) {
    state = { byHit: new Map(), remaining: 48 * 1024 * 1024 };
    alternativeCaches.set(cache, state);
  }
  let rows = state.byHit.get(signature);
  if (!rows && state.remaining > 0) {
    state.remaining -= 160 + 2 * signature.length;
    rows = new Map();
    state.byHit.set(signature, rows);
  }
  return { state, rows };
}
let zeroBuf = new Uint8Array(65536);
const zeroBytes = (n) => {
  if (n > zeroBuf.length) zeroBuf = new Uint8Array(Math.max(n, zeroBuf.length * 2));
  return zeroBuf.subarray(0, n);
};
// A check of the memoised damage rows, never a verdict (`dryRow`'s callers).
let VERIFY_ROWS = false;
const verifyRows = () => !!globalThis.process?.env?.ENCOREABLE_VERIFY_ROWS;
// The hidden items and abilities a dry run is being asked under right now
// (`withHidden`): putting a Pokemon's items back as a snapshot took them puts
// the one asked under back, fresh, not the rebuild's.
const hiddenInForce = [];
// Reads of a Pokemon's item or ability made here, not by the simulator: never
// counted as the simulator asking it (`attachInference`'s read watch).
let ownReads = 0;
const ownReadItem = p => { ownReads++; try { return p.item; } finally { ownReads--; } };
const ownReadAbility = p => { ownReads++; try { return p.ability; } finally { ownReads--; } };
// Speed tables from speed.mjs are immutable Float64Arrays shared across
// natures that have the same Speed modifier. Convert each table to a plain
// Array once and reuse the packed nature map so result() avoids allocating
// 25 fresh copies per speed order and downstream WeakMap caches stay warm.
const PACKED_SPEED_TABLE = new WeakMap();
const packSpeedTable = t => {
  if (!t || typeof t !== 'object') return t;
  let arr = PACKED_SPEED_TABLE.get(t);
  if (!arr) {
    arr = Array.from(t);
    PACKED_SPEED_TABLE.set(t, arr);
  }
  return arr;
};
const PACKED_NATURE_TABLES = new WeakMap();
const packNatureTables = by => {
  if (!by) return undefined;
  let packed = PACKED_NATURE_TABLES.get(by);
  if (!packed) {
    packed = {};
    for (const n in by) packed[n] = packSpeedTable(by[n]);
    PACKED_NATURE_TABLES.set(by, packed);
  }
  return packed;
};
// Where this program's own modules are (`scripts/lib/`): a read made there is
// not the simulator's. Null unless this module's own stack frames name it
// there (a bundle names another place, or a made-up one).
const OWN_DIR = (() => {
  try {
    const here = import.meta.url;
    const url = new URL('..', here);
    if (url.protocol !== 'file:' || url.pathname === '/' || typeof Error.captureStackTrace !== 'function') return null;
    const at = {};
    Error.captureStackTrace(at);
    return typeof at.stack === 'string' && at.stack.split('\n')[1]?.includes(here) ? [url.href] : null;
  } catch { return null; }
})();
function restoreItems(snap) {
  ownReads++;
  try {
    restoreItemsAsTaken(snap);
    for (const h of hiddenInForce) {
      if (!snap.some(([p]) => p === h.p)) continue;
      h.p[h.key] = h.id;
      h.p[h.stateKey] = Object.assign(Object.create(h.proto), h.fresh);
    }
  } finally {
    ownReads--;
  }
}
function snapItems(list) {
  ownReads++;
  try { return snapItemsAsTaken(list); } finally { ownReads--; }
}

const HIDDEN_DEBUG = !!globalThis.process?.env?.ENCOREABLE_HIDDEN_DEBUG;
// Closed readings must establish that an answer holds across the hidden
// candidates before sharing it with another pass. Open readings only ask
// under the scaffold's set. Keep their answers in separate caches, keyed by
// the logical hidden lists rather than object identity so later passes over
// the same equipment reuse them. A scout pass mutates `statefulItems` as a
// side effect and gets a fresh cache.
const HIDDEN_CACHE = Symbol('hidden evidence');
// Static Showdown dex/handler metadata caches shared across all passes.
const DEX_EFFECT_INFO = new WeakMap();
const FN_META = new WeakMap();
const COND_META = new WeakMap();
const MAXHP_HANDLERS = new WeakMap();
const HEAL_CALL_HANDLERS = new WeakMap();
// The entire body must be behind one truthy field of the move.
// Recheck the field at the simulator's callback, after preparation.
const FIELD_GUARD_RE = /^(?:onModifyMove\(|onBasePower\(\w+,\s*\w+,\s*\w+,\s*)(\w+)\)\s*\{\s*if\s*\(\s*\1\.(?:(\w+)|flags\[['"](\w+)['"]\])\s*\)\s*(?:\{[^{}]*\}|delete \1\.[^;{}]+;)\s*\}$/;
const MOVE_GUARD_RE = /^on(?:SourceModifyDamage|BasePower|ModifyAtk|ModifySpA)\(\w+,\s*\w+,\s*\w+,\s*(\w+)\)\s*\{\s*if\s*\(\s*\1\??\.(type|category)\s*===\s*['"](\w+)['"](?:\s*&&[^|{};?]+)?\)\s*\{(?:[^{}]|\{[^{}]*\})*\}\s*\}$/;
const EMPTY_STATE_GUARD_RE = /^on\w+\([^)]*\)\s*\{\s*if\s*\(\s*this\.effectState\.(\w+)\s*\)\s*\{(?:[^{}]|\{[^{}]*\})*\}\s*\}$/;
const STATEFUL_RE = /\b(?:effectState|abilityState|itemState)(?!\.target\b)/;
const SETS_FLAG_RE = /^\s*onDamage\s*\(\s*\w+\s*,\s*(\w+)(?:\s*,\s*\w+)*\s*\)\s*\{\s*\1\.(?:abilityState|itemState)\.\w+\s*=\s*(?:true|false)\s*;?\s*\}$/;
const ADDS_RE = /\.add(?:Volatile|SideCondition|SlotCondition|PseudoWeather)\(\s*(?:(['"])([^'"]+)\1)?/g;
const MAXHP_CHECK_RE = /\.maxhp\b/;
const HEAL_CALL_RE = /\bheal\s*\(/;
const PURE_RATIO_RE = /^\s*onModifyCritRatio\s*\(\s*(\w+)\s*\)\s*\{\s*return\s+\1\s*\+\s*\d+\s*;?\s*\}$/;
const ANNOUNCED_PRIO_RE = /^onFractionalPriority\(\w+,\s*(\w+),[^)]*\)\s*\{([^{}]*)\{\s*if\s*\(\1\.eatItem\(\)\)\s*\{\s*this\.add\(["']-activate["'],\s*\1,[^;]*\);\s*return\s+[\d.]+;?\s*\}\s*\}\s*\}$/;
const PURE_LOCK_AFTER_RE = /^onAfterMove\((\w+)\)\s*\{\s*\1\.addVolatile\(['"]([^'"]+)['"]\);\s*\}$/;
const PURE_LOCK_MODIFY_RE = /^\s*onModifyMove\s*\([^)]*\)\s*\{\s*\w+\.addVolatile\(\s*['"]([^'"]+)['"]\s*\)\s*;?\s*\}$/;
const PURE_BEFORE_VETO_RE = /\b(?:chainModify|modify|damage|heal|boost|sethp|setStatus|addVolatile|random|randomChance)\b|\bmove\.\w+\s*=/;
// Recognize a single constant modifier guarded only by the holder's
// displayed HP inputs and the move type. Showdown evaluates the test.
function hpModifier(src) {
  const m = /^(onModify\w+|onBasePower|onSourceModifyDamage)\(\w+,\s*(\w+)(?:,\s*(\w+),\s*(\w+))?\)\s*\{\s*if\s*\(([^(){};]+)\)\s*\{\s*(?:this\.debug\(["'][\w ]+["']\);\s*)?return this\.chainModify\([\d.]+\);\s*\}\s*\}$/.exec(src);
  if (!m || !m[5].includes('.hp')) return false;
  const holder = m[1] === 'onSourceModifyDamage' ? m[3] : m[2];
  const test = m[5].replace(/["']\w+["']/g, '').replace(/(\w+)\.(\w+)/g, (field, obj, key) =>
    (obj === holder && (key === 'hp' || key === 'maxhp') || obj === m[4] && key === 'type') ? '' : field);
  return /^[\s\d.<>=!&|*/+-]+$/.test(test);
}
// A power callback can be part of an ordinary dry row when it
// consults only public state or instrumented equipment questions.
// Account for every reference to the simulator and its arguments.
// A history field, a move slot, a stat, or passing a holder to
// another function leaves the power to the shared reader.
function publicPower(src) {
  const match = /^basePowerCallback\((\w+),\s*(\w+)(?:,\s*(\w+))?\)\s*\{([\s\S]*)\}$/.exec(src);
  if (!match) return false;
  const [, user, target, move, body] = match;
  const rest = body.replace(/\b(\w+)\.(\w+)(\(\)|\(["']\w+["']\))?/g, (expr, actor, key, call) => {
    if (actor === 'this' && key === 'debug') return '';
    if (actor === move && key === 'basePower' && !call) return '';
    if (actor !== user && actor !== target) return expr;
    if ((key === 'item' || key === 'status') && !call) return '';
    if (key === 'hasAbility' && call || (key === 'getWeight' || key === 'positiveBoosts') && call === '()') return '';
    return expr;
  });
  const locals = new Set(Array.from(body.matchAll(/\b(?:let|const) (\w+)\b/g), m => m[1]));
  const expression = rest.replace(/`[\w :]*\$\{(\w+)\}`/g, ' $1 ').replace(/["'][\w ]*["']/g, '')
    .replace(/\b(?:let|const|if|else|return)\b/g, '').replace(/\b\d+e\d+\b/g, '')
    .replace(/\b[a-zA-Z_]\w*\b/g, id => locals.has(id) ? '' : id);
  return /^[\s\d<>=!&|*/+();{}-]+$/.test(expression);
}
// Permit a single loop with an independent test of each Dex move.
// The simulator still supplies and runs the entire predicate.
function slotLocalDisable(fn) {
  const match = /^onDisableMove\((\w+)\)\s*\{\s*for\s*\(const (\w+) of \1\.moveSlots\)\s*\{\s*const (\w+) = this\.dex\.moves\.get\(\2\.id\);\s*if\s*\(([^()]*)\)\s*\{\s*\1\.disableMove\(\2\.id\);\s*\}\s*\}\s*\}$/.exec(String(fn));
  if (!match) return false;
  const test = match[4].replace(/["']\w+["']/g, '').replace(/(\w+)\.\w+/g, (field, obj) => obj === match[3] ? '' : field);
  return /^[\s=!&|]+$/.test(test);
}

// A Damage callback with a single guard comparing the amount and HP
// inputs can take the same path for many maxima. Recognise only a
// conjunction of comparisons and fixed chance calls. Entering the body
// must immediately make a call we watch. In that case run every query.
function comparesHealth(src) {
  const match = /^onDamage\((\w+),\s*(\w+),\s*\w+,\s*(\w+)\)\s*\{\s*if\s*\((.*?)\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*\}$/.exec(src);
  if (!match) return false;
  const [, amount, mon, effect, test, body] = match;
  const fields = new Set([amount, mon + '.hp', mon + '.maxhp']);
  if (!test.split(/\s*&&\s*/).every(term => {
    if (/^this\.randomChance\(\d+,\s*\d+\)$/.test(term)) return true;
    const pair = term.split(/\s*(?:===|!==|[<>]=?)\s*/);
    if (pair.length !== 2) return false;
    return pair.every(t => fields.has(t)) || (pair[0] === effect + '?.effectType' && /^["']\w+["']$/.test(pair[1]));
  })) return false;
  return /^\s*this\.add\(/.test(body) || /^\s*if\s*\(\s*(\w+)\.useItem\(\)/.exec(body)?.[1] === mon;
}
// Only the names in the simulator's own tests matter here. A missing
// flag or different type leaves the listener's entire body unreachable.
const TRY_FLAG = /^onTryHit\(\w+,\s*\w+,\s*(\w+)\)\s*\{\s*if\s*\(\s*\1\.flags\[['"](\w+)['"]\](?:\s*&&\s*\w+ !== \w+ && this\.dex\.getImmunity\(["']\w+["'],\s*\w+\))?\)\s*\{[^{}]*\}\s*\}$/;
const TRY_TYPE = /^onTryHit\((\w+),\s*(\w+),\s*(\w+)\)\s*\{\s*if\s*\(\s*(?:\1 !== \2 && )?\3\.type === ["'](\w+)["']\)\s*\{(?:[^{}]|\{[^{}]*\})*\}\s*\}$/;
const ONLY_ACCURACY = /^onModifyAccuracy\((\w+)\)\s*\{\s*if\s*\(typeof \1 !== ["']number["']\) return;\s*(?:this\.debug\(["'][^"']*["']\);\s*)?return this\.chainModify\(\[\d+,\s*\d+\]\);\s*\}$/;
function passedTest(name, fn, test) {
  if (name === 'onNegateImmunity') return fn === false;
  if (name === 'onModifyAccuracy') return ONLY_ACCURACY.test(String(fn));
  const flag = TRY_FLAG.exec(String(fn))?.[2];
  if (flag) return !test.flags.has(flag);
  const type = TRY_TYPE.exec(String(fn))?.[4];
  return type && !test.types.has(type);
}
// Two damage calculations may share a move. Allow only a modifier
// whose guard reads fields and whose result is a number, possibly
// selected from a constant array by the effect's own counter. No
// assignment to the move, to a holder or to an effect can pass.
function isolatedModifier(src) {
  const m = /^on\w+\(\w+(?:,\s*\w+)*\)\s*\{([\s\S]*)\}$/.exec(src);
  if (!m) return false;
  const remainder = m[1]
    .replace(/this\.debug\(["'][\w ]+["']\);/g, '')
    .replace(/this\.debug\(`[\w :]*\$\{\w+\[\w+\]\}\/\d+`\);/g, '')
    .replace(/const \w+ = \[(?:\d+,\s*)+\d+\];/g, '')
    .replace(/const \w+ = this\.effectState\.(\w+) > \d+ \? \d+ : this\.effectState\.\1;/g, '')
    .replace(/return this\.chainModify\((?:[\d.]+|\[(?:\d+|\w+\[\w+\]),\s*\d+\])\);/g, '')
    .replace(/\w+\.getMoveHitData\(\w+\)\.typeMod/g, '')
    .replace(/\w+\.(?:volatiles|flags)\[["']\w+["']\]/g, '')
    .replace(/\w+\.baseSpecies\.name\.startsWith\(["'][\w-]+["']\)/g, '')
    .replace(/(?:\[(?:["']\w+["'],\s*)*["']\w+["']\]\.includes\()?this\.toID\(\w+\.baseSpecies\.baseSpecies\)\)?/g, '')
    .replace(/\w+\.(?:baseSpecies|species)\.(?:num|name|nfe|baseSpecies)\b/g, '')
    .replace(/return critRatio \+ \d+;/g, '')
    .replace(/\w+\??\.(?:type|category|hp|maxhp|hasSheerForce|hasSheerForceBoost)\b/g, '')
    .replace(/this\.field\.isWeather\(["']\w+["']\)/g, '')
    .replace(/\bmove &&/g, '')
    .replace(/(?:\bif\b|\breturn;|===|!==|<=|>=|["']\w+["'])/g, '');
  return /^[\s(){}\d.<>!&|*/]+$/.test(remainder);
}

function getFnMeta(fn) {
  let meta = FN_META.get(fn);
  if (meta) return meta;
  const src = String(fn);
  const tg = MOVE_GUARD_RE.exec(src), field = FIELD_GUARD_RE.exec(src);
  const sg = EMPTY_STATE_GUARD_RE.exec(src);
  const lm = PURE_LOCK_MODIFY_RE.exec(src);
  let ap = false;
  const pm = ANNOUNCED_PRIO_RE.exec(src);
  if (pm && !src.includes('[silent]')) {
    const tests = pm[2].replace(/\breturn\s*;/g, '').replace(/\.hasAbility\(["']\w+["']\)/g, '');
    ap = !/\breturn\b|\b(?!if\b)\w+\s*\(|=(?!=)|\+\+|--/.test(tests.replace(/===|!==|<=|>=/g, ''));
  }
  meta = {
    moveGuard: tg ? { field: tg[2], value: tg[3] } :
      field ? { field: field[2] ? 'fields' : 'flags', value: field[2] || field[3] } : null,
    publicPower: publicPower(src),
    comparesHealth: comparesHealth(src),
    hpModifier: hpModifier(src),
    emptyStateGuard: sg ? sg[1] : null,
    stateful: STATEFUL_RE.test(src),
    setsFlag: SETS_FLAG_RE.test(src),
    announcedPriority: ap,
    pureRatio: PURE_RATIO_RE.test(src),
    pureLockCond: lm ? lm[1] : null,
  };
  FN_META.set(fn, meta);
  return meta;
}
function getCondMeta(c) {
  if (!c || typeof c !== 'object') return { pureBeforeMoveVeto: false, publicStart: false };
  let meta = COND_META.get(c);
  if (meta) return meta;
  const bm = c.onBeforeMove;
  const pureBeforeMoveVeto = typeof bm === 'function' && !PURE_BEFORE_VETO_RE.test(String(bm));
  const st = c.onStart;
  let publicStart = false;
  if (typeof st === 'function') {
    const s = String(st);
    publicStart = /this\.add\(\s*['"]-start['"]/.test(s) && !/\[silent\]/.test(s) && !/\bif\s*\([^)]*\)\s*(?:return\b|\{[^}]*return\b)/.test(s);
  }
  meta = { pureBeforeMoveVeto, publicStart };
  COND_META.set(c, meta);
  return meta;
}
function isPublicStartAbilityStatic(effect) {
  if (effect.effectType !== 'Ability' || typeof effect.onStart !== 'function') return false;
  const startSrc = String(effect.onStart);
  const writeAt = startSrc.search(/\bthis\.effectState\.\w+\s*=/);
  if (writeAt < 0) return false;
  const before = startSrc.slice(0, writeAt);
  const adds = [...before.matchAll(/\bthis\.add\(([^)]*)\)/g)];
  const pub = adds.findLast(m => !/\[silent\]/.test(m[1]));
  if (!pub || before.slice(pub.index).replace(/\$\{[^}]*\}/g, '').includes('}')) return false;
  for (const [k, v] of Object.entries(effect)) {
    if (k === 'onStart' || typeof v !== 'function') continue;
    const src = String(v);
    if (!STATEFUL_RE.test(src)) continue;
    for (const m of src.matchAll(/\b(?:effectState|abilityState)\.\w+\s*=(?!=)\s*([^;,\n}]+)/g)) {
      if (m[1].trim() !== 'false') return false;
    }
    if (/\b(?:effectState|abilityState)\.\w+\s*\+\+/.test(src)) return false;
  }
  return true;
}
function getDexInfoTable(dex, kind) {
  let pair = DEX_EFFECT_INFO.get(dex);
  if (!pair) DEX_EFFECT_INFO.set(dex, pair = { item: new Map(), ability: new Map(), guards: new Map() });
  return pair[kind];
}
function getDexEffectInfo(dex, kind, id) {
  const byId = getDexInfoTable(dex, kind);
  let info = byId.get(id);
  if (info) return info;
  const effect = kind === 'item' ? dex.items.get(id) : dex.abilities.get(id);
  const conds = new Set();
  const handlerSet = new Set();
  let unknownCond = false;
  for (const k in effect) {
    const v = effect[k];
    if (k.startsWith('on') && v !== undefined && v !== null) handlerSet.add(k);
    if (typeof v !== 'function') continue;
    for (const m of String(v).matchAll(ADDS_RE)) {
      if (m[2]) conds.add(dex.conditions.get(m[2])); else unknownCond = true;
    }
  }
  if ((effect.onStart !== undefined && effect.onStart !== null)
    || (effect.onAfterEntryHazard !== undefined && effect.onAfterEntryHazard !== null)) {
    handlerSet.add('onSwitchIn');
  }
  const condList = [...conds];
  for (let i = 0; i < condList.length; i++) {
    const c = condList[i];
    if (!c) continue;
    for (const k in c) {
      if (k.startsWith('on') && c[k] !== undefined && c[k] !== null) handlerSet.add(k);
    }
  }
  info = {
    effect,
    conds: condList,
    unknownCond,
    publicStart: kind === 'ability' && isPublicStartAbilityStatic(effect),
    hashKey: `#${kind}:${id}`,
    handlerNames: [...handlerSet],
  };
  byId.set(id, info);
  return info;
}
function hiddenCacheKey(hidden) {
  if (!hidden) return '';
  const parts = [];
  for (const id of Object.keys(hidden).sort()) {
    const e = hidden[id];
    if (!e) continue;
    if (e.statefulItems) return null;
    const items = e.items ? e.items.map(toID).join(',') : '';
    const abils = e.abilities ? e.abilities.map(toID).join(',') : '';
    if (items || abils) parts.push(`${id}:${items}/${abils}`);
  }
  return parts.join(';');
}
const UNRESOLVED_DRY = Symbol('dry answer depends on hidden equipment');
// A check of the hidden alternatives' shortcut, never a verdict: every row read
// under the alternatives that bore on it is checked to hold what each item and
// ability that could have been there, one slot at a time, deals.
const verifyHidden = () => !!globalThis.process?.env?.ENCOREABLE_VERIFY_HIDDEN;
// A check of trace-replayed passes against a full BattleStream pass.
let VERIFY_TRACE = false;
// A fleet worker can serve successive jobs with different verification
// settings. Read them at the pass boundary, outside the row loops.
function verificationFlags() {
  VERIFY_ROWS = !!globalThis.process?.env?.ENCOREABLE_VERIFY_ROWS;
  VERIFY_TRACE = !!globalThis.process?.env?.ENCOREABLE_VERIFY_TRACE;
}
/** The stats a nature moves, a bit each, and the nature read as itself. */
const NATURE_STATS = { atk: 1, def: 2, spa: 4, spd: 8, spe: 16 };
const NATURE_ITSELF = 32;
const verifyTrace = () => !!globalThis.process?.env?.ENCOREABLE_VERIFY_TRACE;
// Which (HP, value) pairs a row being decoded has had, marked with that
// decoding's number (the backward walk's `rowOf`).
const pairStamp = new Uint32Array(HP_BITS * SPAN);
// Each stamped pair's place in the list being built.
const pairSlot = new Int32Array(HP_BITS * SPAN);
let stamp = 0;
// The backward walk's later states by HP, for one key at a time: all zero
// between keys.
const byHpScratch = new Float64Array(HP_BITS + 2);
const byHpBool = new Uint8Array(HP_BITS + 2);
const hpStamp = new Uint32Array(HP_BITS);
const hpSlot = new Int32Array(HP_BITS);
let hStamp = 0;
const grpHpStamp = new Uint32Array(HP_BITS);
let gStamp = 0;
const mcStamp = new Uint32Array(HP_BITS * 2);
const mcSlot = new Int32Array(HP_BITS * 2);
let mStamp = 0;
const unionHpStamp = new Uint32Array(HP_BITS);
const unionHpLethal = new Uint8Array(HP_BITS);
const unionHpList = new Int32Array(HP_BITS);
let unionHpVer = 0;

// A transition row is immutable. Most walks only need the grouped
// masks, while a lethal mask needs every original pair in order. Make
// each representation only when it is actually read. Keeping seven
// arrays per row across a large trace can exhaust the JS heap.
const groupWords = new Uint32Array(2 * HP_BITS);
class DecodedRow {
  constructor(packs) {
    this.packs = packs;
    this.words = this.raw = this.unique = null;
  }

  // Two consecutive words per HP, in first-appearance order. The first
  // holds HP and the high bit (value 32), the second values 0–31.
  get groups() {
    if (this.words) return this.words;
    if (++hStamp >= 0xffffffff) { hpStamp.fill(0); hStamp = 1; }
    let n = 0;
    for (const p of this.packs) {
      const h2 = p & 4095;
      const v = (p >>> 12) % SPAN;
      if (hpStamp[h2] !== hStamp) {
        hpStamp[h2] = hStamp;
        hpSlot[h2] = n;
        groupWords[n++] = h2 << 1;
        groupWords[n++] = 0;
      }
      const slot = hpSlot[h2];
      if (v < 32) groupWords[slot + 1] |= 1 << v;
      else groupWords[slot] |= 1;
    }
    return this.words = groupWords.slice(0, n);
  }

  pairs(fatal) {
    const key = fatal ? 'raw' : 'unique';
    if (this[key]) return this[key];
    const after = new Uint16Array(this.packs.length);
    const at = new Uint8Array(this.packs.length);
    if (++stamp >= 0xffffffff) { pairStamp.fill(0); stamp = 1; }
    let n = 0;
    for (const p of this.packs) {
      const h2 = p & 4095;
      const v = (p >>> 12) % SPAN;
      const pair = h2 * SPAN + v;
      if (!fatal && pairStamp[pair] === stamp) continue;
      pairStamp[pair] = stamp;
      after[n] = h2;
      at[n++] = v;
    }
    return this[key] = n === this.packs.length ? { after, at } : { after: after.slice(0, n), at: at.slice(0, n) };
  }
}
const EMPTY_DECODED_ROW = new DecodedRow(new Int32Array(0));
const decodedRowCache = new WeakMap();
function decodeRowCached(packs) {
  if (!packs || !packs.length) return EMPTY_DECODED_ROW;
  let row = decodedRowCache.get(packs);
  if (!row) {
    row = new DecodedRow(packs);
    decodedRowCache.set(packs, row);
  }
  return row;
}
// A drain or recoil can read the amount of an earlier hit. A large
// transition row can occur under thousands of keys with different
// surviving HP lists. Filter it by the allowed amounts once, in roll
// order, then intersect each list separately. The allowance is local
// to this hit and this narrowing. A lethal mask still needs each roll.
function narrowDealtGroups(V, entry, vChange, ok, share) {
  const rows = new Map();
  const nextGroups = [];
  const memoG = new Map();
  for (const grp of V.chain.groups) {
    const hs = grp.parent.val;
    const now = grp.val;
    const hp = grp.hp;
    const gk = hp * SPAN + (vChange.dim ? grp[vChange.dim] : 0);
    let byNow = memoG.get(hs);
    if (!byNow) { byNow = new Map(); memoG.set(hs, byNow); }
    let byGk = byNow.get(now);
    if (!byGk) { byGk = new Map(); byNow.set(now, byGk); }
    let list = byGk.get(gk);
    if (list === undefined) {
      for (let x = 0; x < now.length; x++) byHpBool[now[x]] = 1;
      const out = new Set();
      const byHpSet = vChange.dealtByHp ? vChange.dealtByHp.get(hp) : null;
      for (let hi = 0; hi < hs.length && out.size < now.length; hi++) {
        const h = hs[hi];
        const g = gk * HP_BITS + h;
        const fatal = entry.survived ? vChange.lethal?.get(g) : null;
        const pairs = vChange.table.get(g) || [];
        if (share && !fatal && pairs.length >= 64) {
          let row = rows.get(pairs);
          if (!row || row.h !== h || row.byHpSet !== byHpSet) {
            const kept = new Set();
            for (let j = 0; j < pairs.length; j++) {
              const h2 = pairs[j] % HP_BITS;
              const v = Math.floor(pairs[j] / HP_BITS) % SPAN;
              if (ok.has(v * HP_BITS + h - h2) && (!vChange.dealtByHp || byHpSet?.has(h - h2))) kept.add(h2);
            }
            row = { h, byHpSet, kept: [...kept] };
            rows.set(pairs, row);
          }
          for (const h2 of row.kept) if (byHpBool[h2]) out.add(h2);
          continue;
        }
        for (let j = 0; j < pairs.length; j++) {
          if (fatal && !fatal[j]) continue;
          const h2 = fatal ? 1 : pairs[j] % HP_BITS;
          if (!byHpBool[h2]) continue;
          const v = Math.floor(pairs[j] / HP_BITS) % SPAN;
          if (ok.has(v * HP_BITS + h - h2) && (!vChange.dealtByHp || byHpSet?.has(h - h2))) out.add(h2);
        }
      }
      for (let x = 0; x < now.length; x++) byHpBool[now[x]] = 0;
      list = out.size ? (out.size === now.length ? now : [...out]) : null;
      byGk.set(gk, list);
    }
    if (list) nextGroups.push({ ...grp, val: list });
  }
  V.chain = new KeyChain(nextGroups);
}

// Scratch buffers for partitioning a KeyChain group by one stat dimension (0..32).
const splitCounts = new Int32Array(SPAN);
const splitOffsets = new Int32Array(SPAN + 1);
const splitCursor = new Int32Array(SPAN);
const splitBuf = new Int32Array(KEYS);
let nextChainId = 0;

/**
 * A Pokemon's live `(hp, def, spd)` keys and each one's reachable HP list,
 * stored as equivalence groups `{ hp, def, spd, val, keys, parent, parentChainId }`
 * that share one `val` and one parent group in the previous step. Exposes the
 * Map interface (`size`, `has`, `get`, `set`, `delete`, `keys`, iterator) so
 * callers that read per-key work unchanged while `apply`, `backward`,
 * `initChain`, `groupsOf` and `wholePaths` operate per group.
 */
class KeyChain {
  constructor(groups) {
    this.id = ++nextChainId;
    this.groups = groups;
    this._size = -1;
    this._byKey = null;
    this._ver = 0;
  }
  get size() {
    if (this._size < 0) {
      let n = 0;
      if (this.groups) {
        for (let i = 0; i < this.groups.length; i++) n += this.groups[i].keys.length;
      } else if (this._byKey) {
        for (let k = 0; k < KEYS; k++) if (this._byKey[k] !== undefined) n++;
      }
      this._size = n;
    }
    return this._size;
  }
  _ensureMap() {
    if (!this._byKey) {
      const arr = new Array(KEYS);
      for (let i = 0; i < this.groups.length; i++) {
        const g = this.groups[i];
        const ks = g.keys;
        const v = g.val;
        for (let j = 0; j < ks.length; j++) arr[ks[j]] = v;
      }
      this._byKey = arr;
    }
    return this._byKey;
  }
  has(k) { return this._ensureMap()[k] !== undefined; }
  get(k) { return this._ensureMap()[k]; }
  set(k, v) {
    const arr = this._ensureMap();
    if (arr[k] === undefined && this._size >= 0) this._size++;
    arr[k] = v;
    this.groups = null;
    this._ver++;
  }
  delete(k) {
    const arr = this._ensureMap();
    if (arr[k] === undefined) return false;
    arr[k] = undefined;
    this.groups = null;
    if (this._size >= 0) this._size--;
    this._ver++;
    return true;
  }
  toKeys() {
    const groups = this.groups;
    if (groups) {
      let total = 0;
      for (let i = 0; i < groups.length; i++) total += groups[i].keys.length;
      const out = new Int32Array(total);
      let pos = 0;
      for (let i = 0; i < groups.length; i++) {
        const ks = groups[i].keys;
        out.set(ks, pos);
        pos += ks.length;
      }
      return out;
    }
    const arr = this._byKey;
    const out = [];
    for (let k = 0; k < KEYS; k++) if (arr[k] !== undefined) out.push(k);
    return out;
  }
  *keys() {
    const groups = this.groups;
    if (groups) {
      for (let i = 0; i < groups.length; i++) {
        const ks = groups[i].keys;
        for (let j = 0; j < ks.length; j++) yield ks[j];
      }
    } else {
      const arr = this._byKey;
      for (let k = 0; k < KEYS; k++) if (arr[k] !== undefined) yield k;
    }
  }
  *[Symbol.iterator]() {
    const groups = this.groups;
    if (groups) {
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        const ks = g.keys;
        const v = g.val;
        for (let j = 0; j < ks.length; j++) yield [ks[j], v];
      }
    } else {
      const arr = this._byKey;
      for (let k = 0; k < KEYS; k++) if (arr[k] !== undefined) yield [k, arr[k]];
    }
  }
}

/**
 * Keep the groups from the first forward walk on later trips through the
 * same HP history. Each surviving group has one parent at every step. Its
 * members started with the same HP list and read the same row at every hit,
 * so a smaller set of source states or permitted HP cannot split them.
 * A per-key filter or tie can. Leave those histories to the ordinary walk.
 *
 * During pruning only the first key needs a row. Reattach all its siblings
 * at each step so later walks, links and cross-Pokemon reads still see every
 * key. Use the leaf partition throughout, even before the first hit that
 * distinguished two groups.
 */
function groupedHistory(rec) {
  const { groups } = rec.chain;
  if (!groups || rec.chain.size < 64 || groups.length * 2 > rec.chain.size) return null;
  for (const { pre, change } of rec.history) {
    if (!pre.groups || change.byKey || change.perKey || change.allowDims || change.allowGrid
      || (change.via?.rec === rec && !change.via.dim)
      || change.extras?.some(ex => ex.owner === rec.id && FLAT.includes(ex.stat))) return null;
  }
  const old = Array.from({ length: rec.history.length + 1 }, () => new Map());
  const leaves = new Map();
  for (const leaf of groups) {
    const key = leaf.keys[0];
    leaves.set(key, leaf);
    let node = leaf;
    for (let i = rec.history.length - 1; i >= 0; i--) {
      const { pre, change } = rec.history[i];
      if (!node.parent || node.parentChainId !== pre.id || (change.dim && !(node[change.dim] >= 0))) return null;
      old[i + 1].set(key, node.val);
      node = node.parent;
    }
    old[0].set(key, node.val);
  }
  let parentChainId = 0;
  const parents = new Map();
  const expand = (values) => {
    const next = [];
    for (const [k, val] of values) {
      const { hp, def, spd, keys } = leaves.get(k);
      const g = { hp, def, spd, val, keys, parent: parents.get(k) || null, parentChainId };
      next.push(g);
      parents.set(k, g);
    }
    const out = new KeyChain(next);
    parentChainId = out.id;
    return out;
  };
  count('HP histories pruned by group');
  count('forward key visits shared', (rec.chain.size - groups.length) * rec.history.length);
  return { old, expand };
}

/**
 * A set of values of one flat stat, 0 to 32, as one number: values 0-31 in its
 * low 32 bits, 32 as 2^32.
 */
const WORD = 2 ** 32;
const ALL_VALUES = 2 * WORD - 1;
const maskBit = v => (v < 32 ? (1 << v) >>> 0 : WORD);
// The low 32 bits by subtraction: a mask is below 2^33, and `%` on a number
// past 2^31 is a slow floating-point remainder in the hottest loop there is.
const low = m => (m >= WORD ? m - WORD : m);
const maskHas = (m, v) => (v < 32 ? (low(m) >>> v) & 1 : m >= WORD ? 1 : 0) === 1;
const maskOr = (a, b) => ((low(a) | low(b)) >>> 0) + (a >= WORD || b >= WORD ? WORD : 0);
const maskAnd = (a, b) => ((low(a) & low(b)) >>> 0) + (a >= WORD && b >= WORD ? WORD : 0);

/**
 * The OR of the masks of every HP state in `later` a band change reaches from
 * HP `h`, as a function of `h`: from 0 to `h` going down, from `h` to `M` going
 * up, anywhere otherwise, each within what the display allows. One bound is
 * fixed, so running ORs from it over the sorted states answer every `h`.
 */
function bandSpan(later, dir, M, allow) {
  const loFixed = allow ? Math.max(0, allow[0]) : 0;
  const hiFixed = allow ? Math.min(M, allow[1]) : M;
  let uniform = true;
  let m0 = 0;
  let minL = Infinity;
  let maxL = -1;
  for (const [x, mx] of later) {
    if (x < loFixed || x > hiFixed) continue;
    if (m0 === 0) m0 = mx;
    else if (mx !== m0) { uniform = false; break; }
    if (x < minL) minL = x;
    if (x > maxL) maxL = x;
  }
  if (uniform) {
    if (!m0) return () => 0;
    if (dir === 'down') return h => (minL <= (allow ? Math.min(h, allow[1]) : h) ? m0 : 0);
    if (dir === 'up') return h => (maxL >= (allow ? Math.max(h, allow[0]) : h) ? m0 : 0);
    return () => m0;
  }
  const xs = [...later.keys()].sort((a, b) => a - b);
  // The first index whose state is at least `v`, and the last at most `v`.
  const from = v => { let a = 0, b = xs.length; while (a < b) { const c = (a + b) >> 1; if (xs[c] < v) a = c + 1; else b = c; } return a; };
  const upTo = v => from(v + 1) - 1;
  const run = new Array(xs.length).fill(0);
  if (dir === 'down') {
    const a = from(loFixed);
    for (let j = a, m = 0; j < xs.length; j++) run[j] = m = maskOr(m, later.get(xs[j]));
    return h => { const b = upTo(allow ? Math.min(h, allow[1]) : h); return b >= a ? run[b] : 0; };
  }
  if (dir === 'up') {
    const b = upTo(hiFixed);
    for (let j = b, m = 0; j >= 0; j--) run[j] = m = maskOr(m, later.get(xs[j]));
    return h => { const a = from(allow ? Math.max(h, allow[0]) : h); return a <= b ? run[a] : 0; };
  }
  let all = 0;
  for (let j = from(loFixed); j <= upTo(hiFixed); j++) all = maskOr(all, later.get(xs[j]));
  return () => all;
}
const maskOf = flags => { let m = 0; for (let v = 0; v < flags.length; v++) if (flags[v]) m = maskOr(m, maskBit(v)); return m; };
const tieMask = (tie, k) => tie[2 * k] + (tie[2 * k + 1] & 1) * WORD;
const maskValues = m => { const out = []; for (let v = 0; v < SPAN; v++) if (maskHas(m, v)) out.push(v); return out; };

/** Every fraction of max HP an effect is written as - `baseMaxhp / 16`, `* 3 / 4`. */
const FRACTIONS = (() => {
  const seen = new Set();
  const out = [];
  for (const d of [2, 3, 4, 6, 8, 10, 12, 16, 32]) {
    for (let n = 1; n < d; n++) {
      const f = n / d;
      if (!seen.has(f)) { seen.add(f); out.push(f); }
    }
  }
  return out;
})();

const MARK = '\u0001';
const MARK_END = '\u0002';

/**
 * A description as plain text, and `who`: where each Pokemon it names starts
 * in that text and that Pokemon's id, so a reader can say whose it is - two
 * sides can both have a Raichu.
 */
function unmark(text) {
  const who = [];
  let what = '';
  let from = 0;
  const marks = new RegExp(`${MARK}([^${MARK_END}]*)${MARK_END}`, 'g');
  for (const m of String(text).matchAll(marks)) {
    what += text.slice(from, m.index);
    who.push({ id: m[1], at: what.length });
    from = m.index + m[0].length;
  }
  what += String(text).slice(from);
  return who.length ? { what, who } : { what };
}

// ------------------------------------------------------- reading the replay

/** The lines one channel shows, each tagged with its index in the raw log. */
function channelView(raw, channel) {
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const split = /^\|split\|p([1-4])$/.exec(raw[i]);
    if (split) {
      const at = channel === -1 || Number(split[1]) === channel ? i + 1 : i + 2;
      if (raw[at]) out.push({ line: raw[at], at });
      i += 2;
      continue;
    }
    if (raw[i]) out.push({ line: raw[i], at: i });
  }
  return out;
}

/**
 * Where a rebuilt log stops agreeing with the observed one, as a raw-log index.
 * Compared exactly the way `playThrough` compares, so the verified prefix here
 * is the one the reconstruction report means.
 *
 * `lenient` reads on past lines that differ only in the HP a Pokemon is shown
 * on (`sameButHp`), up to the first line that differs in anything else, and
 * names each such line in `hpOnly` (raw index -> the observed line). That is
 * no verified prefix: past the first of them the rebuilt battle stands on HP
 * the real one did not, and a pass over it is a lookahead, never a proof
 * (`evidencePass`).
 */
function verifiedPrefix(view, observed, beforeTurn = Infinity, lenient = false, hitKeys = null) {
  const hpOnly = new Map();
  const want = splitTurns(observed.filter(l => typeof l === 'string'));
  const got = [[]];
  for (const entry of view) {
    got[got.length - 1].push(entry);
    if (/^\|turn\|\d+/.test(entry.line)) got.push([]);
  }
  for (let k = 0; k < want.length; k++) {
    if (k >= beforeTurn) {
      return { cutoffAt: got[k]?.[0]?.at ?? Infinity, observedLine: null, observedAfter: [], turn: k, hpOnly };
    }
    const soft = (line) => {
      const kind = String(line).split('|')[1];
      return k === 0 && SOFT_PRETURN.has(kind);
    };
    const a = battleLines(want[k]).filter(l => !soft(l));
    const b = (got[k] || [])
      .map(e => ({ at: e.at, line: battleLines([e.line])[0] }))
      .filter(e => e.line !== undefined && !soft(e.line));
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (hitKeys && b[i] && a[i]?.startsWith('|-') && b[i].line.split('|')[1] === a[i].split('|')[1]) {
        // Use the observed line's coordinates. The scaffold's raw indices
        // vary across passes, including when a displayed HP is split by side.
        hitKeys.set(b[i].at, `${k}:${i}`);
      }
      if (a[i] === b[i]?.line) continue;
      if (lenient && a[i] !== undefined && b[i] && sameButHp(a[i], b[i].line)) { hpOnly.set(b[i].at, a[i]); continue; }
      const next = b[i]?.at ?? got[k + 1]?.[0]?.at ?? Infinity;
      return { cutoffAt: next, observedLine: a[i] ?? null, observedAfter: a.slice(i + 1), observedIndex: i, turn: k, hpOnly };
    }
  }
  const verifiedAll = !hpOnly.size && got.slice(want.length).every(entries => !battleLines(entries.map(e => e.line)).length);
  return { cutoffAt: Infinity, observedLine: null, observedAfter: [], turn: null, hpOnly, verifiedAll };
}

/** `line` showing the HP `observed` shows: the same kind of line, for the same Pokemon. */
function withObservedHp(line, observed) {
  const parts = String(line).split('|');
  const obs = String(observed).split('|');
  const at = HP_FIELD[parts[1]];
  if (at === undefined || obs[1] !== parts[1] || obs[at] === undefined || parts[at] === undefined) return line;
  parts[at] = obs[at];
  return parts.join('|');
}

const sameLines = (a, b) => a.length === b.length && a.every((line, i) => sameButHp(line, b[i]));

function hpLine(line) {
  const parts = String(line || '').split('|');
  const at = HP_FIELD[parts[1]];
  // `|replace|`, Illusion breaking, names the Pokemon without its HP.
  if (at === undefined || !parts[at]) return null;
  return {
    kind: parts[1],
    side: identSide(parts[2]),
    slot: 'abcd'.indexOf(String(parts[2] || '')[2]),
    name: identName(parts[2]),
    token: String(parts[at] || '').split(' ')[0],
    changes: at === 3,
  };
}

/**
 * The Pokemon a line announces survived a lethal hit - a Focus Sash, Focus
 * Band, Sturdy, Endure - as `side:name`, or null. Its next HP line is that
 * hit's, and the simulator's own `Damage` event decides per candidate whether
 * it survives.
 */
// Only the announcement itself, which ends the line: a Traced Sturdy names
// Sturdy too, and says nothing about a hit.
const SURVIVAL = /^\|(-enditem|-ability|-activate)\|(p[1-4])[a-d]: ([^|]+)\|(Focus Sash|item: Focus Band|Sturdy|ability: Sturdy|move: Endure)$/;
const survivor = (line) => {
  const m = SURVIVAL.exec(String(line || ''));
  return m ? `${m[2]}:${m[3]}` : null;
};

// -------------------------------------------------------- one evidence pass

async function replayRaw(lines) {
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
  try {
    for (const line of lines) await stream.write(line);
    return [...stream.battle.log];
  } finally {
    stream.destroy();
    await Promise.race([drain, Promise.resolve()]);
  }
}

/**
 * Replay one input log and remove every spread the verified part of it rules
 * out. `knowledge` is read, never written; the caller intersects the result.
 *
 * `lenient` reads on past lines that differ only in an HP figure, each read as
 * the replay printed it (`verifiedPrefix`). What such a pass removes was read
 * off a battle standing on HP the real one did not, so it says where to guess
 * next and nothing more: never intersected into what is still possible.
 * `reach` is the turn the pass stopped reading on (null: the whole log), and
 * `hpOnly` how many lines it read past.
 */
async function evidencePass(options) {
  verificationFlags();
  const from = eventsNow();
  try {
    return await evidencePassOnce(options);
  } finally {
    count('evidence passes');
    count('evidence passes events', eventsNow() - from);
  }
}

function isSubsetKnowledge(sub, base) {
  if (!base || sub.size !== base.size) return false;
  for (const [id, kn] of sub) {
    if (kn.natures || kn.nature) return false;
    const b = base.get(id);
    if (!b || b.known !== kn.known) return false;
    if (kn.known) continue;
    const sk = kn.keys;
    const bk = b.keys;
    // pinKnowledge replaces a spread's ties by its single HP/defence
    // key and three singleton domains. Missing tables don't widen that
    // point. Test the point against every original constraint instead.
    if (Object.keys(b.ties).length && !Object.keys(kn.ties || {}).length) {
      const k = sk.indexOf(1);
      if (k < 0 || sk.includes(1, k + 1)) return false;
      const point = { hp: KEY_HP[k], def: KEY_DIM.def[k], spd: KEY_DIM.spd[k] };
      for (const x of FLAT) {
        const v = kn.dom[x].indexOf(1);
        if (v < 0 || kn.dom[x].includes(1, v + 1)) return false;
        point[x] = v;
      }
      if (!containsSpread(b, point)) return false;
      count('trace pins checked against earlier ties');
      continue;
    }
    for (let k = 0; k < KEYS; k++) if (sk[k] && !bk[k]) return false;
    for (let xi = 0; xi < FLAT.length; xi++) {
      const sd = kn.dom[FLAT[xi]];
      const bd = b.dom[FLAT[xi]];
      for (let v = 0; v < SPAN; v++) if (sd[v] && !bd[v]) return false;
    }
    for (const [tk, bTie] of Object.entries(b.ties)) {
      const sTie = kn.ties?.[tk];
      if (!sTie) return false;
      for (let i = 0; i < bTie.length; i++) if ((sTie[i] & ~bTie[i]) !== 0) return false;
    }
  }
  return true;
}

// A pass that leaves some Pokemon nothing proves the knowledge it read
// impossible: what else it narrowed on the way says nothing.
const leavesNothing = res => res.recs.some(r => (r.keys && r.keys.length === 0) || FLAT.some(x => !r.flat[x].some(Boolean)));

const gridAt = (grid, k) => grid.dims.reduce((x, s) => x * SPAN + KEY_DIM[s][k], 0);
const dimAllowed = (change, k) => (!change.allowDims || change.allowDims.values.has(KEY_DIM[change.allowDims.dim][k]))
  && (!change.allowGrid || change.allowGrid.ok[gridAt(change.allowGrid, k)] === 1);
const keyGroup = (change, k) => (change.byKey ? k : KEY_HP[k] * SPAN + (change.dim ? KEY_DIM[change.dim][k] : 0));

/**
 * A series of hits read distinct party slots. At a given step, HP and set
 * of used slots, compute every value of the shared attack stat with a path
 * to the end. Each edge reads the simulator's row. Intersect its values
 * with the next state's support, then union the alternatives. With no
 * shared stat the lone bit just means a path exists.
 */
function partyPathSupport({ span, move, distinctBack, stepInfos, sharedVia, all, k, hp, M, allows, postSets, enterSet }, verify) {
  const edges = (q, h, usedMask, visit) => {
    const st = span[q];
    const { change, survived: surv } = st;
    const info = stepInfos[q];
    const alw = allows[q];
    const afterSet = postSets[q];
    if (change.same) {
      if (afterSet.has(h) && dimAllowed(change, k)
        && (!change.allowSet || change.allowSet.has(M * HP_BITS + h))
        && (!change.allow || change.allow(M, h, k))
        && (!alw || (h >= alw[0] && h <= alw[1]))
        && visit(h, usedMask, all)) {
        return true;
      }
    } else if (change.band) {
      const lo = Math.max(change.band === 'up' ? h : 0, alw ? alw[0] : 0);
      const hi = Math.min(change.band === 'down' ? h : M, alw ? alw[1] : M);
      for (const h2 of afterSet.keys()) {
        if (h2 >= lo && h2 <= hi && visit(h2, usedMask, all)) return true;
      }
    } else {
      const g = keyGroup(change, k) * HP_BITS + h;
      const packs = change.table.get(g) || [];
      const amounts = info.stepVictimOk ? change.dealtOf?.get(g) : null;
      const byHpSet = change.dealtByHp ? change.dealtByHp.get(hp) : undefined;
      const bms = distinctBack[q] ? change.backMasks?.get(g) : null;
      const fatal = surv ? change.lethal?.get(g) : null;
      for (let j = 0; j < packs.length; j++) {
        if (fatal && !fatal[j]) continue;
        const h2 = fatal ? 1 : packs[j] % HP_BITS;
        if (!afterSet.has(h2) || (alw && (h2 < alw[0] || h2 > alw[1]))) continue;
        const tag = Math.floor(packs[j] / HP_BITS);
        const v = tag % SPAN;
        const si = Math.floor(tag / SPAN);
        const values = sharedVia && change.move === move && change.via ? maskAnd(all, maskBit(v)) : all;
        if (!values) continue;
        if (info.stepVia && !info.stepVia[v]) continue;
        if (info.stepHeld && !tieHas(info.stepHeld, k, v)) continue;
        if (info.stepSi && !info.stepSi[si]) continue;
        if (info.exHeld && !info.exVals[si].some(ev => tieHas(info.exHeld, k, ev))) continue;
        if (info.stepTags && !info.stepTags.has(tag)) continue;
        if (info.stepVictimOk && amounts && !info.stepVictimOk.has(v * HP_BITS + amounts[j])) continue;
        if (change.dealtOk && !change.dealtOk.has(v * HP_BITS + h - h2)) continue;
        if (change.dealtByHp && !byHpSet?.has(h - h2)) continue;
        if (bms) {
          for (let rem = bms[j] & ~usedMask; rem; rem &= rem - 1) {
            if (visit(h2, usedMask | (rem & -rem), values)) return true;
          }
        } else if (visit(h2, usedMask, values)) {
          return true;
        }
      }
    }
    return false;
  };
  const memo = new Map();
  const supportAt = (q, h, used) => {
    if (q === span.length) return all;
    const key = (q * HP_BITS + h) * 4096 + used;
    let mask = memo.get(key);
    if (mask !== undefined) return mask;
    mask = 0;
    edges(q, h, used, (next, taken, values) => {
      if (maskAnd(mask, values) !== values) {
        mask = maskOr(mask, maskAnd(values, supportAt(q + 1, next, taken)));
      }
      return mask === all;
    });
    memo.set(key, mask);
    return mask;
  };
  const kept = new Set();
  let support = 0;
  for (const h of enterSet.keys()) {
    const found = supportAt(0, h, 0);
    if (verify) {
      // The reference search walks each value independently.
      for (let a = 0; a < SPAN; a++) {
        if (!maskHas(all, a)) continue;
        const dead = new Set();
        const fits = (q, hp, used) => {
          if (q === span.length) return true;
          const key = `${q}/${hp}/${used}`;
          if (dead.has(key)) return false;
          if (edges(q, hp, used, (next, taken, values) => maskHas(values, a) && fits(q + 1, next, taken))) return true;
          dead.add(key);
          return false;
        };
        if (fits(0, h, 0) !== maskHas(found, a)) throw new Error(`party support differs for key ${k}, HP ${h}, stat value ${a}`);
      }
    }
    if (found) kept.add(h);
    support = maskOr(support, found);
  }
  return { kept, support };
}

function snapshotJointResult(joints, recs, verifiedAll, allowed, viaAliveOf, sourceMaskOf, subJoints) {
  if (!joints) return {};
  const read = () => buildSnapshotJoints(recs, verifiedAll, allowed, viaAliveOf, sourceMaskOf, subJoints);
  return joints === 'deferred' ? { readJoints: read } : { joints: read() };
}

const MAX_WINDOW = 4;
const MAX_SUB_JOINT_WORK = 400_000;
const MAX_CARRIED_WORK = 64_000_000;
const MAX_CROSS_WORK = 400_000;
const hpList = hs => hs instanceof Map ? [...hs.keys()] : hs || [];
const sameHps = (a, b) => {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false;
    for (const h of a.keys()) if (!b.has(h)) return false;
    return true;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  return false;
};
const exactHpChange = c => !c.band && !c.uncertain && !c.unpinned && !c.subTrack;
const jointStat = via => via?.dim || via?.stat;
const carriedAmount = (c, si, dealt) => c.dealtOf ? dealt : c.totals[si] - (c.rest || 0);
const directJointHit = ({ change: c, token, survived }) => token != null && !survived && c.table && c.via && c.dealtBy
  && !c.byKey && !c.noDealt && !c.dealtOf && !c.sourceStates && exactHpChange(c);

// Every remainder carries the values that can reach the last observed outcome.
function repeatedSubSupport(groupedAt, reach, broke, s0) {
  let support = null;
  for (let q = groupedAt.length - 1; q >= 0; q--) {
    const before = new Float64Array(s0 + 1);
    for (const [damage, values] of groupedAt[q]) {
      for (const rem of reach[q]) {
        const after = rem - damage;
        const allowed = support ? (support[after] || 0) : (after <= 0) === broke ? ALL_VALUES : 0;
        before[rem] = maskOr(before[rem], maskAnd(values, allowed));
      }
    }
    support = before;
  }
  return support[s0];
}

// Walk the already verified HP transitions and keep cross-Pokémon links. An
// unread key or boundary is a wildcard. Even an empty recorded row is proof
// only when we had transitions to test against the extra constraint.
function buildSnapshotJoints(recs, verifiedAll, allowed, viaAliveOf, sourceMaskOf, subJoints = []) {
  const VERIFY_ROWS = verifyRows();
  const links = new Map();
  const empty = [];
  const sourceValues = new Map();
  const viaValues = via => {
    if (!via?.dim) return viaAliveOf(via);
    const id = `${via.rec.id}|${via.dim}`;
    if (!sourceValues.has(id)) sourceValues.set(id, viaAliveOf(via));
    return sourceValues.get(id);
  };
  const idOf = (via, stat, defender) => `${via.rec.id}|${stat}|${defender.id}`;
  const linkOf = id => {
    if (!links.has(id)) links.set(id, { masks: new Map(), pairs: new Map(), sums: new Map() });
    return links.get(id);
  };
  const save = ({ masks }, k, mask) => masks.set(k, maskAnd(masks.get(k) ?? ALL_VALUES, mask));
  const otherRows = (map, stat) => {
    if (!map.has(stat)) map.set(stat, new Map());
    return map.get(stat);
  };
  const intersections = new WeakMap();
  const savePairs = (link, stat, k, row) => {
    const rows = otherRows(link.pairs, stat);
    const had = rows.get(k);
    if (!had || had === row) {
      rows.set(k, row);
      return;
    }
    let byRow = intersections.get(had);
    if (!byRow) { byRow = new WeakMap(); intersections.set(had, byRow); }
    if (!byRow.has(row)) byRow.set(row, had.map((mask, v) => maskAnd(mask, row[v])));
    rows.set(k, byRow.get(row));
  };
  const memoOf = new WeakMap();
  const context = (rec, i) => {
    const entry = rec.history[i];
    const { change } = entry;
    let memo = memoOf.get(change);
    if (!memo) {
      memo = {
        values: change.table ? viaValues(change.via) : null,
        source: change.table ? sourceMaskOf(change) : null,
        tags: change.allowedTags?.(),
      };
      memoOf.set(change, memo);
    }
    return { ...entry, ...memo, after: rec.history[i + 1]?.pre ?? rec.chain };
  };
  const bounds = (rec, { token, survived }, k) => token == null ? null : allowed(rec, rec.hpTable[KEY_HP[k]], token, survived);
  const complete = (change, gk, before) => before.every(h => change.table.has(gk * HP_BITS + h));
  const sameHp = (change, M, h, k, later, allow) => later.has(h) && (!allow || (h >= allow[0] && h <= allow[1]))
    && (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h, k));
  const sourceDomains = (change, via) => change.extras.map(({ owner, stat }) => {
    const rec = owner === via.rec.id ? via.rec : recs.find(r => r.id === owner);
    return rec && (KEY_DIM[stat] ? viaValues({ rec, dim: stat }) : FLAT.includes(stat) ? viaValues({ rec, stat }) : null);
  });
  const liveMember = (member, gateSet, domains) => (
    (!gateSet || member[0] == null || gateSet.has(member[0] * HP_BITS + member[1]))
    && domains.every((domain, j) => !domain || member[2 + j] == null || domain[member[2 + j]])
  );
  const sourceExtrasOf = ({ change, survived }) => {
    if (!verifiedAll || survived || !exactHpChange(change) || !change.sourceStates?.length || !change.extras?.length) return empty;
    const { via } = change;
    const gateSet = change.sourceGate?.allowSet || null;
    const domains = sourceDomains(change, via);
    return change.extras.flatMap(({ owner, stat }, i) => {
      if (owner !== via.rec.id || stat === jointStat(via) || !domains[i]) return empty;
      const masks = change.sourceStates.map((state, si) => {
        const members = change.sourceMembers ? change.sourceMembers[si] : [state];
        if (!members?.length) return null;
        let mask = 0;
        for (const member of members) {
          const v = member?.[2 + i];
          if (!Number.isInteger(v) || v < 0 || v >= SPAN) return null;
          // A cached bucket can contain more members than a fresh one. Test
          // each member against the live gate and domains before keeping its extra.
          if (!liveMember(member, gateSet, domains)) continue;
          mask = maskOr(mask, maskBit(v));
        }
        return mask;
      });
      // Values absent from the source buckets are unread. Outside the live
      // domain, use the same wildcard in full passes and broader cached rows.
      const represented = masks.reduce((all, mask) => maskOr(all, mask ?? 0), 0);
      const open = ALL_VALUES - represented;
      return open === ALL_VALUES ? empty : [{ stat, masks: masks.map(mask => mask === null ? ALL_VALUES : maskOr(mask, open)) }];
    });
  };

  let crossWork = MAX_CROSS_WORK;
  const spendCross = n => {
    if (crossWork < 0) return false;
    crossWork -= n;
    if (crossWork >= 0) return true;
    count('cross damage rows capped');
    return false;
  };
  const defenderExtrasOf = (rec, { change, survived }) => {
    if (!verifiedAll || survived || !exactHpChange(change) || !change.sourceStates?.length || !change.extras?.length) return null;
    const d = change.extras.findIndex(ex => ex.owner === rec.id && FLAT.includes(ex.stat));
    if (d < 0 || !spendCross(change.sourceStates.length)) return null;
    const { via } = change;
    const domains = sourceDomains(change, via);
    const x = change.extras.findIndex(({ owner, stat }, i) => i !== d && domains[i]
      && (owner === rec.id || (owner === via.rec.id && stat !== jointStat(via))));
    const gate = change.sourceGate?.allowSet;
    const bySignature = new Map();
    const buckets = [];
    for (const [si, state] of change.sourceStates.entries()) {
      const members = change.sourceMembers ? change.sourceMembers[si] : [state];
      if (!members?.length || !spendCross(members.length)) return null;
      const masks = [];
      for (const member of members) {
        const dv = member?.[2 + d];
        const xv = x < 0 ? 0 : member?.[2 + x];
        if (!Number.isInteger(dv) || dv < 0 || dv >= SPAN || !Number.isInteger(xv) || xv < 0 || xv >= SPAN) return null;
        if (liveMember(member, gate, domains)) masks[xv] = maskOr(masks[xv] || 0, maskBit(dv));
      }
      const pairs = [];
      masks.forEach((mask, v) => pairs.push(v, mask));
      if (!pairs.length) continue;
      const sig = pairs.join(',');
      if (!bySignature.has(sig)) bySignature.set(sig, pairs);
      buckets[si] = sig;
    }
    if (!bySignature.size) return null;
    // Drop cached members outside the live domains and number the remaining
    // buckets by their contents so the full pass and the trace agree.
    const signatures = [...bySignature.keys()].sort();
    const ids = new Map(signatures.map((sig, i) => [sig, i]));
    return {
      target: change.extras[d].stat, other: change.extras[x]?.stat ?? null,
      otherOnDefender: change.extras[x]?.owner === rec.id,
      members: signatures.map(sig => bySignature.get(sig)),
      bucketOf: buckets.map(sig => ids.get(sig)),
    };
  };

  const visitRow = (step, k, gk, h, later, allow, visit) => {
    const { change, survived, values, tags, source } = step;
    const g = gk * HP_BITS + h;
    const packs = change.table.get(g);
    if (!packs) return;
    const fatal = survived ? change.lethal?.get(g) : null;
    const amounts = change.dealtOf?.get(g);
    const byHp = change.dealtByHp?.get(KEY_HP[k]);
    const victimOk = change.victim?.dealtOk;
    for (let j = 0; j < packs.length; j++) {
      if (fatal && !fatal[j]) continue;
      const packed = packs[j];
      const h2 = fatal ? 1 : packed % HP_BITS;
      if ((allow && (h2 < allow[0] || h2 > allow[1])) || !later.has(h2)) continue;
      const tag = Math.floor(packed / HP_BITS);
      const v = tag % SPAN;
      const si = Math.floor(tag / SPAN);
      const amount = h - h2;
      if ((values && !values[v]) || (tags && !tags.has(tag)) || (source && !source[si])) continue;
      if (amounts && victimOk && !victimOk.has(v * HP_BITS + amounts[j])) continue;
      if (change.dealtOk && !change.dealtOk.has(v * HP_BITS + amount)) continue;
      if (change.dealtByHp && !byHp?.has(amount)) continue;
      visit(h2, v, si, amount, amounts?.[j]);
    }
  };

  const sameMaskMap = (a, b) => a === b || (a && b && a.size === b.size && [...a].every(([h, m]) => b.get(h) === m));
  const read = (rec, i, onRow, { onAmount, starts, windows = empty, lookups = empty, sourceHp, extras = empty, cross } = {}) => {
    const step = context(rec, i);
    const { change, token, pre, after } = step;
    if (!after?.get || !pre) return;
    const groupMasks = change.byKey ? null : [];
    for (const [k, hs] of pre) {
      if (!rec.chain.has(k) || !dimAllowed(change, k)) continue;
      const next = after.get(k);
      const gk = keyGroup(change, k);
      const continuations = windows.length ? windows.map(w => w.starts[k]) : empty;
      const cached = groupMasks?.[gk];
      const reuse = cached && sameHps(cached.before, hs) && sameHps(cached.after, next)
        && continuations.every((c, j) => c === cached.continuations[j]);
      let row = cached?.row;
      if (!reuse || VERIFY_ROWS) {
        const later = new Set(hpList(next));
        const allow = bounds(rec, step, k);
        if (!later.size || (token != null && !allow)) continue;
        const before = hpList(hs);
        const covered = (onAmount || windows.length || starts || lookups.length || sourceHp || extras.length || cross)
          && complete(change, gk, before);
        const joined = covered ? continuations : empty;
        const pairs = joined.length ? joined.map((c, j) => (
          c && windows[j].stat !== jointStat(change.via) ? new Float64Array(SPAN) : null
        )) : empty;
        const hpPairs = covered && (lookups.length || sourceHp) ? new Float64Array(SPAN) : null;
        const extraPairs = covered && extras.length ? extras.map(() => new Float64Array(SPAN)) : empty;
        const crossMasks = cross && covered && (reuse ? row.crossMasks : spendCross(cross.members.length))
          ? new Float64Array(cross.members.length) : null;
        const perStart = starts && covered ? new Map() : null;
        let mask = 0;
        let rawReached = false;
        let amountCovered = covered;
        const amounts = onAmount ? new Set() : null;
        let fromHere = 0;
        const visit = (h2, v, si, amount, dealt) => {
          rawReached = true;
          if (onAmount) {
            const d = carriedAmount(change, si, dealt);
            if (!Number.isInteger(d) || d < 0 || d >= HP_BITS) amountCovered = false;
            else amounts.add(v * HP_BITS + d);
          }
          for (let j = 0; j < joined.length; j++) {
            const support = joined[j]?.get(h2);
            if (support !== undefined && (!support || (!pairs[j] && !maskHas(support, v)))) return;
          }
          if (hpPairs) {
            let hpMask = sourceHp ? sourceHp[si] : ALL_VALUES;
            for (const { byAmount, unknown } of lookups) {
              const known = amount >= 0 && amount < HP_BITS ? byAmount.get(v * HP_BITS + amount) : 0;
              hpMask = maskAnd(hpMask, maskOr(known || 0, unknown));
            }
            if (!hpMask) return;
            hpPairs[v] = maskOr(hpPairs[v], hpMask);
          }
          for (let j = 0; j < pairs.length; j++) {
            if (pairs[j]) pairs[j][v] = maskOr(pairs[j][v], joined[j].get(h2) ?? ALL_VALUES);
          }
          for (let j = 0; j < extraPairs.length; j++) {
            extraPairs[j][v] = maskOr(extraPairs[j][v], extras[j].masks[si] ?? ALL_VALUES);
          }
          const value = maskBit(v);
          if (perStart) fromHere = maskOr(fromHere, value);
          mask = maskOr(mask, value);
          return value;
        };
        const keep = crossMasks ? (h2, v, si, amount, dealt) => {
          const value = visit(h2, v, si, amount, dealt);
          if (!value) return;
          const bucket = cross.bucketOf[si];
          if (bucket !== undefined) crossMasks[bucket] = maskOr(crossMasks[bucket], value);
        } : visit;
        for (const h of before) {
          fromHere = 0;
          visitRow(step, k, gk, h, later, allow, keep);
          if (perStart) perStart.set(h, fromHere);
        }
        const hpMask = hpPairs?.reduce(maskOr, 0);
        row = { mask, rawReached, amountCovered, perStart, pairs, hpMask, hpPairs, extraPairs, amounts };
        if (crossMasks) row.crossMasks = crossMasks;
        if (reuse) {
          const samePair = (a, b) => a === b || (a && b && a.every((m, v) => m === b[v]));
          const other = cached.row;
          if (mask !== other.mask || rawReached !== other.rawReached || amountCovered !== other.amountCovered
            || !sameMaskMap(perStart, other.perStart) || !samePair(hpPairs, other.hpPairs)
            || !samePair(row.crossMasks, other.crossMasks)
            || (amounts && (amounts.size !== other.amounts.size || [...amounts].some(x => !other.amounts.has(x))))
            || extraPairs.length !== other.extraPairs.length || extraPairs.some((p, j) => !samePair(p, other.extraPairs[j]))
            || pairs.length !== other.pairs.length || pairs.some((p, j) => !samePair(p, other.pairs[j]))) {
            throw new Error(`grouped damage links differ for ${rec.id}, history entry ${i}, key ${k}`);
          }
          row = other;
        }
        if (groupMasks) groupMasks[gk] = { before: hs, after: next, continuations, row };
      }
      if (row.perStart) starts[k] = row.perStart;
      if (row.amounts) onAmount(k, row.amounts);
      if (row.rawReached) onRow(k, row);
    }
  };

  // Carry the later hit's allowed stat values back through a complete HP step.
  // Any valid exit we did not read leaves the corresponding start unrestricted.
  const compose = (rec, i, starts) => {
    const step = context(rec, i);
    const { change, pre, after, token } = step;
    const result = [];
    if (!pre || !after?.get || !exactHpChange(change) || !(change.same || change.table)) return result;
    const groups = change.allow ? null : [];
    // A window needs just the reachable exit HP, not each way to get
    // there. Every filter in visitRow uses the row, the maximum HP (part
    // of gk) and the set of exits, never the following hit's stat mask.
    // Many different continuations can therefore use one filtered row.
    const exits = new Map();
    const simple = !step.survived && !step.tags && !step.source && !change.dealtOk
      && !change.dealtByHp && !(change.dealtOf && change.victim?.dealtOk);
    const permitted = simple && step.values ? maskOf(step.values) : ALL_VALUES;
    const lo = low(permitted);
    const hi = permitted >= WORD ? 1 : 0;
    const exitsOf = (k, gk, h, next, later, allow) => {
      const g = gk * HP_BITS + h;
      const old = exits.get(g);
      if (old && sameHps(old.next, next)) return old.out;
      let out;
      if (simple) {
        const { groups: words } = decodeRowCached(change.table.get(g));
        out = [];
        for (let j = 0; j < words.length; j += 2) {
          const x = words[j] >>> 1;
          if (((words[j + 1] & lo) | (words[j] & hi)) && (!allow || (x >= allow[0] && x <= allow[1])) && later.has(x)) out.push(x);
        }
      } else {
        const seen = new Set();
        visitRow(step, k, gk, h, later, allow, x => seen.add(x));
        out = [...seen];
      }
      exits.set(g, { next, out });
      return out;
    };
    for (const [k, hs] of pre) {
      const continuation = starts[k];
      if (!continuation || !rec.chain.has(k) || !dimAllowed(change, k)) continue;
      const next = after.get(k);
      if (!next) continue;
      const gk = keyGroup(change, k);
      const cached = groups?.[gk];
      const reuse = cached && sameHps(cached.before, hs) && sameHps(cached.after, next) && cached.continuation === continuation;
      if (reuse && !VERIFY_ROWS) {
        result[k] = cached.composed;
        continue;
      }
      const before = hpList(hs);
      const allow = bounds(rec, step, k);
      if ((token != null && !allow) || (!change.same && !complete(change, gk, before))) continue;
      const later = new Set(hpList(next));
      const M = rec.hpTable[KEY_HP[k]];
      const composed = new Map();
      for (const h of before) {
        if (change.same) {
          if (sameHp(change, M, h, k, later, allow)) {
            const support = continuation.get(h);
            if (support !== undefined) composed.set(h, support);
          } else composed.set(h, 0);
          continue;
        }
        let mask = 0;
        let unknown = false;
        const reachable = exitsOf(k, gk, h, next, later, allow);
        if (VERIFY_ROWS) {
          const raw = new Set();
          visitRow(step, k, gk, h, later, allow, x => raw.add(x));
          if (raw.size !== reachable.length || !reachable.every(x => raw.has(x))) {
            throw new Error(`HP window exits differ for ${rec.id}, history entry ${i}, key ${k}`);
          }
        }
        for (const h2 of reachable) {
          const support = continuation.get(h2);
          if (support === undefined) { unknown = true; break; }
          mask = maskOr(mask, support);
        }
        if (!unknown) composed.set(h, mask);
      }
      if (reuse && !sameMaskMap(composed, cached.composed)) {
        throw new Error(`grouped HP window differs for ${rec.id}, history entry ${i}, key ${k}`);
      }
      result[k] = reuse ? cached.composed : composed;
      if (groups) groups[gk] = { before: hs, after: next, continuation, composed: result[k] };
    }
    return result;
  };

  // Read two damage amounts along one HP path. A label at an intermediate
  // boundary lists the later hit's damage amounts by stat value, so the first
  // endpoint only reads the bucket for its own stat value.
  let carriedWork = MAX_CARRIED_WORK;
  const spend = n => {
    carriedWork -= n;
    if (carriedWork >= 0) return true;
    count('carried joins capped');
    return false;
  };
  const unmetered = () => true;
  const sameSet = (a, b) => !!b && a.size === b.size && [...a].every(x => b.has(x));
  const sameMap = (a, b, same) => !!b && a.size === b.size && [...a].every(([k, v]) => same(v, b.get(k)));
  const sameResult = (a, b) => a === b || (a && (a instanceof Set
    ? sameSet(a, b) : sameMap(a, b, (x, y) => sameMap(x, y, sameSet))));
  const mergeTails = (tails, charge) => {
    if (tails.size === 1) return tails.values().next().value;
    const merged = new Map();
    for (const tail of tails) for (const [v, amounts] of tail) {
      if (!charge(amounts.size)) return null;
      if (!merged.has(v)) merged.set(v, new Set());
      const bucket = merged.get(v);
      for (const d of amounts) bucket.add(d);
    }
    return merged;
  };
  const amountPairsOf = (rec, first, last, amountOf, wanted) => {
    const steps = [];
    for (let i = first; i <= last; i++) {
      const step = context(rec, i);
      const c = step.change;
      if (!exactHpChange(c) || c.noDealt || c.pair || !(c.same || c.table)
        || (c.same && (i === first || i === last))) return null;
      steps.push(step);
    }
    const groups = steps.map(() => []);
    const hpSets = new WeakMap();
    // A signature is built once per HP set, and charged for each value read.
    const hpSignature = set => {
      if (!hpSets.has(set)) {
        const hps = hpList(set);
        if (!spend(hps.length)) return null;
        hpSets.set(set, hps.toSorted((a, b) => a - b).join(','));
      }
      return hpSets.get(set);
    };
    return k => {
      // The window has a fixed maximum length. Charge one lookup per key;
      // cache misses pay separately for the HP states and transitions read.
      if (!spend(1)) return null;
      let suffix = null;
      for (let j = steps.length - 1; j >= 0; j--) {
        const step = steps[j];
        const { change, pre, after, token } = step;
        const before = pre?.get(k);
        const next = after?.get(k);
        if (!before || !next || !dimAllowed(change, k)) return null;
        const gk = keyGroup(change, k);
        let group = groups[j][gk];
        let cached = group?.last;
        // Different keys in one damage group can alternate between several
        // HP sets and suffixes. Keep the results for each combination.
        let bucket;
        if (!change.allow && cached
          && (cached.suffix !== suffix || !sameHps(cached.before, before) || !sameHps(cached.after, next))) {
          if (!group.variants) {
            const was = hpSignature(cached.before);
            const wasAfter = was != null && hpSignature(cached.after);
            if (wasAfter == null || wasAfter === false) return null;
            group.variants = new Map([[`${was}|${wasAfter}`, new Map([[cached.suffix, cached]])]]);
          }
          const from = hpSignature(before);
          const to = from != null && hpSignature(next);
          if (to == null || to === false) return null;
          const id = `${from}|${to}`;
          if (!group.variants.has(id)) group.variants.set(id, new Map());
          bucket = group.variants.get(id);
          cached = bucket.get(suffix);
        }
        const reuse = !change.allow && cached && sameHps(cached.before, before) && sameHps(cached.after, next) && cached.suffix === suffix;
        if (reuse && !VERIFY_ROWS) {
          group.last = cached;
          suffix = cached.result;
          continue;
        }
        const charge = reuse ? unmetered : spend;
        const build = () => {
          const allow = bounds(rec, step, k);
          if (token != null && !allow) return null;
          const M = rec.hpTable[KEY_HP[k]];
          const later = new Set(hpList(next));
          // Check every incoming row, including those with no allowed exits.
          const starts = hpList(before);
          if (!charge(starts.length + later.size)) return null;
          const result = j === 0 ? new Set() : new Map();
          const tested = j === 0 ? new Map() : null;
          for (const h of starts) {
            if (change.same) {
              const labels = suffix.get(h);
              if (labels && sameHp(change, M, h, k, later, allow)) result.set(h, labels);
              continue;
            }
            const packs = change.table.get(gk * HP_BITS + h);
            if (!packs || !charge(packs.length)) return null;
            let labels;
            const tails = j > 0 && suffix ? new Set() : null;
            let covered = true;
            visitRow(step, k, gk, h, later, allow, (h2, v, si, amount, dealt) => {
              if (!covered) return;
              if (tails) {
                const tail = suffix.get(h2);
                if (tail) tails.add(tail);
                return;
              }
              const d = amountOf(change, si, amount, dealt);
              if (!Number.isInteger(d) || d < 0 || d >= HP_BITS) { covered = false; return; }
              const label = d * SPAN + v;
              if (!suffix) {
                if (wanted && !wanted.last.has(label)) return;
                labels ||= new Map();
                if (!labels.has(v)) labels.set(v, new Set());
                labels.get(v).add(d);
                return;
              }
              const tail = suffix.get(h2)?.get(v);
              const want = wanted?.first.get(label);
              if (!tail || (wanted && !want)) return;
              let seen = tested.get(tail);
              if (!seen) tested.set(tail, seen = new Set());
              if (seen.has(label)) return;
              seen.add(label);
              const amounts = want && want.size < tail.size ? want : tail;
              const other = amounts === tail ? want : tail;
              if (!charge(amounts.size)) { covered = false; return; }
              for (const last of amounts) if (!other || other.has(last)) result.add(label * HP_BITS + last);
            });
            if (!covered) return null;
            if (tails?.size) {
              labels = mergeTails(tails, charge);
              if (!labels) return null;
            }
            if (labels) result.set(h, labels);
          }
          return result;
        };
        const result = build();
        if (reuse && !sameResult(result, cached.result)) {
          throw new Error(`grouped carried HP window differs for ${rec.id}, history entry ${first + j}, key ${k}`);
        }
        if (!result) return null;
        group ||= groups[j][gk] = {};
        group.last = reuse ? cached : { before, after: next, suffix, result };
        if (bucket) bucket.set(suffix, group.last);
        suffix = group.last.result;
      }
      return suffix;
    };
  };

  const joinCarried = (rec, victim, first, last, firstHit, lastHit, via) => {
    count('carried joins tried');
    const wanted = { first: new Map(), last: new Set() };
    const hitPairs = amountPairsOf(victim, firstHit, lastHit, (c, si, amount) => amount);
    const sourcePairs = amountPairsOf(rec, first, last, (c, si, amount, dealt) => carriedAmount(c, si, dealt), wanted);
    if (!sourcePairs || !hitPairs) return;

    // The defender's fixed key admits few damage pairs. Ask the attacker's
    // much wider recoil or drain rows only about pairs some defender can take.
    const pending = new Map();
    const rows = new Map();
    for (const k of victim.chain.keys()) {
      const pairs = hitPairs(k);
      if (carriedWork < 0) return;
      if (!pairs) continue;
      if (!rows.has(pairs)) {
        // The two linear scans of each defender row share one charge.
        if (!spend(pairs.size)) return;
        for (const pair of pairs) {
          const label = Math.floor(pair / HP_BITS);
          const d = pair % HP_BITS;
          if (!wanted.first.has(label)) wanted.first.set(label, new Set());
          wanted.first.get(label).add(d);
          wanted.last.add(d * SPAN + label % SPAN);
        }
        rows.set(pairs, new Float64Array(SPAN));
      }
      pending.set(k, rows.get(pairs));
    }
    if (!wanted.first.size) return;

    // The defender's key stays fixed. On the attacker, union over the other
    // key dimensions. An unread key leaves its entire HP bucket open.
    const source = new Map();
    const seen = Array.from({ length: SPAN }, () => new Set());
    let unknown = 0;
    for (const k of rec.chain.keys()) {
      if (!spend(1)) return;
      const hp = KEY_HP[k];
      if (maskHas(unknown, hp)) continue;
      const pairs = sourcePairs(k);
      if (carriedWork < 0) return;
      if (!pairs) {
        unknown = maskOr(unknown, maskBit(hp));
        continue;
      }
      if (seen[hp].has(pairs)) continue;
      seen[hp].add(pairs);
      if (!spend(pairs.size)) return;
      for (const pair of pairs) source.set(pair, maskOr(source.get(pair) || 0, maskBit(hp)));
    }
    if (!seen.some((sets, hp) => sets.size && !maskHas(unknown, hp))) return;
    for (const [pairs, row] of rows) {
      row.fill(unknown);
      for (const pair of pairs) {
        const hp = source.get(pair);
        if (!hp) continue;
        const v = Math.floor(pair / HP_BITS) % SPAN;
        row[v] = maskOr(row[v], hp);
      }
    }
    // Publish only after the join finishes within its budget.
    const link = linkOf(idOf(via, via.stat, victim));
    for (const [k, row] of pending) savePairs(link, 'hp', k, row);
    count('carried joins published');
  };

  // Drain and single-hit totals link an amount on the victim to the HP of
  // the user. An HP bucket needs every live key covered to rule out an amount.
  const carried = new Map();
  const hitOwners = new Map();
  if (verifiedAll) for (const rec of recs) {
    if (!rec.chain) continue;
    for (const [i, { change }] of rec.history.entries()) {
      if (change.dealtBy) hitOwners.set(change, { rec, i });
    }
  }
  if (verifiedAll) for (const rec of recs) {
    if (!rec.chain) continue;
    const earlier = new Map();
    for (const [i, { change, token, survived }] of rec.history.entries()) {
      if (token == null || survived || !change.table || !exactHpChange(change)
        || change.via?.rec !== rec || change.via.dim) continue;
      const singleTotal = change.totals && change.hits?.length === 1 && change.perA && !change.spanVictim;
      const hit = change.dealtOf ? change.victim : singleTotal ? change.hits[0] : null;
      const owner = hitOwners.get(hit);
      const victim = change.dealtOf ? change.hurt : owner?.rec;
      // The hit's history owner is used for totals, whose `dealtBy` is the user.
      if (!hit?.table || hit.dealtOf || !exactHpChange(hit)
        || hit.via?.rec !== rec || hit.via.dim || hit.via.stat !== change.via.stat
        || !victim?.chain || victim === rec) continue;
      const byAmount = new Map();
      const seen = new Uint16Array(SPAN);
      const indexed = Array.from({ length: SPAN }, () => new Set());
      read(rec, i, (k, row) => { if (row.amountCovered) seen[KEY_HP[k]]++; }, {
        onAmount(k, amounts) {
          const hp = KEY_HP[k];
          if (indexed[hp].has(amounts)) return;
          indexed[hp].add(amounts);
          const bit = maskBit(hp);
          for (const amount of amounts) byAmount.set(amount, maskOr(byAmount.get(amount) || 0, bit));
        },
      });
      if (!byAmount.size) continue;
      let unknown = 0;
      for (const k of rec.chain.keys()) {
        const hp = KEY_HP[k];
        if (seen[hp]) seen[hp]--;
        else unknown = maskOr(unknown, maskBit(hp));
      }
      if (!carried.has(hit)) carried.set(hit, []);
      carried.get(hit).push({ byAmount, unknown });
      if (carriedWork <= 0 || owner?.rec !== victim || !FLAT.includes(change.via.stat)
        || !directJointHit(victim.history[owner.i])) continue;
      const id = idOf(change.via, change.via.stat, victim);
      const prev = earlier.get(id);
      if (prev?.hit === owner.i) continue;
      earlier.set(id, { i, hit: owner.i });
      if (prev && prev.hit < owner.i && i - prev.i <= MAX_WINDOW + 1 && owner.i - prev.hit <= MAX_WINDOW + 1
        && rec.history[prev.i].seq < victim.history[owner.i].seq) {
        joinCarried(rec, victim, prev.i, i, prev.hit, owner.i, change.via);
      }
    }
  }

  const sourceHpOf = (rec, { change, survived }) => {
    const S = change.dealtBy;
    if (!verifiedAll || survived || !exactHpChange(change) || !change.sourceStates?.length
      || S !== change.via.rec || S === rec || change.via.dim || !FLAT.includes(change.via.stat)
      || !S.chain || change.sourceStates[0]?.[0] == null) return null;
    const gate = change.sourceGate;
    const pre = gate && S.history.find(e => e.change === gate)?.pre;
    if (!pre) return null;
    const hpByMax = new Map();
    for (const k of S.chain.keys()) {
      if (!pre.has(k)) return null;
      const hp = KEY_HP[k];
      const M = S.hpTable[hp];
      hpByMax.set(M, maskOr(hpByMax.get(M) || 0, maskBit(hp)));
    }
    const masks = new Float64Array(change.sourceStates.length);
    for (let si = 0; si < masks.length; si++) {
      const members = change.sourceMembers ? change.sourceMembers[si] : [change.sourceStates[si]];
      if (!members?.length || members.some(m => m?.[0] == null)) return null;
      for (const [M, h] of members) {
        // A trace can start with fewer live HPs, and a later hit can
        // narrow the gate again in the backward walk. A different live
        // member keeps the row, not every original HP in its class.
        const key = M * HP_BITS + h;
        if (change.liveSource && !change.liveSource.has(key)) continue;
        if (gate.allowSet && !gate.allowSet.has(key)) continue;
        masks[si] = maskOr(masks[si], hpByMax.get(M) || 0);
      }
    }
    return masks;
  };

  const firstValue = mask => low(mask) ? 31 - Math.clz32(low(mask) & -low(mask)) : 32;
  const minimums = new WeakMap();
  const extraMinimum = pair => {
    if (minimums.has(pair)) return minimums.get(pair);
    let a = SPAN, b = SPAN, sum = 2 * SPAN;
    for (let v = 0; v < SPAN; v++) {
      if (!pair[v]) continue;
      const w = firstValue(pair[v]);
      a = Math.min(a, v);
      b = Math.min(b, w);
      sum = Math.min(sum, v + w);
    }
    const minimum = sum > a + b ? sum : 0;
    minimums.set(pair, minimum);
    return minimum;
  };

  for (const rec of recs) {
    if (!rec.chain) continue;
    let windows = [];
    const attacks = rec.history.map(entry => verifiedAll && directJointHit(entry) ? entry.change.via.rec : null);
    for (let i = rec.history.length - 1; i >= 0; i--) {
      const entry = rec.history[i];
      const { change, token, survived } = entry;
      const via = change.via;
      const stat = jointStat(via);
      let newWindow = null;
      if (token != null && change.table && !change.band && via && via.rec !== rec
        && (via.dim ? verifiedAll && exactHpChange(change) && (stat === 'hp' || KEY_DIM[stat]) : FLAT.includes(stat))) {
        const windowsHere = attacks[i] ? windows.filter(w => w.attacker === via.rec) : empty;
        let earliest = i;
        for (let j = i - 1; attacks[i] && j >= Math.max(0, i - MAX_WINDOW - 1); j--) {
          if (attacks[j] === via.rec) earliest = j;
        }
        if (earliest !== i) newWindow = { attacker: via.rec, stat, starts: [], earliest };
        const id = idOf(via, stat, rec);
        const hpId = idOf(via, 'hp', rec);
        const lookups = survived ? [] : carried.get(change) || [];
        const extras = sourceExtrasOf(entry);
        const cross = defenderExtrasOf(rec, entry);
        const crossRows = cross && new Map();
        read(rec, i, (k, { mask, hpMask, hpPairs, pairs, extraPairs, crossMasks }) => {
          const link = linkOf(id);
          save(link, k, mask);
          if (hpPairs) {
            save(linkOf(hpId), k, hpMask);
            savePairs(link, 'hp', k, hpPairs);
          }
          for (let j = 0; j < extraPairs.length; j++) savePairs(link, extras[j].stat, k, extraPairs[j]);
          if (crossMasks) {
            let keys = crossRows.get(crossMasks);
            if (!keys && spendCross(1)) crossRows.set(crossMasks, keys = []);
            if (keys) keys.push(k);
          }
          for (const [j, pair] of pairs.entries()) {
            if (!pair) continue;
            const other = windowsHere[j].stat;
            savePairs(link, other, k, pair);
            const minimum = extraMinimum(pair);
            if (minimum) {
              const rows = otherRows(link.sums, other);
              rows.set(k, Math.max(rows.get(k) || 0, minimum));
            }
          }
        }, { starts: newWindow?.starts, windows: windowsHere, lookups, sourceHp: sourceHpOf(rec, entry), extras, cross });
        if (crossRows?.size) {
          const { target, other, otherOnDefender, members } = cross;
          const grouped = new Map();
          for (const [masks, keys] of crossRows) {
            const entries = [];
            for (let b = 0; b < masks.length; b++) if (masks[b]) entries.push(b, masks[b]);
            const sig = entries.join(',');
            if (!grouped.has(sig)) grouped.set(sig, [[], entries]);
            const [group] = grouped.get(sig);
            for (const k of keys) group.push(k);
          }
          (linkOf(id).crossRows ||= []).push({ target, other, otherOnDefender, members, rows: [...grouped.values()] });
        }
      }
      if (windows.length) windows = windows.filter(w => i > w.earliest)
        .map(w => ({ ...w, starts: compose(rec, i, w.starts) }))
        .filter(w => w.starts.length);
      if (newWindow?.starts.length) windows.unshift(newWindow);
      if (windows.length > MAX_WINDOW) windows.length = MAX_WINDOW;
    }
  }

  if (verifiedAll) for (const { via, holder, masks } of subJoints) {
    const stat = jointStat(via);
    if (!stat || (!FLAT.includes(stat) && !KEY_DIM[stat])) continue;
    const link = linkOf(idOf(via, stat, holder));
    for (const [k, mask] of masks) if (holder.chain.has(k)) save(link, k, mask);
  }

  const out = [];
  for (const [id, { masks, pairs, sums, crossRows }] of links) {
    if (!masks.size) continue;
    const [attacker, stat, defender] = id.split('|');
    const rows = [...masks].map(([k, mask]) => [k, low(mask), +(mask >= WORD)]);
    const link = { attacker, defender, stat, rows };
    if (crossRows) link.crossRows = crossRows;
    if (sums.size) link.minimumTotals = [...sums].map(([other, totals]) => [other, [...totals]]);
    for (const [other, byKey] of pairs) {
      const otherMasks = links.get(`${attacker}|${other}|${defender}`)?.masks;
      const pairRows = [];
      const encoded = new WeakMap();
      for (const [k, row] of byKey) {
        const a = masks.get(k) ?? ALL_VALUES;
        const b = otherMasks?.get(k) ?? ALL_VALUES;
        if (!(a && b)) continue;
        let variants = encoded.get(row);
        if (!variants) { variants = new Map(); encoded.set(row, variants); }
        const sig = `${a}|${b}`;
        if (!variants.has(sig)) {
          const entries = [];
          let tighter = false;
          for (const v of maskValues(a)) {
            const m = maskAnd(row[v], b);
            if (m !== b) tighter = true;
            if (m) entries.push(v, m);
          }
          variants.set(sig, tighter ? entries : null);
        }
        const entries = variants.get(sig);
        if (entries) pairRows.push([k, entries]);
      }
      if (pairRows.length) (link.pairRows ||= []).push([other, pairRows]);
    }
    out.push(link);
  }
  return out;
}

function assertSamePassResult(got, want) {
  const jointSignatures = result => {
    const byKey = rows => rows.slice().sort(([a], [b]) => a - b);
    const byStat = groups => groups?.map(([stat, rows]) => [stat, byKey(rows)]).sort(([a], [b]) => a.localeCompare(b));
    const links = result.readJoints?.() ?? result.joints;
    return links && new Map(links.map(j => [
      `${j.attacker}|${j.stat}|${j.defender}`,
      JSON.stringify([byKey(j.rows), byStat(j.minimumTotals), byStat(j.pairRows), j.crossRows?.map(({ rows, ...fields }) => ({
        ...fields, rows: byKey(rows.flatMap(([keys, entries]) => keys.map(k => [k, entries]))),
      }))]),
    ]));
  };
  if (got.recs.length !== want.recs.length) throw new Error(`trace recs length ${got.recs.length} !== ${want.recs.length}`);
  const gotJoints = jointSignatures(got);
  const wantJoints = jointSignatures(want);
  if (!!gotJoints !== !!wantJoints || gotJoints?.size !== wantJoints?.size) {
    throw new Error(`trace joints mismatch: ${gotJoints?.size} vs ${wantJoints?.size} links`);
  }
  for (const [id, rows] of gotJoints || []) {
    if (rows !== wantJoints.get(id)) throw new Error(`trace joints mismatch on ${id}`);
  }
  if (leavesNothing(got) && leavesNothing(want)) return;
  for (let i = 0; i < got.recs.length; i++) {
    const a = got.recs[i];
    const b = want.recs[i];
    if (a.id !== b.id || a.seen !== b.seen || a.needsNaturePass !== b.needsNaturePass) {
      throw new Error(`trace rec meta mismatch on ${a.id}: seen ${a.seen}/${b.seen}`);
    }
    const ak = a.keys.slice().sort((x, y) => x - y);
    const bk = b.keys.slice().sort((x, y) => x - y);
    if (ak.length !== bk.length || ak.some((v, j) => v !== bk[j])) {
      throw new Error(`trace keys mismatch on ${a.id}: ${ak.length} vs ${bk.length}`);
    }
    for (const x of FLAT) {
      for (let v = 0; v < SPAN; v++) {
        if (a.flat[x][v] !== b.flat[x][v]) {
          throw new Error(`trace flat.${x}[${v}] mismatch on ${a.id}: ${a.flat[x][v]} vs ${b.flat[x][v]}`);
        }
      }
    }
    const at = Object.keys(a.ties || {}).sort();
    const bt = Object.keys(b.ties || {}).sort();
    if (at.join(',') !== bt.join(',')) throw new Error(`trace ties keys mismatch on ${a.id}: ${at} vs ${bt}`);
    for (const tk of at) {
      const av = a.ties[tk];
      const bv = b.ties[tk];
      if (av.length !== bv.length) throw new Error(`trace tie ${tk} length mismatch on ${a.id}`);
      for (let j = 0; j < av.length; j++) {
        if (av[j] !== bv[j]) throw new Error(`trace tie ${tk}[${j}] mismatch on ${a.id}: ${av[j]} vs ${bv[j]}`);
      }
    }
  }
  if (!!got.exact !== !!want.exact) throw new Error(`trace exact presence mismatch: ${!!got.exact} vs ${!!want.exact}`);
  if (got.exact && want.exact) {
    if (got.exact.size !== want.exact.size) throw new Error(`trace exact size mismatch: ${got.exact.size} vs ${want.exact.size}`);
    for (const [k, gv] of got.exact) {
      const wv = want.exact.get(k);
      if (!wv || gv.partial !== wv.partial || gv.proved !== wv.proved || gv.lines.length !== wv.lines.length
        || gv.lines.some((l, j) => l !== wv.lines[j])) {
        throw new Error(`trace exact turn ${k} mismatch`);
      }
    }
  }
  if (!!got.rolls !== !!want.rolls) throw new Error(`trace rolls presence mismatch`);
  if (got.rolls && want.rolls) {
    if (got.rolls.size !== want.rolls.size) throw new Error(`trace rolls size mismatch: ${got.rolls.size} vs ${want.rolls.size}`);
    for (const [k, v] of got.rolls) {
      if (want.rolls.get(k) !== v) throw new Error(`trace roll[${k}] mismatch: ${v} vs ${want.rolls.get(k)}`);
    }
  }
}

// Rows a backward step built from a table, by the table: a table outlives
// the pass that recorded it (via cache or trace), and later iterations and
// passes read it again.
const rawRowCache = new WeakMap();
const RAW_ROW_REUSE = 32;
const EMPTY_RAW_ROW = Object.freeze({
  pAfter: new Int32Array(0),
  pAt: new Int32Array(0),
  pStart: null,
  pTags: null,
  pAmt: null,
  pSis: null,
  pDone: new Uint8Array(0),
});
// Scratch a row is built in before it is copied out at its own length:
// rows can run to tens of thousands of entries, most filtered out.
const rawScratchBufs = [];
const rawScratch = (i, n) => {
  let buf = rawScratchBufs[i];
  if (!buf || buf.length < n) {
    buf = new Int32Array(Math.max(n, 2 * (buf?.length || 0), 1024));
    rawScratchBufs[i] = buf;
  }
  return buf;
};
const maskSig = (m) => {
  if (!m) return '-';
  let out = '';
  for (let i = 0; i < m.length; i++) out += m[i] ? '1' : '0';
  return out;
};
function buildRawRow(
  packs, fatal, amounts, byHpSet, h, viaAllow, siOk, tagAllow, dealtVictimOk, dealtOk, hasDealtByHp,
  needTags, needAmt, needSis, rawSig, checkVerify,
) {
  if (!packs || !packs.length) return EMPTY_RAW_ROW;
  const useCache = rawSig !== null && packs.length >= RAW_ROW_REUSE;
  let kept = null;
  if (useCache) {
    kept = rawRowCache.get(packs)?.find(e => e.sig === rawSig && e.fatal === fatal && e.amounts === amounts) || null;
    if (kept) {
      count('backward rows reused from a pass before');
      const reused = kept.row === EMPTY_RAW_ROW
        ? EMPTY_RAW_ROW
        : { ...kept.row, pDone: new Uint8Array(kept.row.pAfter.length) };
      if (checkVerify) kept.verify = reused;
      else return reused;
    }
  }
  const needPayload = needTags || needAmt || needSis;
  const pAfter = rawScratch(6, packs.length);
  const pAt = rawScratch(7, packs.length);
  let row;
  if (!needPayload) {
    let np = 0;
    if (++stamp >= 0xffffffff) { pairStamp.fill(0); stamp = 1; }
    for (let j = 0; j < packs.length; j++) {
      if (fatal && !fatal[j]) continue;
      const packed = packs[j];
      const h2 = fatal ? 1 : (packed & 4095);
      const tag = packed >>> 12;
      const si = tag < SPAN ? 0 : (tag * INV_SPAN) | 0;
      const v = tag - si * SPAN;
      if (viaAllow && !viaAllow[v]) continue;
      if (siOk && !siOk[si]) continue;
      if (tagAllow && !tagAllow.has(tag)) continue;
      if (dealtVictimOk && !dealtVictimOk.has(v * HP_BITS + amounts[j])) continue;
      if (dealtOk && !dealtOk.has(v * HP_BITS + h - h2)) continue;
      if (hasDealtByHp && !byHpSet?.has(h - h2)) continue;
      const pair = h2 * SPAN + v;
      if (pairStamp[pair] !== stamp) {
        pairStamp[pair] = stamp;
        pAfter[np] = h2;
        pAt[np] = v;
        np++;
      }
    }
    row = np === 0 ? EMPTY_RAW_ROW : {
      pAfter: pAfter.slice(0, np),
      pAt: pAt.slice(0, np),
      pStart: null,
      pTags: null,
      pAmt: null,
      pSis: null,
      pDone: new Uint8Array(np),
    };
  } else {
    const tags = needTags ? rawScratch(2, packs.length) : null;
    const amt = needAmt ? rawScratch(3, packs.length) : null;
    const sis = needSis ? rawScratch(4, packs.length) : null;
    const pairOf = rawScratch(5, packs.length);
    let u = 0;
    let np = 0;
    if (++stamp >= 0xffffffff) { pairStamp.fill(0); stamp = 1; }
    for (let j = 0; j < packs.length; j++) {
      if (fatal && !fatal[j]) continue;
      const packed = packs[j];
      const h2 = fatal ? 1 : (packed & 4095);
      const tag = packed >>> 12;
      const si = tag < SPAN ? 0 : (tag * INV_SPAN) | 0;
      const v = tag - si * SPAN;
      if (viaAllow && !viaAllow[v]) continue;
      if (siOk && !siOk[si]) continue;
      if (tagAllow && !tagAllow.has(tag)) continue;
      if (dealtVictimOk && !dealtVictimOk.has(v * HP_BITS + amounts[j])) continue;
      if (dealtOk && !dealtOk.has(v * HP_BITS + h - h2)) continue;
      if (hasDealtByHp && !byHpSet?.has(h - h2)) continue;
      const pair = h2 * SPAN + v;
      if (pairStamp[pair] !== stamp) {
        pairStamp[pair] = stamp;
        pairSlot[pair] = np;
        pAfter[np] = h2;
        pAt[np] = v;
        np++;
      }
      pairOf[u] = pairSlot[pair];
      if (tags) tags[u] = tag;
      if (amt) amt[u] = amounts[j];
      if (sis) sis[u] = si;
      u++;
    }
    if (u === 0) {
      row = EMPTY_RAW_ROW;
    } else {
      const pStart = new Int32Array(np + 1);
      for (let j = 0; j < u; j++) pStart[pairOf[j] + 1]++;
      for (let q = 0; q < np; q++) pStart[q + 1] += pStart[q];
      const fill = rawScratch(8, np);
      for (let q = 0; q < np; q++) fill[q] = pStart[q];
      const pTags = tags ? new Int32Array(u) : null;
      const pAmt = amt ? new Int32Array(u) : null;
      const pSis = sis ? new Int32Array(u) : null;
      if (!pTags && !pAmt && pSis) {
        for (let j = 0; j < u; j++) pSis[fill[pairOf[j]]++] = sis[j];
      } else if (pTags && !pAmt && !pSis) {
        for (let j = 0; j < u; j++) pTags[fill[pairOf[j]]++] = tags[j];
      } else {
        for (let j = 0; j < u; j++) {
          const pos = fill[pairOf[j]]++;
          if (pTags) pTags[pos] = tags[j];
          if (pAmt) pAmt[pos] = amt[j];
          if (pSis) pSis[pos] = sis[j];
        }
      }
      row = {
        pAfter: pAfter.slice(0, np),
        pAt: pAt.slice(0, np),
        pStart,
        pTags,
        pAmt,
        pSis,
        pDone: new Uint8Array(np),
      };
    }
  }
  if (useCache) {
    if (kept?.verify) {
      for (const k of ['pAfter', 'pAt', 'pStart', 'pTags', 'pAmt', 'pSis']) {
        const a = kept.verify[k];
        const b = row[k];
        if (!a !== !b || (a && (a.length !== b.length || a.some((x, i) => x !== b[i])))) {
          throw new Error(`reused backward row differs in ${k}`);
        }
      }
      kept.verify = null;
    } else if (!kept) {
      const list = rawRowCache.get(packs) || [];
      list.unshift({ sig: rawSig, fatal, amounts, row });
      if (list.length > 8) list.length = 8;
      rawRowCache.set(packs, list);
    }
  }
  return row;
}

/** Whether nothing has moved `V`'s HP since `change`: every later change only reads it. */
const stillSince = (V, change) => {
  const at = V.history.findLastIndex(e => e.change === change);
  return at >= 0 && V.history.slice(at + 1).every(e => e.change.same) && V.pending.every(c => c.same);
};

/**
 * What `V` was on before the first of `hits`, key by key, when nothing but
 * those hits has moved its HP since: what they dealt together is then that
 * HP less the HP it is on now. Null otherwise - a Berry it ate between two
 * hits.
 */
function lostSince(V, hits) {
  if (!stillSince(V, hits.at(-1))) return null;
  const first = V.history.findLastIndex(e => e.change === hits[0]);
  if (first < 0) return null;
  let next = 0;
  for (const e of V.history.slice(first)) {
    if (e.change === hits[next]) next++;
    else if (!e.change.same) return null;
  }
  return next === hits.length ? V.history[first].pre : null;
}

// Restrict the last hit to the amounts that can still contribute to
// the later line. Individual-key rows never enter a recorded trace.
function applyDealt(V, entry, vChange, ok, share) {
  if (entry.pre instanceof KeyChain && entry.pre.groups && V.chain instanceof KeyChain && V.chain.groups
    && !vChange.byKey
    && V.chain.groups.every(g => g.parent && g.parentChainId === entry.pre.id && (!vChange.dim || g[vChange.dim] >= 0))) {
    narrowDealtGroups(V, entry, vChange, ok, share);
    return;
  }
  const next = new Map();
  for (const [k, hs] of entry.pre) {
    const now = V.chain.get(k);
    if (!now) continue;
    const left = new Set(now);
    const hp = KEY_HP[k];
    const gk = keyGroup(vChange, k);
    const out = new Set();
    for (const h of hs) {
      const g = gk * HP_BITS + h;
      const fatal = entry.survived ? vChange.lethal?.get(g) : null;
      const pairs = vChange.table.get(g) || [];
      for (let j = 0; j < pairs.length; j++) {
        if (fatal && !fatal[j]) continue;
        const h2 = fatal ? 1 : pairs[j] % HP_BITS;
        const v = Math.floor(pairs[j] / HP_BITS) % SPAN;
        if (left.has(h2) && ok.has(v * HP_BITS + h - h2) && (!vChange.dealtByHp || vChange.dealtByHp.get(hp)?.has(h - h2))) out.add(h2);
      }
    }
    if (out.size) next.set(k, [...out]);
  }
  V.chain = next;
}

const shrinkDealtOk = (vChange, ok) => {
  const had = vChange.dealtOk;
  if (!had) {
    vChange.dealtOk = ok;
    return true;
  }
  const next = new Set();
  for (const x of had) if (ok.has(x)) next.add(x);
  if (next.size === had.size) return false;
  vChange.dealtOk = next;
  return true;
};

const shrinkDealtByHp = (vChange, byHp) => {
  const had = vChange.dealtByHp;
  if (!had) {
    vChange.dealtByHp = byHp;
    return true;
  }
  let changed = false;
  const next = new Map();
  for (const [hp, set] of had) {
    const allow = byHp.get(hp);
    if (!allow) { changed = true; continue; }
    const kept = new Set([...set].filter(d => allow.has(d)));
    if (kept.size < set.size) changed = true;
    if (kept.size) next.set(hp, kept);
  }
  if (!changed) return false;
  vChange.dealtByHp = next;
  return true;
};

// For a live reading, the simulator will be asked about every total.
// On a trace we have the answers already. Recompute the same support
// from the surviving hits, using only tags present in the recorded table.
function damageTotals(S, lasts, { rest, perA, off, V, before, narrowDealt, recorded }) {
  const span = !perA && before;
  const validTotals = perA && before ? new Set() : null;
  if (validTotals) {
    for (const [k, hs] of V.chain) {
      const was = before.get(k);
      if (!was) continue;
      for (const h0 of was) for (const h of hs) if (h0 >= h) validTotals.add(rest + h0 - h);
    }
  }
  const liveAmountsOf = (l, a) => {
    const ok = l.change.dealtOk;
    if (perA) {
      const set = l.byA.get(a);
      if (!set) return [];
      return ok ? [...set].filter(d => ok.has(a * HP_BITS + d)) : [...set];
    }
    const out = new Set();
    for (const [v, set] of l.byA) {
      for (const d of set) if (!ok || ok.has(v * HP_BITS + d)) out.add(d);
    }
    return [...out];
  };
  const sumOf = (lists) => {
    let out = new Set([rest]);
    for (const list of lists) {
      const next = new Set();
      for (const t of out) for (const d of list) next.add(t + d);
      if (next.size > 4096) return null;
      out = next;
    }
    return out;
  };
  // The totals, per value of what the line narrows besides the user's HP.
  const byA = new Map();
  if (span) {
    for (const [k, hs] of V.chain) {
      const was = span.get(k);
      if (!was) continue;
      const a = KEY_HP[k];
      if (!byA.has(a)) byA.set(a, new Set());
      for (const h0 of was) for (const h of hs) if (h0 >= h) byA.get(a).add(rest + h0 - h);
    }
  } else {
    const values = perA ? aliveOf(S.flat[off]).filter(a => lasts.every(l => l.byA.has(a))) : [0];
    for (const a of values) {
      const sums = sumOf(lasts.map(l => liveAmountsOf(l, a)));
      if (!sums) return null;
      if (validTotals) {
        const filtered = new Set();
        for (const t of sums) if (validTotals.has(t)) filtered.add(t);
        byA.set(a, filtered);
      } else {
        byA.set(a, sums);
      }
    }
  }
  for (const [a, sums] of byA) if (!sums.size) byA.delete(a);
  const totals = recorded?.totals ?? [];
  const index = recorded?.index ?? new Map();
  if (!recorded) {
    for (const sums of byA.values()) for (const t of sums) if (!index.has(t)) {
      index.set(t, totals.length);
      totals.push(t);
    }
    if (totals.length > 4096) return null;
  }
  const allowedTags = () => {
    const tags = new Set();
    const add = (a, t) => {
      const id = index.get(t);
      if (id !== undefined) tags.add(a + SPAN * id);
    };
    if (span) {
      const liveHps = new Set([...(V.chain ? V.chain.keys() : V.knKeys)].map(k => KEY_HP[k]));
      if (lasts.length === 1) {
        const l = lasts[0];
        const all = new Set(liveAmountsOf(l, null));
        for (const [hp, sums] of byA) {
          if (!liveHps.has(hp)) continue;
          const byHp = l.change.dealtByHp?.get(hp);
          for (const t of sums) {
            const d = t - rest;
            if (all.has(d) && (!byHp || byHp.has(d))) add(hp, t);
          }
        }
        return tags;
      }
      const sums = sumOf(lasts.map(l => liveAmountsOf(l, null)));
      for (const [hp, set] of byA) {
        if (!liveHps.has(hp)) continue;
        for (const t of set) if (!sums || sums.has(t)) add(hp, t);
      }
      return tags;
    }
    for (const [a, set] of byA) {
      if (perA && !S.flat[off][a]) continue;
      const sums = sumOf(lasts.map(l => liveAmountsOf(l, a)));
      for (const t of sums || set) {
        if (validTotals && !validTotals.has(t)) continue;
        add(a, t);
      }
    }
    return tags;
  };
  const narrowPassed = (passed, forward) => {
    let changed = false;
    const fits = new Map();
    for (const x of passed) {
      const a = x % SPAN;
      if (!fits.has(a)) fits.set(a, new Set());
      fits.get(a).add(totals[Math.floor(x / SPAN)]);
    }
    const all = new Set([...fits.values()].flatMap(set => [...set]));
    if (before && stillSince(V, lasts.at(-1).change)) {
      const next = new Map();
      for (const [k, hs] of V.chain) {
        const want = span ? fits.get(KEY_HP[k]) : all;
        const was = before.get(k);
        if (!want || !was) continue;
        const keep = hs.filter(h => was.some(h0 => h0 >= h && want.has(rest + h0 - h)));
        if (keep.length < hs.length) changed = true;
        if (keep.length) next.set(k, keep);
      }
      if (next.size < V.chain.size) changed = true;
      V.chain = next;
    }
    if (span && lasts.length === 1) {
      const byHp = new Map([...fits].map(([hp, set]) => [hp, new Set([...set].map(t => t - rest))]));
      if (shrinkDealtByHp(lasts[0].change, byHp)) changed = true;
    }
    for (const [i, l] of lasts.entries()) {
      const others = new Map();
      const ok = new Set();
      for (const [v, set] of l.byA) {
        const want = perA ? fits.get(v) : all;
        if (!want?.size) continue;
        const key = perA ? v : -1;
        if (!others.has(key)) others.set(key, sumOf(lasts.filter((_, j) => j !== i).map(o => liveAmountsOf(o, perA ? v : null))));
        const rests = others.get(key);
        for (const d of set) {
          if (l.change.dealtOk && !l.change.dealtOk.has(v * HP_BITS + d)) continue;
          if (!rests) { ok.add(v * HP_BITS + d); continue; }
          for (const t of want) if (rests.has(t - d)) { ok.add(v * HP_BITS + d); break; }
        }
      }
      if (shrinkDealtOk(l.change, ok)) changed = true;
      if (forward) narrowDealt(l.victim, l.change, l.change.dealtOk);
    }
    return changed;
  };
  return { byA, allowedTags, narrowPassed, index, totals };
}

/** Keep, for each key in `byKey`, only the values of `stat` it lists. */
function tie(rec, stat, byKey) {
  let t = rec.ties[stat];
  const wordMemo = new Map();
  const wordsOf = (vs) => {
    let w = wordMemo.get(vs);
    if (!w) { w = tieWords(vs); wordMemo.set(vs, w); }
    return w;
  };
  if (!t) {
    t = newTie();
    rec.ties[stat] = t;
    for (const [k, vs] of byKey) [t[2 * k], t[2 * k + 1]] = wordsOf(vs);
    rec.tieVer = (rec.tieVer || 0) + 1;
    return true;
  }
  let changed = false;
  for (const [k, vs] of byKey) {
    const [lo, hi] = wordsOf(vs);
    const nlo = (t[2 * k] & lo) >>> 0;
    const nhi = (t[2 * k + 1] & hi) >>> 0;
    if (nlo !== t[2 * k] || nhi !== t[2 * k + 1]) {
      t[2 * k] = nlo;
      t[2 * k + 1] = nhi;
      changed = true;
    }
  }
  if (changed) rec.tieVer = (rec.tieVer || 0) + 1;
  return changed;
}

/**
 * The flat stat a change reads of the very Pokemon it moves - its own Attack
 * in its recoil, its drain, a Foul Play on it or its confusion self-hit - or
 * null. Such a change says which values of that stat go with which key.
 */
const maxHp = (rec, hp) => rec.hpTable[hp];
const tiedStat = (rec, change) => (change.table && change.via && change.via.rec === rec && !change.via.dim ? change.via.stat : null);

// Advance the HP history by one displayed change. The live reader
// and a trace have different sources for the HP interval and the
// surviving inputs. Both project the very same rows onto keys and
// source values before applying any resulting cuts to other Pokemon.
function advanceHP(rec, change, token, survived, {
  allowed, viaAliveOf, sourceMaskOf, ev = false, replay = false, filterTags = null,
}) {
  let next = new Map();
  const supported = change.via ? new Uint8Array(SPAN) : null;
  // Only a trace can already know whether a later change will
  // need these amounts. It can also have ruled some out since
  // the table was recorded.
  const victim = replay && change.dealtOf && change.victim;
  const amountsByStat = victim && victim._replayedDealt;
  const amountMask = victim && victim.dealtOk;
  const dealt = (!replay || change.feedsDealt) && change.dealtBy && token !== null && !change.noDealt ? new Map() : null;
  const dealtByV = dealt ? new Array(SPAN) : null;
  const dealtOk = change.dealtOf && token !== null ? new Set() : null;
  const sourceOk = change.sourceStates && token !== null ? new Uint8Array(change.sourceStates.length) : null;
  const passed = change.after && token !== null ? new Set() : null;
  // A hit that reads its attacker's own HP - Water Spout, a pinch ability -
  // beside the attacker's own flat stat says which values of that stat go
  // with which of the attacker's keys.
  const trackSourceTied = !!(sourceOk && change.via && change.via.rec === change.dealtBy && change.via.rec !== rec && !change.via.dim);
  const sourceTiedLo = trackSourceTied ? new Uint32Array(change.sourceStates.length) : null;
  const sourceTiedHi = trackSourceTied ? new Uint8Array(change.sourceStates.length) : null;
  const membersOf = change.sourceStates
    ? si => (change.sourceMembers ? change.sourceMembers[si] : [change.sourceStates[si]])
    : null;
  const tExtraIdx = change.sourceStates
    ? (change.extras || []).findIndex(ex => ex.owner === rec.id && FLAT.includes(ex.stat))
    : -1;
  const tExtraStat = tExtraIdx >= 0 ? change.extras[tExtraIdx].stat : null;
  const siExtraVals = tExtraStat
    ? change.sourceStates.map((_, si) => [...new Set(membersOf(si).map(tup => tup[2 + tExtraIdx]))])
    : null;
  const siExtraMask = siExtraVals
    ? siExtraVals.map(evs => { let m = 0; for (let i = 0; i < evs.length; i++) m = maskOr(m, maskBit(evs[i])); return m; })
    : null;
  const heldExtra = tExtraStat ? rec.ties[tExtraStat] : null;
  const extraByKey = tExtraStat && token !== null ? new Map() : null;
  // A hit before this line may already have ruled out a source
  // state or stat that was possible when the table was read.
  const viaLive = change.table && change.via ? viaAliveOf(change.via) : null;
  const siLive = change.table && change.sourceStates ? sourceMaskOf(change, true) : null;
  const done = new Map();
  const allowAt = new Map();
  const tied = tiedStat(rec, change);
  const held = tied ? rec.ties[tied] : null;
  const byKey = tied && token !== null ? new Map() : null;
  // Keys with the same list, tie mask, max HP and dimension value share the
  // HPs and tied values they keep.
  const shared = change.byKey || change.perKey ? null : new Map();
  let viaLo = 0xffffffff >>> 0;
  let viaHi = 1;
  if (viaLive) {
    viaLo = 0;
    viaHi = 0;
    for (let v = 0; v < 32; v++) if (viaLive[v]) viaLo |= (1 << v);
    if (viaLive[32]) viaHi = 1;
  }
  // Only HP references can exceed the 33-bit Stat Point mask.
  const wide = ev && change.via?.dim === 'hp';
  const readsAmount = replay ? change.dealtOf : dealtOk;
  const fastDecode = !!(!wide && change.table && !readsAmount && !filterTags && !survived && !tied && !tExtraStat
    && !sourceOk && !passed && !siLive && !change.perKey);
  const evalDone = (g, h, M, allow, k) => {
    let res = change.perKey ? null : done.get(g);
    if (!res) {
      res = { hs: [], via: [], pv: null, pvx: null };
      if (change.same) {
        const fits = (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || (replay ? change.allow(M, h) : change.allow(M, h, k)));
        if (fits && (!allow || (h >= allow[0] && h <= allow[1]))) res.hs.push(h);
      } else if (change.band) {
        let lo = change.band === 'up' ? h : 0;
        let hi = change.band === 'down' ? h : M;
        if (allow) { lo = Math.max(lo, allow[0]); hi = Math.min(hi, allow[1]); }
        for (let x = lo; x <= hi; x++) res.hs.push(x);
      } else if (fastDecode) {
        if (!replay && !change._sharedRows) change._sharedRows = new Map();
        let row = change._sharedRows?.get(g);
        if (!row) {
          row = decodeRowCached(change.table.get(g));
          change._sharedRows?.set(g, row);
        }
        const words = row.groups;
        const aLo = allow ? allow[0] : 0;
        const aHi = allow ? allow[1] : HP_BITS;
        let sLo = 0;
        let sHi = 0;
        const hs = [];
        for (let j = 0; j < words.length; j += 2) {
          const h2 = words[j] >>> 1;
          if (h2 < aLo || h2 > aHi) continue;
          const lo = words[j + 1] & viaLo;
          const hi = words[j] & 1 & viaHi;
          if (lo | hi) {
            hs.push(h2);
            sLo |= lo;
            sHi |= hi;
            if (dealtByV) {
              const d = h - h2;
              let b = lo;
              while (b) {
                const bit = b & -b;
                const v = 31 - Math.clz32(bit);
                let s = dealtByV[v];
                if (!s) s = dealtByV[v] = new Set();
                s.add(d);
                b ^= bit;
              }
              if (hi) {
                let s = dealtByV[32];
                if (!s) s = dealtByV[32] = new Set();
                s.add(d);
              }
            }
          }
        }
        res.hs = hs;
        if (supported) {
          const via = [];
          if (sLo) for (let v = 0; v < 32; v++) if (sLo & (1 << v)) via.push(v);
          if (sHi) via.push(32);
          res.via = via;
        }
      } else {
        const pairs = change.table.get(g);
        if (pairs && pairs.length) {
          const amounts = readsAmount ? change.dealtOf.get(g) : null;
          const fatal = survived ? change.lethal?.get(g) : null;
          const aLo = allow ? allow[0] : 0;
          const aHi = allow ? allow[1] : HP_BITS;
          const hs = [];
          let sLo = 0;
          let sHi = 0;
          const pv = tied && !tExtraStat ? [] : null;
          const pvx = tExtraStat ? [] : null;
          if (++hStamp >= 0xffffffff) { hpStamp.fill(0); hStamp = 1; }
          for (let j = 0; j < pairs.length; j++) {
            if (fatal && !fatal[j]) continue;
            const packed = pairs[j];
            const h2 = fatal ? 1 : (packed & 4095);
            if (h2 < aLo || h2 > aHi) continue;
            const tag = packed >>> 12;
            const si = tag < SPAN ? 0 : (tag * INV_SPAN) | 0;
            const v = tag - si * SPAN;
            if (viaLive && !viaLive[v]) continue;
            if (siLive && !siLive[si]) continue;
            if (filterTags && !filterTags.has(tag)) continue;
            if (amounts) {
              const d = amounts[j];
              if (amountsByStat && !amountsByStat.get(v)?.has(d)) continue;
              if (amountMask && !amountMask.has(v * HP_BITS + d)) continue;
              if (dealtOk) dealtOk.add(v * HP_BITS + d);
            }
            if (sourceOk && !pvx) sourceOk[si] = 1;
            if (sourceTiedLo && !pvx) {
              if (v < 32) sourceTiedLo[si] |= (1 << v);
              else sourceTiedHi[si] = 1;
            }
            if (passed) passed.add(tag);
            if (hpStamp[h2] !== hStamp) { hpStamp[h2] = hStamp; hs.push(h2); }
            if (wide) res.via.push(v);
            else if (v < 32) sLo |= (1 << v);
            else sHi = 1;
            if (pvx) pvx.push(h2, v, si);
            else if (pv) pv.push(h2, v);
            if (dealtByV) {
              let s = dealtByV[v];
              if (!s) s = dealtByV[v] = new Set();
              s.add(h - h2);
            }
          }
          res.hs = hs;
          if (supported && !wide) {
            const via = [];
            if (sLo) for (let v = 0; v < 32; v++) if (sLo & (1 << v)) via.push(v);
            if (sHi) via.push(32);
            res.via = via;
          }
          res.pv = pv;
          res.pvx = pvx;
        }
      }
      if (!change.perKey) done.set(g, res);
    }
    return res;
  };
  if (rec.chain instanceof KeyChain && rec.chain.groups && shared && !held && !tExtraStat && !change.allowDims && !change.allowGrid) {
    const dim = change.dim;
    const dimArr = dim ? KEY_DIM[dim] : null;
    const preChainId = rec.chain.id;
    const groups = rec.chain.groups;
    const nextGroups = [];
    const evalGrp = (hs, M, allow, gk) => {
      let group = shared.get(hs);
      if (!group) { group = new Map(); shared.set(hs, group); }
      const had = group.get(gk);
      if (had !== undefined) return had;
      const out = [];
      if (++gStamp >= 0xffffffff) { grpHpStamp.fill(0); gStamp = 1; }
      const vs = byKey ? new Set() : null;
      for (let hi = 0; hi < hs.length; hi++) {
        const h = hs[hi];
        const res = evalDone(gk * HP_BITS + h, h, M, allow, 0);
        if (tied && res.pv) {
          for (let j = 0; j < res.pv.length; j += 2) {
            const h2 = res.pv[j];
            const v = res.pv[j + 1];
            if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
            if (vs) vs.add(v);
            if (supported) supported[v] = 1;
          }
        } else {
          const rhs = res.hs;
          for (let j = 0; j < rhs.length; j++) {
            const h2 = rhs[j];
            if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
          }
          if (supported) for (let j = 0; j < res.via.length; j++) supported[res.via[j]] = 1;
        }
      }
      const ans = out.length ? { list: out, vs } : null;
      group.set(gk, ans);
      return ans;
    };
    for (let gi = 0; gi < groups.length; gi++) {
      const grp = groups[gi];
      const hp = grp.hp;
      const M = maxHp(rec, hp);
      let allow = null;
      if (token !== null) {
        if (!allowAt.has(M)) allowAt.set(M, allowed(rec, M, token, survived));
        allow = allowAt.get(M);
        if (!allow) continue;
      }
      if (!dim || grp[dim] >= 0) {
        const gk = hp * SPAN + (dim ? grp[dim] : 0);
        const ans = evalGrp(grp.val, M, allow, gk);
        if (ans) {
          nextGroups.push({ hp, def: grp.def, spd: grp.spd, val: ans.list, keys: grp.keys, parent: grp, parentChainId: preChainId });
          if (byKey) {
            const ks = grp.keys;
            for (let j = 0; j < ks.length; j++) byKey.set(ks[j], ans.vs);
          }
        }
      } else {
        const ks = grp.keys;
        splitCounts.fill(0);
        for (let j = 0; j < ks.length; j++) splitCounts[dimArr[ks[j]]]++;
        let off = 0;
        for (let d = 0; d < SPAN; d++) { splitOffsets[d] = off; splitCursor[d] = off; off += splitCounts[d]; }
        splitOffsets[SPAN] = off;
        for (let j = 0; j < ks.length; j++) {
          const k = ks[j];
          splitBuf[splitCursor[dimArr[k]]++] = k;
        }
        for (let d = 0; d < SPAN; d++) {
          const start = splitOffsets[d];
          const end = splitOffsets[d + 1];
          if (start === end) continue;
          const ans = evalGrp(grp.val, M, allow, hp * SPAN + d);
          if (ans) {
            const subKeys = splitBuf.slice(start, end);
            nextGroups.push({
              hp,
              def: dim === 'def' ? d : grp.def,
              spd: dim === 'spd' ? d : grp.spd,
              val: ans.list,
              keys: subKeys,
              parent: grp,
              parentChainId: preChainId,
            });
            if (byKey) {
              for (let j = 0; j < subKeys.length; j++) byKey.set(subKeys[j], ans.vs);
            }
          }
        }
      }
    }
    next = new KeyChain(nextGroups);
  } else {
    for (const [k, hs] of rec.chain) {
      const hp = KEY_HP[k];
      const M = maxHp(rec, hp);
      let allow = null;
      if (token !== null) {
        if (!allowAt.has(M)) allowAt.set(M, allowed(rec, M, token, survived));
        allow = allowAt.get(M);
        if (!allow) continue;
      }
      if (!dimAllowed(change, k)) continue;
      const gk = keyGroup(change, k);
      const heldExtraMask = heldExtra ? tieMask(heldExtra, k) : 0;
      const gKey = heldExtra
        ? (held ? `${tieMask(held, k)}|${heldExtraMask}|${gk}` : heldExtraMask * (SPAN * SPAN) + gk)
        : (held ? tieMask(held, k) * (SPAN * SPAN) + gk : gk);
      let group = null;
      if (shared) {
        group = shared.get(hs);
        if (!group) { group = new Map(); shared.set(hs, group); }
        const had = group.get(gKey);
        if (had !== undefined) {
          if (had) {
            next.set(k, had.list);
            if (byKey) byKey.set(k, had.vs);
            if (extraByKey) extraByKey.set(k, had.extraVs);
          }
          continue;
        }
      }
      const out = [];
      if (++gStamp >= 0xffffffff) { grpHpStamp.fill(0); gStamp = 1; }
      const vs = byKey ? new Set() : null;
      const extraVs = extraByKey ? new Set() : null;
      for (const h of hs) {
        const res = evalDone(gk * HP_BITS + h, h, M, allow, k);
        if (tExtraStat && res.pvx) {
          for (let j = 0; j < res.pvx.length; j += 3) {
            const h2 = res.pvx[j];
            const v = res.pvx[j + 1];
            const si = res.pvx[j + 2];
            if (held && !tieHas(held, k, v)) continue;
            if (heldExtra && !maskAnd(heldExtraMask, siExtraMask[si])) continue;
            if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
            if (vs) vs.add(v);
            if (extraVs) {
              const evs = siExtraVals[si];
              for (let ei = 0; ei < evs.length; ei++) {
                const ev = evs[ei];
                if (!heldExtra || maskHas(heldExtraMask, ev)) extraVs.add(ev);
              }
            }
            if (supported) supported[v] = 1;
            if (sourceOk) sourceOk[si] = 1;
            if (sourceTiedLo) {
              if (v < 32) sourceTiedLo[si] |= (1 << v);
              else sourceTiedHi[si] = 1;
            }
          }
          continue;
        }
        if (tied && res.pv) {
          for (let j = 0; j < res.pv.length; j += 2) {
            const v = res.pv[j + 1];
            if (held && !tieHas(held, k, v)) continue;
            const h2 = res.pv[j];
            if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
            if (vs) vs.add(v);
            if (supported) supported[v] = 1;
          }
          continue;
        }
        const rhs = res.hs;
        for (let j = 0; j < rhs.length; j++) {
          const h2 = rhs[j];
          if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
        }
        if (supported) for (let j = 0; j < res.via.length; j++) supported[res.via[j]] = 1;
      }
      const list = out.length ? out : null;
      if (group) group.set(gKey, list ? { list, vs, extraVs } : null);
      if (list) {
        next.set(k, list);
        if (byKey) byKey.set(k, vs);
        if (extraByKey) extraByKey.set(k, extraVs);
      }
    }
  }
  if (byKey) tie(rec, tied, byKey);
  if (extraByKey) tie(rec, tExtraStat, extraByKey);
  if (passed) change.after(passed);
  if (dealtByV) {
    for (let v = 0; v < SPAN; v++) if (dealtByV[v]) dealt.set(v, dealtByV[v]);
  }
  const source = sourceOk && { sourceOk, sourceTiedLo, sourceTiedHi, membersOf };
  return { next, supported, dealt, dealtOk, source };
}

// A display can constrain the attacker's own HP and other
// participants' stats. Apply those constraints after moving the
// recipient, with each reader's own way of advancing earlier changes.
function projectSource(change, { sourceOk, sourceTiedLo, sourceTiedHi, membersOf }, byId, narrow, narrowVia, touch) {
  const S = change.dealtBy;
  const states = [];
  for (let si = 0; si < sourceOk.length; si++) if (sourceOk[si]) states.push(...membersOf(si));
  const allowSet = change.sourceStates[0][0] === null ? null : new Set(states.map(([M, h]) => M * HP_BITS + h));
  const exList = (change.extras || []).map((ex, m) => ({
    rec: byId.get(ex.owner), stat: ex.stat, dim: !FLAT.includes(ex.stat), col: 2 + m,
  }));
  const sDimEx = exList.find(ex => ex.rec === S && ex.dim) || null;
  const sAllowDims = sDimEx ? { dim: sDimEx.stat, values: new Set(states.map(s => s[sDimEx.col])) } : null;
  if (allowSet || sDimEx) {
    const gate = narrow(S, { allowSet, allowDims: sAllowDims });
    if (allowSet) change.sourceGate = gate;
  }
  if (sourceTiedLo && S.chain && (allowSet || exList.some(ex => ex.rec === S))) {
    applySourceTiedBits(S, change.via.stat, sourceTiedLo, sourceTiedHi, membersOf, allowSet, sDimEx, exList, !!touch);
  }
  if (exList.length === 2 && exList[0].rec === exList[1].rec && !exList[0].dim && !exList[1].dim && exList[0].stat !== exList[1].stat) {
    const R = exList[0].rec;
    const name = pairName(exList[0].stat, exList[1].stat);
    const first = name.startsWith(`${exList[0].stat}|`);
    const m = new Uint8Array(SPAN * SPAN);
    for (const st of states) {
      const x = st[exList[0].col];
      const y = st[exList[1].col];
      m[first ? x * SPAN + y : y * SPAN + x] = 1;
    }
    const had = R.ties[name];
    let pairChanged = !had;
    if (had) {
      for (let i = 0; i < had.length; i++) {
        const next = had[i] & m[i];
        if (next !== had[i]) { had[i] = next; pairChanged = true; }
      }
    } else R.ties[name] = m;
    if (pairChanged) R.tieVer = (R.tieVer || 0) + 1;
  }
  for (const ex of exList) {
    if (ex.dim && ex.rec !== S) {
      narrow(ex.rec, { allowDims: { dim: ex.stat, values: new Set(states.map(s => s[ex.col])) } });
    } else if (!ex.dim) {
      touch?.(ex.rec);
      const ok = new Uint8Array(SPAN);
      for (const s of states) ok[s[ex.col]] = 1;
      narrowVia({ rec: ex.rec, stat: ex.stat }, ok);
    }
  }
}

function applySourceTiedBits(S, stat, sourceTiedLo, sourceTiedHi, membersOf, allowSet, sDimEx, exList, bumpTieVer) {
  const nS = sourceTiedLo.length;
  for (const ex of exList) {
    if (ex.rec !== S || ex.dim || ex.stat === stat) continue;
    const name = pairName(stat, ex.stat);
    const first = name.startsWith(`${stat}|`);
    const m = new Uint8Array(SPAN * SPAN);
    for (let si = 0; si < nS; si++) {
      const lo = sourceTiedLo[si];
      const hi = sourceTiedHi[si];
      if (!(lo | hi)) continue;
      const members = membersOf(si);
      for (let mi = 0; mi < members.length; mi++) {
        const x = members[mi][ex.col];
        let b = lo;
        while (b) {
          const bit = b & -b;
          const v = 31 - Math.clz32(bit);
          m[first ? v * SPAN + x : x * SPAN + v] = 1;
          b ^= bit;
        }
        if (hi) m[first ? 32 * SPAN + x : x * SPAN + 32] = 1;
      }
    }
    const had = S.ties[name];
    let pairChanged = !had;
    if (had) {
      for (let i = 0; i < had.length; i++) {
        const next = had[i] & m[i];
        if (next !== had[i]) { had[i] = next; pairChanged = true; }
      }
    } else S.ties[name] = m;
    if (bumpTieVer && pairChanged) S.tieVer = (S.tieVer || 0) + 1;
  }
  if (!allowSet && !sDimEx) return;
  const anyHp = [];
  const byMax = new Map();
  for (let si = 0; si < nS; si++) {
    const lo = sourceTiedLo[si];
    const hi = sourceTiedHi[si];
    if (!(lo | hi)) continue;
    const members = membersOf(si);
    for (let mi = 0; mi < members.length; mi++) {
      const st = members[mi];
      if (st[0] === null) anyHp.push([st, lo, hi]);
      else {
        let list = byMax.get(st[0]);
        if (!list) { list = []; byMax.set(st[0], list); }
        list.push([st, lo, hi]);
      }
    }
  }
  const maskMemo = new Map();
  const dimCol = sDimEx ? sDimEx.col : -1;
  const dimArr = sDimEx ? KEY_DIM[sDimEx.stat] : null;
  const hpTable = S.hpTable;
  const maskFor = (hs, M, xd) => {
    let byM = maskMemo.get(hs);
    if (!byM) { byM = new Map(); maskMemo.set(hs, byM); }
    const mk = xd !== null ? M * SPAN + xd : M;
    let ans = byM.get(mk);
    if (ans !== undefined) return ans;
    let mLo = 0;
    let mHi = 0;
    for (let i = 0; i < anyHp.length; i++) {
      const entry = anyHp[i];
      if (xd !== null && entry[0][dimCol] !== xd) continue;
      mLo |= entry[1];
      mHi |= entry[2];
    }
    const atMax = byMax.get(M);
    if (atMax) {
      if (++hStamp >= 0xffffffff) { hpStamp.fill(0); hStamp = 1; }
      for (let i = 0; i < hs.length; i++) hpStamp[hs[i]] = hStamp;
      for (let i = 0; i < atMax.length; i++) {
        const entry = atMax[i];
        if (hpStamp[entry[0][1]] !== hStamp) continue;
        if (xd !== null && entry[0][dimCol] !== xd) continue;
        mLo |= entry[1];
        mHi |= entry[2];
      }
    }
    ans = [mLo >>> 0, mHi & 1];
    byM.set(mk, ans);
    return ans;
  };
  let t = S.ties[stat];
  const created = !t;
  if (!t) {
    t = newTie();
    S.ties[stat] = t;
  }
  let changed = created;
  if (S.chain instanceof KeyChain && S.chain.groups) {
    const groups = S.chain.groups;
    for (let gi = 0; gi < groups.length; gi++) {
      const grp = groups[gi];
      const M = hpTable[grp.hp];
      const hs = grp.val;
      const ks = grp.keys;
      if (!sDimEx || grp[sDimEx.stat] >= 0) {
        const xd = sDimEx ? grp[sDimEx.stat] : null;
        const [lo, hi] = maskFor(hs, M, xd);
        if (created) {
          for (let j = 0; j < ks.length; j++) {
            const k = ks[j];
            t[2 * k] = lo;
            t[2 * k + 1] = hi;
          }
        } else {
          for (let j = 0; j < ks.length; j++) {
            const k = ks[j];
            const nlo = (t[2 * k] & lo) >>> 0;
            const nhi = (t[2 * k + 1] & hi) >>> 0;
            if (nlo !== t[2 * k] || nhi !== t[2 * k + 1]) {
              t[2 * k] = nlo;
              t[2 * k + 1] = nhi;
              changed = true;
            }
          }
        }
      } else {
        for (let j = 0; j < ks.length; j++) {
          const k = ks[j];
          const [lo, hi] = maskFor(hs, M, dimArr[k]);
          if (created) {
            t[2 * k] = lo;
            t[2 * k + 1] = hi;
          } else {
            const nlo = (t[2 * k] & lo) >>> 0;
            const nhi = (t[2 * k + 1] & hi) >>> 0;
            if (nlo !== t[2 * k] || nhi !== t[2 * k + 1]) {
              t[2 * k] = nlo;
              t[2 * k + 1] = nhi;
              changed = true;
            }
          }
        }
      }
    }
  } else {
    for (const [k, hs] of S.chain) {
      const M = hpTable[KEY_HP[k]];
      const xd = sDimEx ? dimArr[k] : null;
      const [lo, hi] = maskFor(hs, M, xd);
      if (created) {
        t[2 * k] = lo;
        t[2 * k + 1] = hi;
      } else {
        const nlo = (t[2 * k] & lo) >>> 0;
        const nhi = (t[2 * k + 1] & hi) >>> 0;
        if (nlo !== t[2 * k] || nhi !== t[2 * k + 1]) {
          t[2 * k] = nlo;
          t[2 * k + 1] = nhi;
          changed = true;
        }
      }
    }
  }
  if (bumpTieVer && changed) S.tieVer = (S.tieVer || 0) + 1;
}

// The live evidence pass and replay of its trace walk the same HP
// histories. Keep their row readers and tests for grouping separate.
// Until a step needs individual keys, each group shares one list of
// HP values or, when tracking a stat, one map of HP to stat masks.
function startBackward(rec, track, full, individual) {
  const starts = new Map();
  if (!individual && !(track && rec.ties[track]) && rec.chain instanceof KeyChain && rec.chain.groups) {
    const aliveGroups = [];
    if (full) for (const g of rec.chain.groups) {
      const hs = g.val;
      if (track && !starts.has(hs)) starts.set(hs, new Map(hs.map(h => [h, full])));
      aliveGroups.push({ hp: g.hp, def: g.def, spd: g.spd, val: track ? starts.get(hs) : hs, keys: g.keys, src: g, root: g });
    }
    return { alive: null, aliveGroups };
  }
  const alive = new Map();
  for (const [k, hs] of rec.chain) {
    const m = track && rec.ties[track] ? maskAnd(full, tieMask(rec.ties[track], k)) : full;
    if (!m) continue;
    let byMask = starts.get(hs);
    if (!byMask) { byMask = new Map(); starts.set(hs, byMask); }
    if (!byMask.has(m)) byMask.set(m, new Map(hs.map(h => [h, m])));
    alive.set(k, byMask.get(m));
  }
  return { alive, aliveGroups: null };
}

function expandBackward(groups, track, full) {
  const map = new Map();
  const lists = track ? null : new Map();
  for (const { val, keys } of groups) {
    if (lists && !lists.has(val)) lists.set(val, new Map(val.map(h => [h, full])));
    const states = lists ? lists.get(val) : val;
    for (let j = 0; j < keys.length; j++) map.set(keys[j], states);
  }
  return map;
}

function pathSize(groups) {
  let n = 0;
  for (const group of groups) n += group.keys.length;
  return n;
}

function pathValues(alive, groups) {
  const byKey = new Map(), values = new Map();
  const of = states => {
    if (!values.has(states)) {
      let m = 0;
      for (const x of states.values()) m = maskOr(m, x);
      values.set(states, maskValues(m));
    }
    return values.get(states);
  };
  if (groups) {
    for (const { val, keys } of groups) {
      const vs = of(val);
      for (let j = 0; j < keys.length; j++) byKey.set(keys[j], vs);
    }
  } else {
    for (const [k, states] of alive) byKey.set(k, of(states));
  }
  return byKey;
}

function precedingGroups(rec, aliveGroups, { change, token, survived, track, full, follows, byKey,
  shared, allowed, allowAt, viaAllow, fatalOf, rawLoop, rawRowOf, rowOf,
  seen, sameSeen, dealtSeen, byHpSeen, passed, dealtPassed, siOut }) {
  const prevGroups = [];
  if (!track) {
    let allowLo = 0xffffffff >>> 0;
    let allowHi = 1;
    if (viaAllow) {
      allowLo = 0;
      allowHi = 0;
      for (let v = 0; v < 32; v++) if (viaAllow[v]) allowLo |= (1 << v);
      if (viaAllow[32]) allowHi = 1;
    }
    let seenLo = 0;
    let seenHi = 0;
    for (let gi = 0; gi < aliveGroups.length; gi++) {
      const a = aliveGroups[gi];
      const p = a.src.parent;
      const hs = p.val;
      const later = a.val;
      const hp = a.hp;
      const M = rec.hpTable[hp];
      let allow = null;
      if (token !== null) {
        if (!allowAt.has(M)) allowAt.set(M, allowed(rec, M, token, survived));
        allow = allowAt.get(M);
        if (!allow) continue;
      }
      const gk = hp * SPAN + (change.dim ? a[change.dim] : 0);
      let byLater = shared.get(hs);
      if (!byLater) { byLater = new Map(); shared.set(hs, byLater); }
      let group = byLater.get(later);
      if (!group) { group = new Map(); byLater.set(later, group); }
      let had = group.get(gk);
      if (had === undefined) {
        let minL = Infinity;
        let maxL = -1;
        if (change.band) {
          const aLo = allow ? allow[0] : 0;
          const aHi = allow ? allow[1] : M;
          for (let x = 0; x < later.length; x++) {
            const lx = later[x];
            if (lx >= aLo && lx <= aHi) {
              if (lx < minL) minL = lx;
              if (lx > maxL) maxL = lx;
            }
          }
        } else {
          for (let x = 0; x < later.length; x++) byHpBool[later[x]] = 1;
        }
        let keep = null;
        let keptCount = 0;
        for (let hi = 0; hi < hs.length; hi++) {
          const h = hs[hi];
          let ok = false;
          if (change.same) {
            ok = !!byHpBool[h] && (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h, a.keys[0]));
            if (ok && sameSeen) sameSeen.add(M * HP_BITS + h);
          } else if (change.band) {
            ok = change.band === 'up' ? (maxL >= h && maxL >= 0)
              : change.band === 'down' ? (minL <= h && minL <= M)
                : (minL <= maxL);
          } else if (rawLoop) {
            const row = rawRowOf(gk * HP_BITS + h, hp, h);
            const { pAfter, pAt, pStart, pTags, pAmt, pSis, pDone } = row;
            let byHpSet = byHpSeen ? byHpSeen.get(hp) : null;
            for (let pi = 0; pi < pAfter.length; pi++) {
              const h2 = pAfter[pi];
              if (!byHpBool[h2]) continue;
              ok = true;
              if (pDone[pi]) continue;
              pDone[pi] = 1;
              const v = pAt[pi];
              if (seen) { if (v < 32) seenLo |= (1 << v); else seenHi = 1; }
              if (dealtSeen) dealtSeen.add(v * HP_BITS + h - h2);
              if (byHpSeen) {
                if (!byHpSet) { byHpSet = new Set(); byHpSeen.set(hp, byHpSet); }
                byHpSet.add(h - h2);
              }
              if (pStart) {
                const q0 = pStart[pi];
                const q1 = pStart[pi + 1];
                if (pTags) for (let q = q0; q < q1; q++) passed.add(pTags[q]);
                if (pAmt) for (let q = q0; q < q1; q++) dealtPassed.add(v * HP_BITS + pAmt[q]);
                if (siOut) for (let q = q0; q < q1; q++) siOut[pSis[q]] = 1;
              }
            }
          } else {
            const g = gk * HP_BITS + h;
            const fatal = fatalOf?.get(g);
            const row = rowOf(g);
            if (!fatal && !change.dealtOk) {
              const words = row.groups;
              if (seen) {
                for (let j = 0; j < words.length; j += 2) {
                  if (!byHpBool[words[j] >>> 1]) continue;
                  const lo = words[j + 1] & allowLo;
                  const hi = words[j] & 1 & allowHi;
                  if (lo | hi) { ok = true; seenLo |= lo; seenHi |= hi; }
                }
              } else {
                for (let j = 0; j < words.length; j += 2) {
                  if (!byHpBool[words[j] >>> 1]) continue;
                  if ((words[j + 1] & allowLo) | (words[j] & 1 & allowHi)) { ok = true; break; }
                }
              }
            } else {
              const { after, at } = row.pairs(fatal);
              for (let j = 0; j < after.length; j++) {
                if (fatal && !fatal[j]) continue;
                const h2 = fatal ? 1 : after[j];
                if (!byHpBool[h2]) continue;
                const v = at[j];
                if (viaAllow && !viaAllow[v]) continue;
                if (change.dealtOk && !change.dealtOk.has(v * HP_BITS + h - h2)) continue;
                ok = true;
                if (seen) { if (v < 32) seenLo |= (1 << v); else seenHi = 1; }
                else break;
              }
            }
          }
          if (ok) {
            if (keep) keep.push(h);
            keptCount++;
          } else if (!keep) {
            keep = hs.slice(0, hi);
          }
        }
        if (!change.band) for (let x = 0; x < later.length; x++) byHpBool[later[x]] = 0;
        had = keptCount ? (keep || hs) : null;
        group.set(gk, had);
      }
      if (had) {
        prevGroups.push({ hp, def: a.def, spd: a.spd, val: had, keys: a.keys, src: p, root: a.root });
      }
    }
    if (seen) {
      if (seenLo) for (let v = 0; v < 32; v++) if (seenLo & (1 << v)) seen[v] = 1;
      if (seenHi) seen[32] = 1;
    }
  } else {
    let allowLo = 0xffffffff >>> 0;
    let allowHi = 1;
    if (viaAllow) {
      allowLo = 0;
      allowHi = 0;
      for (let v = 0; v < 32; v++) if (viaAllow[v]) allowLo |= (1 << v);
      if (viaAllow[32]) allowHi = 1;
    }
    let seenLo = 0;
    let seenHi = 0;
    const useGroups = !change.dealtOk && !follows && !byKey;
    for (let gi = 0; gi < aliveGroups.length; gi++) {
      const a = aliveGroups[gi];
      const p = a.src.parent;
      const hs = p.val;
      const later = a.val;
      const hp = a.hp;
      const M = rec.hpTable[hp];
      let allow = null;
      if (token !== null) {
        if (!allowAt.has(M)) allowAt.set(M, allowed(rec, M, token, survived));
        allow = allowAt.get(M);
        if (!allow) continue;
      }
      const gk = hp * SPAN + (change.dim ? a[change.dim] : 0);
      let byLater = shared.get(hs);
      if (!byLater) { byLater = new Map(); shared.set(hs, byLater); }
      let group = byLater.get(later);
      if (!group) { group = new Map(); byLater.set(later, group); }
      let had = group.get(gk);
      if (had === undefined) {
        const keep = new Map();
        const vs = byKey ? new Set() : null;
        const span = change.band ? bandSpan(later, change.band, M, allow) : null;
        let byHp = null;
        if (!change.same && !span) {
          byHp = byHpScratch;
          for (const [x, mx] of later) if (x <= M + 1) byHp[x] = mx;
        }
        for (let hi = 0; hi < hs.length; hi++) {
          const h = hs[hi];
          let m = 0;
          if (change.same) {
            if (later.has(h) && (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h, a.keys[0]))) {
              m = later.get(h);
              if (m && sameSeen) sameSeen.add(M * HP_BITS + h);
            }
          } else if (span) {
            m = span(h);
          } else if (rawLoop) {
            const row = rawRowOf(gk * HP_BITS + h, hp, h);
            const { pAfter, pAt, pStart, pTags, pAmt, pSis, pDone } = row;
            let byHpSet = byHpSeen ? byHpSeen.get(hp) : null;
            for (let pi = 0; pi < pAfter.length; pi++) {
              const h2 = pAfter[pi];
              const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
              if (!mx) continue;
              const v = pAt[pi];
              if (follows && !maskHas(mx, v)) continue;
              m = maskOr(m, follows ? maskBit(v) : mx);
              if (vs) vs.add(v);
              if (pDone[pi]) continue;
              pDone[pi] = 1;
              if (seen) seen[v] = 1;
              if (dealtSeen) dealtSeen.add(v * HP_BITS + h - h2);
              if (byHpSeen) {
                if (!byHpSet) { byHpSet = new Set(); byHpSeen.set(hp, byHpSet); }
                byHpSet.add(h - h2);
              }
              if (pStart) {
                const q0 = pStart[pi];
                const q1 = pStart[pi + 1];
                if (pTags) for (let q = q0; q < q1; q++) passed.add(pTags[q]);
                if (pAmt) for (let q = q0; q < q1; q++) dealtPassed.add(v * HP_BITS + pAmt[q]);
                if (siOut) for (let q = q0; q < q1; q++) siOut[pSis[q]] = 1;
              }
            }
          } else {
            const g = gk * HP_BITS + h;
            const fatal = fatalOf?.get(g);
            const row = rowOf(g);
            if (!fatal && useGroups) {
              const words = row.groups;
              if (seen) {
                for (let j = 0; j < words.length; j += 2) {
                  const h2 = words[j] >>> 1;
                  const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                  if (!mx) continue;
                  const lo = words[j + 1] & allowLo;
                  const hi = words[j] & 1 & allowHi;
                  if (lo | hi) { m = maskOr(m, mx); seenLo |= lo; seenHi |= hi; }
                }
              } else {
                for (let j = 0; j < words.length; j += 2) {
                  const h2 = words[j] >>> 1;
                  const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                  if (!mx) continue;
                  if ((words[j + 1] & allowLo) | (words[j] & 1 & allowHi)) {
                    m = maskOr(m, mx);
                    if (m === full) break;
                  }
                }
              }
            } else {
              const { after, at } = row.pairs(fatal);
              for (let j = 0; j < after.length; j++) {
                if (fatal && !fatal[j]) continue;
                const h2 = fatal ? 1 : after[j];
                const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                if (!mx) continue;
                const v = at[j];
                if (viaAllow && !viaAllow[v]) continue;
                if (change.dealtOk && !change.dealtOk.has(v * HP_BITS + h - h2)) continue;
                if (follows && !maskHas(mx, v)) continue;
                m = maskOr(m, follows ? maskBit(v) : mx);
                if (vs) vs.add(v);
                if (seen) seen[v] = 1;
                else if (!vs && m === full) break;
              }
            }
          }
          if (m) keep.set(h, m);
        }
        if (byHp) for (const x of later.keys()) if (x <= M + 1) byHp[x] = 0;
        had = keep.size ? { keep, vs } : null;
        group.set(gk, had);
      }
      if (had) {
        prevGroups.push({ hp, def: a.def, spd: a.spd, val: had.keep, keys: a.keys, src: p, root: a.root });
        if (byKey) {
          const ks = a.keys;
          for (let j = 0; j < ks.length; j++) byKey.set(ks[j], had.vs);
        }
      }
    }
    if (seen) {
      if (seenLo) for (let v = 0; v < 32; v++) if (seenLo & (1 << v)) seen[v] = 1;
      if (seenHi) seen[32] = 1;
    }
  }
  return prevGroups;
}

// Revisit a hit with the source values still possible after later
// observations. A grouped chain can answer for a whole HP key at once.
function viaAliveOf(via) {
  if (!via) return null;
  const A = via.rec;
  if (!via.dim) return A.flat[via.stat];
  const ok = new Uint8Array(SPAN);
  const dimArr = via.dim === 'hp' ? KEY_HP : KEY_DIM[via.dim];
  if (A.chain instanceof KeyChain && A.chain.groups) {
    const gs = A.chain.groups;
    for (let i = 0; i < gs.length; i++) {
      const g = gs[i];
      if (via.dim === 'hp') ok[g.hp] = 1;
      else if (g[via.dim] >= 0) ok[g[via.dim]] = 1;
      else { const ks = g.keys; for (let j = 0; j < ks.length; j++) ok[dimArr[ks[j]]] = 1; }
    }
  } else {
    for (const ak of A.chain ? A.chain.keys() : A.knKeys) ok[dimArr[ak]] = 1;
  }
  return ok;
}

function sourceProjection(byId, initChain) {
  /** Keep only the attacking-stat values a hit's display left reachable. */
  function narrowVia(via, ok) {
    let changed = false;
    if (via.dim) {
      const A = via.rec;
      const dim = via.dim === 'hp' ? KEY_HP : KEY_DIM[via.dim];
      if (!A.chain) initChain(A);
      if (A.chain instanceof KeyChain && A.chain.groups) {
        const nextGroups = [];
        for (const g of A.chain.groups) {
          if (via.dim === 'hp') {
            if (ok[g.hp]) nextGroups.push(g);
            else changed = true;
          } else if (g[via.dim] >= 0) {
            if (ok[g[via.dim]]) nextGroups.push(g);
            else changed = true;
          } else {
            let n = 0;
            const ks = g.keys;
            for (let j = 0; j < ks.length; j++) if (ok[dim[ks[j]]]) splitBuf[n++] = ks[j];
            if (n === ks.length) nextGroups.push(g);
            else {
              changed = true;
              if (n > 0) nextGroups.push({ ...g, keys: splitBuf.slice(0, n) });
            }
          }
        }
        if (changed) A.chain = new KeyChain(nextGroups);
        return changed;
      }
      for (const k of [...A.chain.keys()]) if (!ok[dim[k]]) { A.chain.delete(k); changed = true; }
      return changed;
    }
    const dom = via.rec.flat[via.stat];
    for (let v = 0; v < SPAN; v++) if (dom[v] && !ok[v]) { dom[v] = 0; changed = true; }
    return changed;
  }

  function sourceMaskOf(change, liveAtApply = false) {
    if (!change.sourceStates) return null;
    const exMasks = (change.extras || []).map((ex) => {
      const X = byId.get(ex.owner);
      if (!X) return null;
      if (FLAT.includes(ex.stat)) return X.flat[ex.stat];
      const ok = new Uint8Array(SPAN);
      for (const xk of X.chain ? X.chain.keys() : X.knKeys) ok[KEY_DIM[ex.stat][xk]] = 1;
      return ok;
    });
    // At the line that shows the hit: the HPs its attacker can be on then.
    let liveHpSet = null;
    if (liveAtApply && change.sourceStates[0]?.[0] !== null) {
      const S = change.dealtBy;
      liveHpSet = new Set();
      if (S.chain instanceof KeyChain && S.chain.groups) {
        for (const group of S.chain.groups) {
          const M = S.hpTable[group.hp];
          for (const h of group.val) liveHpSet.add(M * HP_BITS + h);
        }
      } else if (S.chain) {
        for (const [k, hs] of S.chain) {
          const M = S.hpTable[KEY_HP[k]];
          for (const h of hs) liveHpSet.add(M * HP_BITS + h);
        }
      }
    }
    if (liveHpSet && change.sourceMembers) change.liveSource = liveHpSet;
    const gateSet = liveAtApply ? liveHpSet : (change.sourceGate?.allowSet || null);
    if (!gateSet && !exMasks.some(Boolean)) return null;
    const membersOf = si => (change.sourceMembers ? change.sourceMembers[si] : [change.sourceStates[si]]);
    const ok = new Uint8Array(change.sourceStates.length);
    for (let si = 0; si < change.sourceStates.length; si++) {
      const anyMember = membersOf(si).some((tup) => {
        if (gateSet && tup[0] !== null && !gateSet.has(tup[0] * HP_BITS + tup[1])) return false;
        return exMasks.every((m, idx) => !m || tup[2 + idx] === null || tup[2 + idx] === undefined || m[tup[2 + idx]]);
      });
      if (anyMember) ok[si] = 1;
    }
    return ok;
  }

  return { narrowVia, sourceMaskOf };
}

// A backward pass may have ruled out some starting HPs. Propagate
// those cuts through the same simulator rows, intersecting the exits
// left by that pass. Trace recording already declines individual key
// filters and defender extras, so a recorded hit needs no special walk.
function pruneForward(recs, allowed, sourceMaskOf, groupHistory, replay = false) {
  for (const rec of recs) {
    if (!rec.history.length || !rec.chain) continue;
    const lastProven = rec.history.findLastIndex(e => e.token !== null || e.change.gate || e.change.final || e.change.noDealt);
    if (lastProven < 0) continue;
    const grouped = groupHistory && groupedHistory(rec);
    let cur = grouped ? grouped.old[0] : new Map();
    if (!grouped) {
      for (const [k, hs] of rec.history[0].pre) if (rec.chain.has(k)) cur.set(k, hs);
    }
    for (let i = 0; i < rec.history.length; i++) {
      const entry = rec.history[i];
      const proven = i <= lastProven;
      entry.pre = grouped ? grouped.expand(cur) : cur;
      const { change, token, survived } = entry;
      const afterMap = grouped ? grouped.old[i + 1] : i + 1 < rec.history.length ? rec.history[i + 1].pre : rec.chain;
      if (!proven) {
        const next = new Map();
        for (const [k, oldHs] of afterMap) if (cur.has(k)) next.set(k, oldHs);
        cur = next;
        continue;
      }
      const viaOk = viaAliveOf(change.via);
      const validTags = change.allowedTags ? change.allowedTags() : null;
      const siOk = sourceMaskOf(change);
      const membersOf = change.sourceStates
        ? si => (change.sourceMembers ? change.sourceMembers[si] : [change.sourceStates[si]])
        : null;
      const tExtraIdx = change.sourceStates
        ? (change.extras || []).findIndex(ex => ex.owner === rec.id && FLAT.includes(ex.stat))
        : -1;
      const tExtraStat = tExtraIdx >= 0 ? change.extras[tExtraIdx].stat : null;
      const siExtraVals = tExtraStat
        ? change.sourceStates.map((_, si) => [...new Set(membersOf(si).map(tup => tup[2 + tExtraIdx]))])
        : null;
      const siExtraMask = siExtraVals
        ? siExtraVals.map(evs => { let m = 0; for (let i = 0; i < evs.length; i++) m = maskOr(m, maskBit(evs[i])); return m; })
        : null;
      const heldExtra = tExtraStat ? rec.ties[tExtraStat] : null;
      const tied = tiedStat(rec, change);
      const held = tied ? rec.ties[tied] : null;
      const shared = change.byKey || change.perKey ? null : new Map();
      const done = new Map();
      const allowAt = new Map();
      const interMemo = new Map();
      const next = new Map();
      let viaLo = 0xffffffff >>> 0;
      let viaHi = 1;
      if (viaOk) {
        viaLo = 0; viaHi = 0;
        for (let v = 0; v < 32; v++) if (viaOk[v]) viaLo |= (1 << v);
        if (viaOk[32]) viaHi = 1;
      }
      const fastPrune = !!(change.table && !change.dealtOf && !survived && !tied && !tExtraStat
        && !change.dealtOk && !change.dealtByHp && !validTags && !siOk && !change.perKey);
      for (const [k, hs] of cur) {
        const oldHs = afterMap.get(k);
        if (!oldHs) continue;
        const hp = KEY_HP[k];
        const M = rec.hpTable[hp];
        let allow = null;
        if (token !== null) {
          if (!allowAt.has(M)) allowAt.set(M, allowed(rec, M, token, survived));
          allow = allowAt.get(M);
          if (!allow) continue;
        }
        if (!dimAllowed(change, k)) continue;
        const gk = keyGroup(change, k);
        const heldExtraMask = heldExtra ? tieMask(heldExtra, k) : 0;
        const gKey = heldExtra
          ? (held ? `${tieMask(held, k)}|${heldExtraMask}|${gk}` : heldExtraMask * (SPAN * SPAN) + gk)
          : (held ? tieMask(held, k) * (SPAN * SPAN) + gk : gk);
        let list = null;
        let group = null;
        if (shared) {
          group = shared.get(hs);
          if (!group) { group = new Map(); shared.set(hs, group); }
          list = group.get(gKey);
        }
        if (list === undefined || (list === null && !shared)) {
          const out = [];
          if (++gStamp >= 0xffffffff) { grpHpStamp.fill(0); gStamp = 1; }
          for (const h of hs) {
            const g = gk * HP_BITS + h;
            let res = change.perKey ? null : done.get(g);
            if (!res) {
              res = { hs: [], pv: null, pvx: null };
              if (change.same) {
                const fits = (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h, k));
                if (fits && (!allow || (h >= allow[0] && h <= allow[1]))) res.hs.push(h);
              } else if (change.band) {
                let lo = change.band === 'up' ? h : 0;
                let hi = change.band === 'down' ? h : M;
                if (allow) { lo = Math.max(lo, allow[0]); hi = Math.min(hi, allow[1]); }
                for (let x = lo; x <= hi; x++) res.hs.push(x);
              } else if (fastPrune) {
                if (!replay && !change._sharedRows) change._sharedRows = new Map();
                let row = change._sharedRows?.get(g);
                if (!row) {
                  row = decodeRowCached(change.table.get(g));
                  change._sharedRows?.set(g, row);
                }
                const words = row.groups;
                const aLo = allow ? allow[0] : 0;
                const aHi = allow ? allow[1] : HP_BITS;
                const rhs = [];
                for (let j = 0; j < words.length; j += 2) {
                  const h2 = words[j] >>> 1;
                  if (h2 < aLo || h2 > aHi) continue;
                  if ((words[j + 1] & viaLo) | (words[j] & 1 & viaHi)) rhs.push(h2);
                }
                res.hs = rhs;
              } else {
                const pairs = change.table.get(g);
                if (pairs && pairs.length) {
                  const amounts = change.dealtOf ? change.dealtOf.get(g) : null;
                  const byHpSet = change.dealtByHp ? change.dealtByHp.get(hp) : undefined;
                  const fatal = survived ? change.lethal?.get(g) : null;
                  const aLo = allow ? allow[0] : 0;
                  const aHi = allow ? allow[1] : HP_BITS;
                  const rhs = [];
                  const pv = tied && !tExtraStat ? [] : null;
                  const pvx = tExtraStat ? [] : null;
                  if (++hStamp >= 0xffffffff) { hpStamp.fill(0); hStamp = 1; }
                  for (let j = 0; j < pairs.length; j++) {
                    if (fatal && !fatal[j]) continue;
                    const packed = pairs[j];
                    const h2 = fatal ? 1 : (packed & 4095);
                    if (h2 < aLo || h2 > aHi) continue;
                    const tag = packed >>> 12;
                    const si = tag < SPAN ? 0 : (tag * INV_SPAN) | 0;
                    const v = tag - si * SPAN;
                    if (viaOk && !viaOk[v]) continue;
                    if (amounts && change.victim?.dealtOk && !change.victim.dealtOk.has(v * HP_BITS + amounts[j])) continue;
                    if (change.dealtOk && !change.dealtOk.has(v * HP_BITS + (h - h2))) continue;
                    if (change.dealtByHp && !byHpSet?.has(h - h2)) continue;
                    if (validTags && !validTags.has(tag)) continue;
                    if (siOk && !siOk[si]) continue;
                    if (hpStamp[h2] !== hStamp) { hpStamp[h2] = hStamp; rhs.push(h2); }
                    if (pvx) pvx.push(h2, v, si);
                    else if (pv) pv.push(h2, v);
                  }
                  res.hs = rhs;
                  res.pv = pv;
                  res.pvx = pvx;
                }
              }
              if (!change.perKey) done.set(g, res);
            }
            if (tExtraStat && res.pvx) {
              for (let j = 0; j < res.pvx.length; j += 3) {
                if (held && !tieHas(held, k, res.pvx[j + 1])) continue;
                if (heldExtra && !maskAnd(heldExtraMask, siExtraMask[res.pvx[j + 2]])) continue;
                const h2 = res.pvx[j];
                if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
              }
            } else if (tied && res.pv) {
              for (let j = 0; j < res.pv.length; j += 2) {
                if (held && !tieHas(held, k, res.pv[j + 1])) continue;
                const h2 = res.pv[j];
                if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
              }
            } else {
              const rhs = res.hs;
              for (let j = 0; j < rhs.length; j++) {
                const h2 = rhs[j];
                if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
              }
            }
          }
          list = out.length ? out : null;
          if (group) group.set(gKey, list);
        }
        if (!list) continue;
        let byOld = interMemo.get(list);
        if (!byOld) { byOld = new Map(); interMemo.set(list, byOld); }
        let keptHs = byOld.get(oldHs);
        if (keptHs === undefined) {
          if (++hStamp >= 0xffffffff) { hpStamp.fill(0); hStamp = 1; }
          for (let j = 0; j < oldHs.length; j++) hpStamp[oldHs[j]] = hStamp;
          let allIn = true;
          for (let j = 0; j < list.length; j++) {
            if (hpStamp[list[j]] !== hStamp) { allIn = false; break; }
          }
          if (!allIn) {
            const filtered = [];
            for (let j = 0; j < list.length; j++) if (hpStamp[list[j]] === hStamp) filtered.push(list[j]);
            keptHs = filtered.length ? (filtered.length === oldHs.length ? oldHs : filtered) : null;
          } else {
            keptHs = list.length === oldHs.length ? oldHs : list;
          }
          byOld.set(oldHs, keptHs);
        }
        if (keptHs) next.set(k, keptHs);
      }
      cur = next;
    }
    rec.chain = grouped ? grouped.expand(cur) : cur;
  }
}

function backSpansOf(rec) {
  const out = [];
  for (let s = 0; s < rec.history.length; s++) {
    const c0 = rec.history[s].change;
    if (!c0.move || c0.turn === undefined) continue;
    if (s > 0 && rec.history[s - 1].change.move === c0.move && rec.history[s - 1].change.turn === c0.turn) continue;
    let e = s;
    for (let j = s + 1; j < rec.history.length; j++) {
      const cj = rec.history[j].change;
      if (cj.turn !== c0.turn) break;
      if (cj.move === c0.move) e = j;
      else if (cj.dealtBy) break;
    }
    const slots = new Set();
    let side = null;
    for (let j = s; j <= e; j++) {
      const cj = rec.history[j].change;
      if (cj.move === c0.move && cj.backMasks && cj.backSlot) {
        if (side === null) side = cj.backSlot[0];
        if (cj.backSlot[0] === side) slots.add(`${cj.backSlot[0]}:${cj.backSlot[1]}`);
      }
    }
    if (slots.size >= 2) out.push([s, e, c0.move, side]);
    s = e;
  }
  return out;
}

// Only live histories can require a common selection of party members
// across a series of hits. The result also limits the next backward walk.
function narrowPartyPaths(rec, alive, backSpans, stepAfter, lastProven, { allowed, sourceMaskOf, exact, VERIFY_ROWS }) {
  let moved = false;
  for (const [sIdx, eIdx, move, side] of backSpans) {
    const span = rec.history.slice(sIdx, eIdx + 1);
    const moveSteps = span.filter(x => x.change.move === move);
    const v0 = moveSteps[0]?.change.via;
    const sharedVia = v0 && !v0.dim && v0.rec !== rec
      && moveSteps.every(x => x.change.via && !x.change.via.dim && x.change.via.rec === v0.rec && x.change.via.stat === v0.stat)
      ? v0 : null;
    const aVals = sharedVia ? aliveOf(sharedVia.rec.flat[sharedVia.stat]) : [];
    const all = sharedVia ? maskOf(sharedVia.rec.flat[sharedVia.stat]) : 1;
    const okVia = sharedVia && span.some((_, q) => sIdx + q <= lastProven) ? new Uint8Array(SPAN) : null;
    const seenSlots = new Set();
    const distinctBack = span.map(({ change }) => {
      if (change.move !== move || !change.backMasks || change.backSlot?.[0] !== side) return false;
      const key = `${change.backSlot[0]}:${change.backSlot[1]}`;
      if (seenSlots.has(key)) return false;
      seenSlots.add(key);
      return true;
    });
    const stepInfos = span.map((st, q) => {
      const c = st.change;
      const stepProven = sIdx + q <= lastProven;
      const stepTied = tiedStat(rec, c);
      const stepHeld = stepTied ? rec.ties[stepTied] : null;
      const stepVia = stepProven ? viaAliveOf(c.via) : null;
      const stepSi = stepProven ? sourceMaskOf(c) : null;
      const stepTags = stepProven && c.allowedTags ? c.allowedTags() : null;
      const stepVictimOk = stepProven && c.dealtOf ? c.victim?.dealtOk : null;
      const stepMembers = c.sourceStates
        ? si => (c.sourceMembers ? c.sourceMembers[si] : [c.sourceStates[si]])
        : null;
      const exIdx = c.sourceStates
        ? (c.extras || []).findIndex(ex => ex.owner === rec.id && FLAT.includes(ex.stat))
        : -1;
      const exStat = exIdx >= 0 ? c.extras[exIdx].stat : null;
      const exVals = exStat
        ? c.sourceStates.map((_, si) => [...new Set(stepMembers(si).map(tup => tup[2 + exIdx]))])
        : null;
      const exHeld = exStat ? rec.ties[exStat] : null;
      return { stepHeld, stepVia, stepSi, stepTags, stepVictimOk, exVals, exHeld };
    });
    const nextEnter = new Map();
    // When the span reads only one key dimension besides HP, the
    // other defence can share the entire search. The start and every
    // intermediate HP set must agree too. Per-key reads stay separate.
    const dims = new Set(span.map(st => st.change.dim).filter(Boolean));
    const sharedDim = dims.values().next().value;
    const spans = dims.size <= 1 && span.every(({ change: c }, i) =>
      !c.byKey && !c.perKey && !c.allow && !c.allowDims && !c.allowGrid
      && !stepInfos[i].stepHeld && !stepInfos[i].exHeld) ? [] : null;
    for (const k of [...alive.keys()]) {
      const enterSet = sIdx === 0 ? alive.get(k) : stepAfter[sIdx - 1]?.get(k);
      if (!enterSet?.size) { alive.delete(k); moved = true; continue; }
      const hp = KEY_HP[k];
      const M = rec.hpTable[hp];
      const allows = span.map(st => (st.token !== null ? allowed(rec, M, st.token, st.survived) : null));
      if (span.some((st, q) => st.token !== null && !allows[q])) { alive.delete(k); moved = true; continue; }
      const postSets = span.map((_, q) => stepAfter[sIdx + q]?.get(k));
      if (postSets.some(ps => !ps?.size)) { alive.delete(k); moved = true; continue; }
      const group = hp * SPAN + (sharedDim ? KEY_DIM[sharedDim][k] : 0);
      const prior = spans?.[group];
      const reuse = prior && prior.enterSet === enterSet && postSets.every((set, i) => set === prior.postSets[i]);
      let result = reuse ? prior.result : null;
      if (!reuse || VERIFY_ROWS) {
        const here = partyPathSupport({
          span, move, distinctBack, stepInfos, sharedVia, all, k, hp, M, allows, postSets, enterSet,
        }, VERIFY_ROWS);
        if (reuse && (result.support !== here.support || result.kept.size !== here.kept.size || [...here.kept].some(h => !result.kept.has(h)))) {
          throw new Error(`party HP path differs for ${rec.id}, history entry ${sIdx}, key ${k}`);
        }
        result = here;
      }
      // okVia is a union. The first search already marked this group's
      // supported attack values.
      if (reuse) count('shared party HP paths');
      else {
        if (spans) spans[group] = { enterSet, postSets, result };
        if (okVia) for (const a of aVals) if (maskHas(result.support, a)) okVia[a] = 1;
      }
      const keptStarts = result.kept;
      if (!keptStarts.size) {
        alive.delete(k);
        moved = true;
      } else {
        nextEnter.set(k, keptStarts);
        if (keptStarts.size < enterSet.size) {
          if (sIdx === 0) {
            const st = alive.get(k);
            alive.set(k, new Map([...st].filter(([h]) => keptStarts.has(h))));
          }
          moved = true;
        }
      }
    }
    const prevEnter = rec.history[sIdx].backEnterOk;
    if (!prevEnter || [...nextEnter].some(([k, s]) => (prevEnter.get(k)?.size ?? Infinity) > s.size)) {
      rec.history[sIdx].backEnterOk = nextEnter;
    }
    if (okVia) {
      const dom = sharedVia.rec.flat[sharedVia.stat];
      for (let v = 0; v < SPAN; v++) if (dom[v] && !okVia[v]) { dom[v] = 0; moved = true; }
    }
    if (exact) {
      const groupId = `${rec.id}|${sIdx}`;
      for (let q = 0; q < span.length; q++) {
        rec.history[sIdx + q].backGroup = { id: groupId, distinct: distinctBack[q] };
      }
      if (rec.alive && sIdx > 0 && rec.alive[sIdx - 1]) {
        for (const [k, hs] of [...rec.alive[sIdx - 1]]) {
          const ok = nextEnter.get(k);
          const filtered = ok ? hs.filter(h => ok.has(h)) : [];
          if (filtered.length) rec.alive[sIdx - 1].set(k, filtered);
          else rec.alive[sIdx - 1].delete(k);
        }
      }
    }
  }
  return moved;
}

/**
 * Follow each HP history back from its last display. An attacking stat
 * survives only if some path through the hit reaches every later display.
 * Carry the most frequently read stat of the holder as a mask at each HP
 * so repeated reads along one path agree on its value.
 *
 * A trace already rules out party spans and per-key reads. Keep its local
 * row cache and its fast path for independent HP states.
 */
function backward(recs, options) {
  const { exact, byId, allowed, narrowVia, sourceMaskOf, VERIFY_TRACE, replay = false } = options;
  let moved = false;
  let diedMidway = false;
  const shrinkSet = (target, keep) => {
    let shrank = false;
    for (const x of [...target]) if (!keep.has(x)) { target.delete(x); shrank = true; }
    return shrank;
  };
  for (const rec of recs) {
    if (!rec.history.length) continue;
    let topAlive = -1;
    const lastProven = rec.history.findLastIndex(e => e.token !== null || e.change.gate || e.change.final || e.change.noDealt);
    const backSpans = replay ? [] : backSpansOf(rec);
    const stepAfter = backSpans.length > 0 ? [] : null;
    const reads = new Map();
    for (const { change } of rec.history) {
      const s = tiedStat(rec, change)
        || (change.sourceStates ? (change.extras || []).find(ex => ex.owner === rec.id && FLAT.includes(ex.stat))?.stat : null);
      if (s) reads.set(s, (reads.get(s) || 0) + 1);
    }
    const track = [...reads].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const full = track ? maskOf(rec.flat[track]) : ALL_VALUES;
    let { alive, aliveGroups } = startBackward(rec, track, full, exact || stepAfter);
    rec.alive = exact ? [] : null;
    for (let i = rec.history.length - 1; i >= 0; i--) {
      if (exact) {
        const stateKeys = new Map();
        const map = new Map();
        for (const [k, states] of alive) {
          let ks = stateKeys.get(states);
          if (!ks) { ks = [...states.keys()]; stateKeys.set(states, ks); }
          map.set(k, ks);
        }
        rec.alive[i] = map;
      }
      // The backward walk creates a new map each step. The party search
      // reads just its HP keys, so retain it only at the boundaries that
      // search actually visits. Never edit a shared states map in place.
      if (stepAfter && backSpans.some(([s, e]) => i >= s - 1 && i <= e)) stepAfter[i] = alive;
      const histEntry = rec.history[i];
      const { change, token, survived, pre } = histEntry;
      const enterOk = histEntry.backEnterOk || null;
      const proven = i <= lastProven;
      const seen = change.via && token !== null ? new Uint8Array(SPAN) : null;
      const viaAllow = proven ? viaAliveOf(change.via) : null;
      const siOk = proven ? sourceMaskOf(change) : null;
      const siSeen = proven && token !== null && change.sourceGate?.allowSet ? new Uint8Array(change.sourceStates.length) : null;
      const sameSeen = proven && change.same && change.allowSet ? new Set() : null;
      const membersOf = change.sourceStates
        ? si => (change.sourceMembers ? change.sourceMembers[si] : [change.sourceStates[si]])
        : null;
      const tExtraIdx = change.sourceStates
        ? (change.extras || []).findIndex(ex => ex.owner === rec.id && FLAT.includes(ex.stat))
        : -1;
      const tExtraStat = tExtraIdx >= 0 ? change.extras[tExtraIdx].stat : null;
      const siExtraVals = tExtraStat
        ? change.sourceStates.map((_, si) => [...new Set(membersOf(si).map(tup => tup[2 + tExtraIdx]))])
        : null;
      const siExtraMask = siExtraVals
        ? siExtraVals.map(evs => { let m = 0; for (let i = 0; i < evs.length; i++) m = maskOr(m, maskBit(evs[i])); return m; })
        : null;
      const extraFollows = tExtraStat !== null && tExtraStat === track;
      const heldExtra = tExtraStat && !extraFollows ? rec.ties[tExtraStat] : null;
      const extraByKey = tExtraStat && !extraFollows && token !== null ? new Map() : null;
      const hasFlatExtra = !!(change.sourceStates && (change.extras || []).some(ex => FLAT.includes(ex.stat)));
      const seenSi = proven && token !== null && hasFlatExtra
        ? (siSeen || new Uint8Array(change.sourceStates.length)) : null;
      const siOut = siSeen || seenSi;
      const tagAllow = proven && change.allowedTags ? change.allowedTags() : null;
      const passed = token !== null && change.narrowFromPassed ? new Set() : null;
      const dealtVictimOk = proven && change.dealtOf ? change.victim?.dealtOk : null;
      const dealtPassed = token !== null && change.dealtOf ? new Set() : null;
      const dealtSeen = proven && token !== null && change.feedsDealt ? new Set() : null;
      const byHpSeen = dealtSeen && change.dealtByHp ? new Map() : null;
      const rawLoop = !!(passed || dealtPassed || tagAllow || dealtVictimOk || dealtSeen || change.dealtByHp || siOk || siOut || tExtraStat);
      const tied = tiedStat(rec, change);
      const follows = tied !== null && tied === track;
      const held = tied && !follows ? rec.ties[tied] : null;
      const byKey = tied && !follows && token !== null ? new Map() : null;
      const prev = new Map();
      const allowAt = new Map();
      // Every key on one max HP and one value of the dimension the change
      // reads looks up one row of its table: each row decoded once - the HP
      // after, and the value it was read at.
      if (!replay && change.table && !change._sharedRows) change._sharedRows = new Map();
      const rows = change._sharedRows || new Map();
      const rowOf = (g) => {
        let row = rows.get(g);
        if (!row) {
          row = decodeRowCached(change.table.get(g));
          rows.set(g, row);
        }
        return row;
      };
      const fatalOf = survived ? change.lethal : null;
      const rawRows = rawLoop ? new Map() : null;
      const rawSig = rawLoop && !tExtraStat && !tagAllow && !dealtVictimOk && !change.dealtOk && !change.dealtByHp
        ? `${passed ? 1 : 0}${dealtPassed ? 1 : 0}${siOut ? 1 : 0}|${maskSig(viaAllow)}|${maskSig(siOk)}` : null;
      const rawRowOf = (g, hp, h) => {
        let row = rawRows.get(g);
        if (!row) {
          const fatal = fatalOf?.get(g);
          const packs = change.table.get(g);
          const amounts = change.dealtOf ? change.dealtOf.get(g) : null;
          const byHpSet = change.dealtByHp ? change.dealtByHp.get(hp) : undefined;
          if (!tExtraStat) {
            row = buildRawRow(
              packs, fatal, amounts, byHpSet, h, viaAllow, siOk, tagAllow, dealtVictimOk,
              change.dealtOk, !!change.dealtByHp, !!passed, !!dealtPassed, !!siOut, rawSig, VERIFY_TRACE,
            );
          } else {
            const pLen = packs ? packs.length : 0;
            const after = rawScratch(0, pLen);
            const at = rawScratch(1, pLen);
            const tags = passed ? rawScratch(2, pLen) : null;
            const amt = dealtPassed ? rawScratch(3, pLen) : null;
            const sis = rawScratch(4, pLen);
            let u = 0;
            for (let j = 0; j < pLen; j++) {
              if (fatal && !fatal[j]) continue;
              const packed = packs[j];
              const h2 = fatal ? 1 : (packed & 4095);
              const tag = packed >>> 12;
              const si = tag < SPAN ? 0 : (tag * INV_SPAN) | 0;
              const v = tag - si * SPAN;
              if (viaAllow && !viaAllow[v]) continue;
              if (siOk && !siOk[si]) continue;
              if (tagAllow && !tagAllow.has(tag)) continue;
              if (dealtVictimOk && !dealtVictimOk.has(v * HP_BITS + amounts[j])) continue;
              if (change.dealtOk && !change.dealtOk.has(v * HP_BITS + h - h2)) continue;
              if (change.dealtByHp && !byHpSet?.has(h - h2)) continue;
              after[u] = h2;
              at[u] = v;
              if (tags) tags[u] = tag;
              if (amt) amt[u] = amounts[j];
              sis[u] = si;
              u++;
            }
            row = {
              after: after.slice(0, u),
              at: at.slice(0, u),
              tags: tags ? tags.slice(0, u) : null,
              amt: amt ? amt.slice(0, u) : null,
              sis: sis.slice(0, u),
              hit: new Uint8Array(u),
            };
          }
          rawRows.set(g, row);
        }
        return row;
      };
      // Keys sharing their list, later states, tie mask, max HP and the
      // dimension value the change reads keep the exact same states and
      // tied values: worked out once for each tuple and shared. What a walk
      // marks seen - an entry, a value, a source state - it marks on an
      // entry's first hit, so a key that shares another's answer would have
      // marked nothing more.
      const shareable = !change.byKey && !(change.same && change.perKey) && !enterOk
        && (replay || !VERIFY_TRACE || !sameSeen);
      const shared = shareable ? new Map() : null;
      const canGroupStep = aliveGroups !== null && pre instanceof KeyChain && pre.groups
        && shareable && !held && !tExtraStat && !change.allowDims && !change.allowGrid
        && aliveGroups.every(a => a.src && a.src.parentChainId === pre.id && (!change.dim || a[change.dim] >= 0));
      let prevGroups = null;
      if (canGroupStep) {
        prevGroups = precedingGroups(rec, aliveGroups, { change, token, survived, track, full, follows, byKey,
          shared, allowed, allowAt, viaAllow, fatalOf, rawLoop, rawRowOf, rowOf,
          seen, sameSeen, dealtSeen, byHpSeen, passed, dealtPassed, siOut });
      } else {
        if (aliveGroups !== null) {
          alive = expandBackward(aliveGroups, track, full);
          aliveGroups = null;
        }
        const useGroups = !change.dealtOk && !held && !follows && !byKey;
        let aLo = 0xffffffff >>> 0;
        let aHi = 1;
        if (useGroups && viaAllow) {
          aLo = 0;
          aHi = 0;
          for (let v = 0; v < 32; v++) if (viaAllow[v]) aLo |= (1 << v);
          if (viaAllow[32]) aHi = 1;
        }
        let seenLo = 0;
        let seenHi = 0;
        for (const [k, hs] of pre) {
          const later = alive.get(k);
          if (!later || !dimAllowed(change, k)) continue;
          const hp = KEY_HP[k];
          const M = rec.hpTable[hp];
          let allow = null;
          if (token !== null) {
            if (!allowAt.has(M)) allowAt.set(M, allowed(rec, M, token, survived));
            allow = allowAt.get(M);
            if (!allow) continue;
          }
          const gk = keyGroup(change, k);
          const heldExtraMask = heldExtra ? tieMask(heldExtra, k) : 0;
          const gKey = heldExtra
            ? (held ? `${tieMask(held, k)}|${heldExtraMask}|${gk}` : heldExtraMask * (SPAN * SPAN) + gk)
            : (held ? tieMask(held, k) * (SPAN * SPAN) + gk : gk);
          let group = null;
          if (shared) {
            let byLater = shared.get(hs);
            if (!byLater) { byLater = new Map(); shared.set(hs, byLater); }
            group = byLater.get(later);
            if (!group) { group = new Map(); byLater.set(later, group); }
            const had = group.get(gKey);
            if (had !== undefined) {
              if (had) {
                prev.set(k, had.keep);
                if (byKey) byKey.set(k, had.vs);
                if (extraByKey) extraByKey.set(k, had.extraVs);
              }
              continue;
            }
          }
          const keep = new Map();
          const vs = byKey ? new Set() : null;
          const extraVs = extraByKey ? new Set() : null;
          // A band reaches every later state between two bounds, one of them
          // the HP it starts from: the states sorted, with running ORs from
          // the fixed bound, answer each start in a binary search.
          const span = change.band ? bandSpan(later, change.band, M, allow) : null;
          // The later states by HP, for the table's lookups.
          // One array for every key, cleared after it of what it set.
          let byHp = null;
          if (!change.same && !span) {
            byHp = byHpScratch;
            for (const [x, mx] of later) if (x <= M + 1) byHp[x] = mx;
          }
          for (const h of hs) {
            if (enterOk && !enterOk.get(k)?.has(h)) continue;
            let m = 0;
            if (change.same) {
              if (later.has(h) && (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h, k))) {
                m = later.get(h);
                if (m && sameSeen) sameSeen.add(M * HP_BITS + h);
              }
            } else if (span) {
              m = span(h);
            } else if (rawLoop) {
              const row = rawRowOf(gk * HP_BITS + h, hp, h);
              let byHpSet = byHpSeen ? byHpSeen.get(hp) : null;
              if (row.pAfter) {
                const { pAfter, pAt, pStart, pTags, pAmt, pSis, pDone } = row;
                for (let p = 0; p < pAfter.length; p++) {
                  const h2 = pAfter[p];
                  const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                  if (!mx) continue;
                  const v = pAt[p];
                  if (held && !tieHas(held, k, v)) continue;
                  if (follows && !maskHas(mx, v)) continue;
                  m = maskOr(m, follows ? maskBit(v) : mx);
                  if (vs) vs.add(v);
                  if (pDone[p]) continue;
                  pDone[p] = 1;
                  if (seen) seen[v] = 1;
                  if (dealtSeen) dealtSeen.add(v * HP_BITS + h - h2);
                  if (byHpSeen) {
                    if (!byHpSet) { byHpSet = new Set(); byHpSeen.set(hp, byHpSet); }
                    byHpSet.add(h - h2);
                  }
                  if (pStart) {
                    const q0 = pStart[p];
                    const q1 = pStart[p + 1];
                    if (pTags) for (let q = q0; q < q1; q++) passed.add(pTags[q]);
                    if (pAmt) for (let q = q0; q < q1; q++) dealtPassed.add(v * HP_BITS + pAmt[q]);
                    if (siOut) for (let q = q0; q < q1; q++) siOut[pSis[q]] = 1;
                  }
                }
                if (m) keep.set(h, m);
                continue;
              }
              const { after, at, tags, amt, sis, hit } = row;
              for (let j = 0; j < after.length; j++) {
                const h2 = after[j];
                const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                if (!mx) continue;
                const v = at[j];
                if (held && !tieHas(held, k, v)) continue;
                if (follows && !maskHas(mx, v)) continue;
                let extraMask = 0;
                if (tExtraStat) {
                  const sMask = siExtraMask[sis[j]];
                  if (extraFollows) {
                    extraMask = maskAnd(mx, sMask);
                    if (!extraMask) continue;
                  } else {
                    if (heldExtra && !maskAnd(heldExtraMask, sMask)) continue;
                    if (extraVs) {
                      const evs = siExtraVals[sis[j]];
                      for (let ei = 0; ei < evs.length; ei++) {
                        const ev = evs[ei];
                        if (!heldExtra || maskHas(heldExtraMask, ev)) extraVs.add(ev);
                      }
                    }
                  }
                }
                m = maskOr(m, follows ? maskBit(v) : extraFollows ? extraMask : mx);
                if (vs) vs.add(v);
                if (!hit[j]) {
                  hit[j] = 1;
                  if (seen) seen[v] = 1;
                  if (tags) passed.add(tags[j]);
                  if (amt) dealtPassed.add(v * HP_BITS + amt[j]);
                  if (dealtSeen) dealtSeen.add(v * HP_BITS + h - h2);
                  if (siOut) siOut[sis[j]] = 1;
                  if (byHpSeen) {
                    if (!byHpSet) { byHpSet = new Set(); byHpSeen.set(hp, byHpSet); }
                    byHpSet.add(h - h2);
                  }
                }
              }
            } else {
              const g = gk * HP_BITS + h;
              const fatal = fatalOf?.get(g);
              const row = rowOf(g);
              if (!fatal && useGroups) {
                const words = row.groups;
                if (seen) {
                  for (let j = 0; j < words.length; j += 2) {
                    const h2 = words[j] >>> 1;
                    const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                    if (!mx) continue;
                    const lo = words[j + 1] & aLo;
                    const hi = words[j] & 1 & aHi;
                    if (lo | hi) { m = maskOr(m, mx); seenLo |= lo; seenHi |= hi; }
                  }
                } else {
                  for (let j = 0; j < words.length; j += 2) {
                    const h2 = words[j] >>> 1;
                    const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                    if (!mx) continue;
                    if ((words[j + 1] & aLo) | (words[j] & 1 & aHi)) {
                      m = maskOr(m, mx);
                      if (m === full) break;
                    }
                  }
                }
              } else {
                const { after, at } = row.pairs(fatal);
                for (let j = 0; j < after.length; j++) {
                  if (fatal && !fatal[j]) continue;
                  const h2 = fatal ? 1 : after[j];
                  const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                  if (!mx) continue;
                  const v = at[j];
                  if (viaAllow && !viaAllow[v]) continue;
                  if (held && !tieHas(held, k, v)) continue;
                  if (change.dealtOk && !change.dealtOk.has(v * HP_BITS + h - h2)) continue;
                  if (follows && !maskHas(mx, v)) continue;
                  m = maskOr(m, follows ? maskBit(v) : mx);
                  if (vs) vs.add(v);
                  if (seen) seen[v] = 1;
                  else if (!vs && m === full) break;
                }
              }
            }
            if (m) keep.set(h, m);
          }
          if (byHp) for (const x of later.keys()) if (x <= M + 1) byHp[x] = 0;
          if (group) group.set(gKey, keep.size ? { keep, vs, extraVs } : null);
          if (keep.size) {
            prev.set(k, keep);
            if (byKey) byKey.set(k, vs);
            if (extraByKey) extraByKey.set(k, extraVs);
          }
        }
        if (seen) {
          if (seenLo) for (let v = 0; v < 32; v++) if (seenLo & (1 << v)) seen[v] = 1;
          if (seenHi) seen[32] = 1;
        }
      }
      if (byKey && tie(rec, tied, byKey)) moved = true;
      if (extraByKey && tie(rec, tExtraStat, extraByKey)) moved = true;
      if (sameSeen && shrinkSet(change.allowSet, sameSeen)) moved = true;
      if (siSeen) {
        const keepPairs = new Set();
        for (let si = 0; si < siSeen.length; si++) {
          if (!siSeen[si]) continue;
          for (const [sM, sH] of membersOf(si)) {
            if (sM !== null) keepPairs.add(sM * HP_BITS + sH);
          }
        }
        if (shrinkSet(change.sourceGate.allowSet, keepPairs)) moved = true;
      }
      if (seenSi) {
        for (const [mIdx, ex] of (change.extras || []).entries()) {
          if (!FLAT.includes(ex.stat)) continue;
          const X = byId.get(ex.owner);
          const ok = new Uint8Array(SPAN);
          for (let si = 0; si < seenSi.length; si++) if (seenSi[si]) for (const tup of membersOf(si)) ok[tup[2 + mIdx]] = 1;
          const dom = X.flat[ex.stat];
          for (let v = 0; v < SPAN; v++) if (dom[v] && !ok[v]) { dom[v] = 0; moved = true; }
        }
      }
      if (seen && narrowVia(change.via, seen)) moved = true;
      if (passed && change.narrowFromPassed(passed)) moved = true;
      if (dealtPassed && shrinkDealtOk(change.victim, dealtPassed)) moved = true;
      if (dealtSeen && shrinkDealtOk(change, dealtSeen)) moved = true;
      if (byHpSeen && shrinkDealtByHp(change, byHpSeen)) moved = true;
      if (canGroupStep) {
        if (topAlive < 0) topAlive = pathSize(prevGroups);
        aliveGroups = prevGroups;
      } else {
        if (topAlive < 0) topAlive = prev.size;
        alive = prev;
      }
    }
    if (topAlive >= 0 && (aliveGroups ? pathSize(aliveGroups) : alive.size) < topAlive) diedMidway = true;
    if (track && tie(rec, track, pathValues(alive, aliveGroups))) moved = true;
    if (aliveGroups) {
      rec.pathGroups = aliveGroups;
      rec.pathKeys = null;
      continue;
    }
    if (stepAfter && narrowPartyPaths(rec, alive, backSpans, stepAfter, lastProven, options)) moved = true;
    rec.pathKeys = alive;
    rec.pathGroups = null;
  }
  return { moved, diedMidway };
}

/**
 * One exact HP path per Pokemon through everything the verified log showed,
 * when every spread is pinned. Chosen in the order the changes happened, so a
 * hit that depended on its attacker's HP takes the attacker's chosen HP, and a
 * hit whose recoil was printed deals an amount the recoil allows. Where more
 * than one value fits, the scaffold's own is kept; when a later coupled step
 * leaves nothing under that choice, the step whose choice fed it tries its
 * remaining options.
 *
 * Returns the exact HP tokens by raw-log index, and for every hit on the path
 * the damage roll that produces it, keyed by the draw ordinal that roll took.
 */
function exactPaths(raw, recs, byId, unprovedAt) {
  const entries = [];
  for (const rec of recs) for (const [i, e] of rec.history.entries()) entries.push({ rec, i, e });
  entries.sort((x, y) => x.e.seq - y.e.seq);
  const cur = new Map();
  const chosen = new Map(recs.map(rec => [rec, []]));
  const rolls = new Map();
  const pairedTo = new Map();
  const passed = new Set();
  const dealtBy = new Map();
  const usedBack = new Map();
  let coupled = Infinity;
  let cutAt = unprovedAt;
  let stopAt = Infinity;
  const unproved = new Set();
  const startOf = (rec) => {
    const pre = rec.history[0]?.pre;
    if (!pre) return null;
    for (const [k, hs] of pre) {
      if (!rec.chain || rec.chain.has(k)) return [k, hs[0]];
    }
    return null;
  };
  const secretAt = new Map();
  const omniAt = new Map();
  for (const rec of recs) {
    for (const { at, hist } of rec.shown) {
      const split = !rec.exact && at >= 2 && /^\|split\|/.test(raw[at - 2] || '');
      const exactAt = split && raw[at] !== raw[at - 1] ? at - 1 : at;
      secretAt.set(`${rec.id}|${hist}`, exactAt);
      omniAt.set(`${rec.id}|${hist}`, split ? at - 1 : at);
    }
  }
  const scaffoldHp = (rec, hist) => {
    const at = secretAt.get(`${rec.id}|${hist}`);
    const m = at === undefined ? null : /^(\d+)\//.exec(String(hpLine(raw[at])?.token || ''));
    return m ? Number(m[1]) : null;
  };
  const entryOfChange = new Map();
  const lastEntryOfRec = new Map();
  const prevOfEntry = new Int32Array(entries.length).fill(-1);
  const lastBefore = entries.map(() => new Map());
  const priorBackSteps = entries.map(() => []);
  const backStepsById = new Map();
  const subCur = new Map();
  const prevSubOfEntry = new Int32Array(entries.length).fill(-1);
  const hasLaterSub = new Uint8Array(entries.length);
  const firstSubOfTrack = new Map();
  const lastSubOfTrack = new Map();
  const subRolls = new Map();
  const shareSource = new Map();
  for (let idx = 0; idx < entries.length; idx++) {
    const { rec, e } = entries[idx];
    entryOfChange.set(e.change, idx);
    if (lastEntryOfRec.has(rec)) prevOfEntry[idx] = lastEntryOfRec.get(rec);
    for (const [r, prevIdx] of lastEntryOfRec) lastBefore[idx].set(r, prevIdx);
    lastEntryOfRec.set(rec, idx);
    if (e.backGroup?.distinct) {
      const list = backStepsById.get(e.backGroup.id) || [];
      priorBackSteps[idx] = list.slice();
      list.push(idx);
      backStepsById.set(e.backGroup.id, list);
    }
    const st = e.change.subTrack;
    if (st) {
      if (e.change.rollAt != null) subRolls.set(e.change.rollAt, idx);
      if (!firstSubOfTrack.has(st)) firstSubOfTrack.set(st, idx);
      const prevSub = lastSubOfTrack.get(st);
      if (prevSub !== undefined) {
        prevSubOfEntry[idx] = prevSub;
        hasLaterSub[prevSub] = 1;
      }
      lastSubOfTrack.set(st, idx);
    }
    if (e.change.shareOf) {
      const source = subRolls.get(e.change.shareOf.rollAt);
      if (source !== undefined) {
        shareSource.set(idx, source);
        hasLaterSub[source] = 1;
      }
    }
  }
  const depsOf = (idx) => {
    const { e } = entries[idx];
    const out = new Set();
    if (prevOfEntry[idx] >= 0) out.add(prevOfEntry[idx]);
    if (prevSubOfEntry[idx] >= 0) out.add(prevSubOfEntry[idx]);
    if (shareSource.has(idx)) out.add(shareSource.get(idx));
    if (e.change.maker) {
      const mIdx = lastBefore[idx].get(e.change.maker.rec);
      if (mIdx !== undefined) out.add(mIdx);
    }
    for (const bIdx of priorBackSteps[idx]) out.add(bIdx);
    if (e.change.dealtOf && e.change.victim) {
      const vIdx = entryOfChange.get(e.change.victim);
      if (vIdx !== undefined && vIdx < idx) out.add(vIdx);
    }
    if (e.change.totals) {
      for (const c of e.change.hits) {
        const hIdx = entryOfChange.get(c);
        if (hIdx !== undefined && hIdx < idx) out.add(hIdx);
      }
    }
    if (e.change.sourceStates) {
      const sIdx = lastBefore[idx].get(e.change.dealtBy);
      if (sIdx !== undefined) out.add(sIdx);
      for (const ex of e.change.extras || []) {
        if (!FLAT.includes(ex.stat)) {
          const xIdx = lastBefore[idx].get(byId.get(ex.owner));
          if (xIdx !== undefined) out.add(xIdx);
        }
      }
    }
    if (e.change.pair) {
      const oIdx = entryOfChange.get(e.change.pair.other);
      if (oIdx !== undefined && oIdx < idx) out.add(oIdx);
      const pIdx = lastBefore[idx].get(e.change.pair.partner);
      if (pIdx !== undefined) out.add(pIdx);
    }
    return out;
  };
  const liveRecs = new Array(entries.length);
  const liveDealt = new Array(entries.length);
  const livePairs = new Array(entries.length);
  const liveBacks = new Array(entries.length);
  const liveSubs = new Array(entries.length);
  {
    const seenRecs = new Set();
    const neededDealt = new Set();
    const neededPairs = [];
    const seenBacks = new Set();
    const seenSubs = new Set();
    for (let idx = entries.length - 1; idx >= 0; idx--) {
      const { rec, e } = entries[idx];
      const c = e.change;
      seenRecs.add(rec);
      if (c.sourceStates) {
        if (c.dealtBy) seenRecs.add(c.dealtBy);
        for (const ex of c.extras || []) {
          if (!FLAT.includes(ex.stat) && byId.get(ex.owner)) seenRecs.add(byId.get(ex.owner));
        }
      }
      if (c.pair?.partner) seenRecs.add(c.pair.partner);
      if (shareSource.has(idx)) neededDealt.add(shareSource.get(idx));
      if (c.victim && c.dealtOf) {
        const u = entryOfChange.get(c.victim);
        if (u !== undefined) neededDealt.add(u);
      }
      if (c.totals && c.hits) {
        for (const h of c.hits) {
          const u = entryOfChange.get(h);
          if (u !== undefined) neededDealt.add(u);
        }
      }
      if (c.pair) {
        const u = entryOfChange.get(c.pair.other);
        if (u !== undefined && u < idx) neededPairs.push(idx);
      }
      if (e.backGroup?.distinct) seenBacks.add(e.backGroup.id);
      if (c.subTrack) seenSubs.add(c.subTrack);
      neededDealt.delete(idx);
      liveRecs[idx] = [...seenRecs];
      liveDealt[idx] = [...neededDealt];
      livePairs[idx] = neededPairs.filter(j => (entryOfChange.get(entries[j].e.change.pair.other) ?? Infinity) < idx);
      liveBacks[idx] = [...seenBacks].filter(id => (backStepsById.get(id)?.[0] ?? Infinity) < idx);
      liveSubs[idx] = [...seenSubs].filter(st => (firstSubOfTrack.get(st) ?? Infinity) < idx);
    }
  }
  const nogood = new Map();
  let pathSteps = 4096;
  const step = (idx) => {
    if (idx === entries.length) return true;
    const stateKey = `${idx}|${liveRecs[idx].map(r => `${cur.get(r)?.[0] ?? -1}:${cur.get(r)?.[1] ?? -1}`).join(',')}|${liveDealt[idx].map((u) => {
      const d = dealtBy.get(entries[u].e.change);
      return d ? `${d.amount}:${d.v}` : '';
    }).join(',')}|${livePairs[idx].map(j => `${pairedTo.get(entries[j].e.change) ?? ''}:${passed.has(entries[j].e.change.pair.other) ? 1 : 0}`).join(',')}|${liveBacks[idx].map(id => usedBack.get(id) || 0).join(',')}|${liveSubs[idx].map(st => subCur.get(st) ?? -1).join(',')}`;
    if (nogood.has(stateKey)) return nogood.get(stateKey);
    if (--pathSteps < 0) return new Set();
    const { rec, i, e } = entries[idx];
    const alive = rec.alive?.[i];
    if (!alive) return new Set();
    let state = cur.get(rec);
    if (!state) {
      let k0;
      let hs0;
      for (const [ck, chs] of e.pre) {
        if (!rec.chain || rec.chain.has(ck)) { k0 = ck; hs0 = chs; break; }
      }
      if (k0 === undefined) return new Set();
      state = [k0, hs0[0]];
    }
    const [k, h] = state;
    const later = alive.get(k) || [];
    const hp = KEY_HP[k];
    const M = rec.hpTable[hp];
    const subTrack = e.change.subTrack || null;
    const splitSub = !!(subTrack && hasLaterSub[idx] === 1);
    const taken = shareSource.has(idx) ? dealtBy.get(entries[shareSource.get(idx)].e.change) : null;
    let sPrev = 0;
    const realFace = e.change.realFace;
    const candidates = [];
    if (e.change.same) {
      if (later.includes(h) && dimAllowed(e.change, k) && (!e.change.allowSet || e.change.allowSet.has(M * HP_BITS + h)) && (!e.change.allow || e.change.allow(M, h, k))) {
        candidates.push({ h2: h, v: null, roll: undefined, backBit: 0, sNext: undefined });
      }
    } else if (e.change.band) {
      const lo = e.change.band === 'up' ? h : 0;
      const hi = e.change.band === 'down' ? h : M;
      for (const x of later) {
        if (x < lo || x > hi) continue;
        if (taken && !e.change.shareOf.allows(keyGroup(e.change, k) * HP_BITS + h, x, taken.amount)) continue;
        candidates.push({ h2: x, v: null, roll: undefined, backBit: 0, sNext: undefined });
      }
    } else {
      const attacker = e.change.sourceStates ? cur.get(e.change.dealtBy) : null;
      const dimExtras = e.change.sourceStates
        ? (e.change.extras || []).map((ex, m) => (!FLAT.includes(ex.stat) ? { col: 2 + m, stat: ex.stat, cur: cur.get(byId.get(ex.owner)) } : null)).filter(x => x?.cur)
        : [];
      const stepTied = tiedStat(rec, e.change);
      const stepHeld = stepTied ? rec.ties[stepTied] : null;
      const stepVia = viaAliveOf(e.change.via);
      const g = keyGroup(e.change, k) * HP_BITS + h;
      const packs = e.change.table.get(g) || [];
      const rs = e.change.rolls?.get(g);
      const subDealtArr = subTrack ? e.change.subDealt?.get(g) : null;
      sPrev = !subTrack ? 0
        : prevSubOfEntry[idx] >= 0 ? subCur.get(subTrack)
          : (subTrack.hold.owner ? subTrack.hold.at(hp) : subTrack.hold.start);
      const bms = e.backGroup?.distinct ? e.change.backMasks?.get(g) : null;
      const curBackMask = bms ? (usedBack.get(e.backGroup.id) || 0) : 0;
      const fatal = e.survived ? e.change.lethal?.get(g) : null;
      const amounts = e.change.dealtOf?.get(g);
      const dealt = amounts && e.change.victim ? dealtBy.get(e.change.victim) : null;
      let total = null;
      let totalV = null;
      if (e.change.totals) {
        const got = e.change.hits.map(c => dealtBy.get(c));
        if (got.every(Boolean)) {
          total = got.reduce((t, x) => t + x.amount, e.change.rest);
          if (e.change.perA && got.every(x => x.v === got[0].v)) totalV = got[0]?.v ?? null;
        }
      }
      const byCandKey = new Map();
      const addCand = (h2, v, roll, backBit, sNext) => {
        const candKey = splitSub ? `${h2}|${v}|${backBit}|${sNext}` : `${h2}|${v}|${backBit}`;
        const prev = byCandKey.get(candKey);
        if (!prev) {
          const c = { h2, v, roll, backBit, sNext };
          byCandKey.set(candKey, c);
          candidates.push(c);
        } else if (realFace !== null && realFace !== undefined && roll === realFace) {
          prev.roll = roll;
          prev.sNext = sNext;
        } else if (subTrack && !splitSub && prev.roll !== realFace && !e.change.broke && sNext > prev.sNext) {
          prev.roll = roll;
          prev.sNext = sNext;
        } else if (roll !== undefined && roll < ROLLS
          && (prev.roll === undefined || prev.roll >= ROLLS || roll === e.change.realRoll)) {
          prev.roll = roll;
          prev.sNext = sNext;
        }
      };
      for (let j = 0; j < packs.length; j++) {
        if (fatal && !fatal[j]) continue;
        const packed = packs[j];
        const h2 = fatal ? 1 : packed % HP_BITS;
        if (!later.includes(h2)) continue;
        const tag = Math.floor(packed / HP_BITS);
        const v = tag % SPAN;
        if (stepVia && !stepVia[v]) continue;
        if (stepHeld && !tieHas(stepHeld, k, v)) continue;
        if (dealt && (amounts[j] !== dealt.amount || v !== dealt.v)) continue;
        if (taken && !e.change.shareOf.allows(g, packed, taken.amount)) continue;
        if (total !== null && (e.change.totals[Math.floor(tag / SPAN)] !== total || (totalV !== null && v !== totalV))) continue;
        if (e.change.dealtOk && !e.change.dealtOk.has(v * HP_BITS + h - h2)) continue;
        if (e.change.dealtByHp && !e.change.dealtByHp.get(hp)?.has(h - h2)) continue;
        if (e.change.sourceStates) {
          const si = Math.floor(tag / SPAN);
          const members = e.change.sourceMembers ? e.change.sourceMembers[si] : [e.change.sourceStates[si]];
          const okState = members.some((st) => {
            if (attacker && st[0] !== null && (st[0] !== maxHp(e.change.dealtBy, KEY_HP[attacker[0]]) || st[1] !== attacker[1])) return false;
            return dimExtras.every(dx => st[dx.col] === KEY_DIM[dx.stat][dx.cur[0]]);
          });
          if (!okState) continue;
        }
        let sNext = undefined;
        if (subTrack) {
          const dmg = subDealtArr[j];
          if ((dmg >= sPrev) !== e.change.broke) continue;
          sNext = e.change.broke ? 0 : sPrev - dmg;
        }
        const roll = rs ? rs[j] : undefined;
        if (bms) {
          for (let rem = bms[j] & ~curBackMask; rem; rem &= rem - 1) {
            addCand(h2, v, roll, rem & -rem, sNext);
          }
        } else {
          addCand(h2, v, roll, 0, sNext);
        }
      }
    }
    if (!candidates.length) {
      const outDeps = depsOf(idx);
      if (pathSteps >= 0) nogood.set(stateKey, outDeps);
      return outDeps;
    }
    const pair = e.change.pair;
    let pairWant = undefined;
    let pairTheirs = null;
    if (pair) {
      pairWant = pairedTo.get(e.change);
      if (pairWant === undefined && !passed.has(pair.other)) {
        const ps = cur.get(pair.partner) ?? startOf(pair.partner);
        const r = ps ? pair.at((hp * SPAN) * HP_BITS + h, (KEY_HP[ps[0]] * SPAN) * HP_BITS + ps[1]) : null;
        if (r) [pairWant, pairTheirs] = r;
      }
      if (pairWant !== undefined && candidates.some(c => c.h2 === pairWant)) {
        const kept = candidates.filter(c => c.h2 === pairWant);
        candidates.splice(0, candidates.length, ...kept);
      }
    }
    const own = e.token !== null ? scaffoldHp(rec, i) : null;
    if (candidates.length > 1 && (own !== null || e.change.backUncertain || splitSub)) {
      const rankCand = (c) => {
        const ownRoll = !e.change.backUncertain || (c.roll !== undefined && c.roll < ROLLS);
        const matchesOwn = own !== null && c.h2 === own;
        return (ownRoll ? 2 : 0) + (matchesOwn ? 1 : 0);
      };
      candidates.sort((a, b) => rankCand(b) - rankCand(a)
        || (splitSub ? ((b.roll === realFace) - (a.roll === realFace)) || (b.sNext - a.sNext) : 0));
    }

    const ownDeps = depsOf(idx);
    const accConflict = new Set();
    const prevCur = cur.get(rec);
    const prevCoupled = coupled;
    const prevCutAt = cutAt;
    const prevStopAt = stopAt;
    const hasRollSlot = e.change.rollAt !== null && e.change.rollAt !== undefined;
    const hadRoll = hasRollSlot && rolls.has(e.change.rollAt);
    const prevRoll = hadRoll ? rolls.get(e.change.rollAt) : undefined;
    const hadDealt = dealtBy.has(e.change);
    const prevDealt = dealtBy.get(e.change);
    const hadPassed = pair ? passed.has(e.change) : false;
    const hadPairedOther = pair ? pairedTo.has(pair.other) : false;
    const prevPairedOther = hadPairedOther ? pairedTo.get(pair.other) : undefined;
    const hadSub = !!subTrack && subCur.has(subTrack);
    const prevSub = hadSub ? subCur.get(subTrack) : undefined;
    const backId = e.backGroup?.distinct ? e.backGroup.id : null;
    const prevBackMask = backId ? (usedBack.get(backId) || 0) : 0;
    const lineAt = omniAt.get(`${rec.id}|${i}`);
    const hadUnproved = lineAt !== undefined && unproved.has(lineAt);

    for (const cand of candidates) {
      const { h2 } = cand;
      if (pair) {
        if (pairWant !== undefined && h2 === pairWant) {
          if (pairTheirs !== null) pairedTo.set(pair.other, pairTheirs);
        } else {
          coupled = Math.min(coupled, e.change.painTurn);
        }
        passed.add(e.change);
      }
      if (backId && cand.backBit) usedBack.set(backId, prevBackMask | cand.backBit);
      if ((e.change.band && !e.change.proved) || e.change.uncertain || e.change.unpinned) {
        let at = lineAt ?? e.change.logAt;
        for (let p = idx + 1; at === undefined && p < entries.length; p++) {
          at = omniAt.get(`${entries[p].rec.id}|${entries[p].i}`);
        }
        cutAt = Math.min(cutAt, at ?? Infinity);
        if (lineAt !== undefined) unproved.add(lineAt);
        if (e.change.backUncertain && (cand.roll === undefined || cand.roll >= ROLLS)) {
          stopAt = Math.min(stopAt, at ?? Infinity);
        }
      }
      chosen.get(rec)[i] = h2;
      cur.set(rec, [k, h2]);
      if (subTrack) subCur.set(subTrack, cand.sNext);
      if (cand.v !== null) dealtBy.set(e.change, { amount: subTrack ? sPrev - cand.sNext : h - h2, v: cand.v });
      if (hasRollSlot) {
        if (cand.roll !== undefined && cand.roll < ROLLS) rolls.set(e.change.rollAt, cand.roll);
        else rolls.delete(e.change.rollAt);
      }

      const res = step(idx + 1);
      if (res === true) return true;

      if (prevCur !== undefined) cur.set(rec, prevCur); else cur.delete(rec);
      if (subTrack) { if (hadSub) subCur.set(subTrack, prevSub); else subCur.delete(subTrack); }
      chosen.get(rec)[i] = undefined;
      coupled = prevCoupled;
      cutAt = prevCutAt;
      stopAt = prevStopAt;
      if (lineAt !== undefined && !hadUnproved) unproved.delete(lineAt);
      if (backId) {
        if (prevBackMask) usedBack.set(backId, prevBackMask);
        else usedBack.delete(backId);
      }
      if (hadDealt) dealtBy.set(e.change, prevDealt); else dealtBy.delete(e.change);
      if (hasRollSlot) { if (hadRoll) rolls.set(e.change.rollAt, prevRoll); else rolls.delete(e.change.rollAt); }
      if (pair) {
        if (!hadPassed) passed.delete(e.change);
        if (hadPairedOther) pairedTo.set(pair.other, prevPairedOther); else pairedTo.delete(pair.other);
      }

      if (pathSteps < 0 || !res.has(idx)) return res;
      for (const dIdx of res) if (dIdx !== idx) accConflict.add(dIdx);
      for (const dIdx of ownDeps) accConflict.add(dIdx);
    }
    if (pathSteps >= 0) nogood.set(stateKey, accConflict);
    return accConflict;
  };
  if (step(0) !== true) return null;

  const tokens = new Map();
  for (const rec of recs) {
    if (rec.exact) continue;
    const k = cur.get(rec)?.[0];
    if (k === undefined) continue;
    for (const { hist, ahead } of rec.shown) {
      if (ahead) continue;
      const h = chosen.get(rec)[hist];
      if (h === undefined) return null;
      tokens.set(secretAt.get(`${rec.id}|${hist}`), h ? `${h}/${rec.hpTable[KEY_HP[k]]}` : '0');
    }
  }
  return { tokens, rolls, coupled, cutAt, stopAt, unproved };
}

/**
 * Replay a recorded evidence trace against a strictly narrower `knowledge`
 * without starting a Showdown BattleStream. Returns null if any cached display
 * interval is missing, letting the caller fall back to a full pass.
 */
function replayEvidenceTrace(trace, { knowledge, cache, simCache = cache, exact = false, beforeTurn = Infinity, joints = false }) {
  const VERIFY_TRACE = verifyTrace();
  const { recMeta, traceSteps, orders, scaffoldOrders, cutoffSpeeds, checks, cutoff, coupled, reach, hpOnly, unprovedAt, pre: tracePre, prefix: tracePrefix } = trace;
  const recs = recMeta.map((m, idx) => {
    const kn = knowledge.get(m.id);
    return {
      id: m.id,
      _idx: idx,
      kn,
      _knKeys: null,
      get knKeys() { return this._knKeys || (this._knKeys = maskKeys(this.kn.keys)); },
      exact: m.exact,
      hpTable: m.hpTable,
      chain: null,
      flat: { atk: kn.dom.atk.slice(), spa: kn.dom.spa.slice(), spe: kn.dom.spe.slice() },
      ties: Object.fromEntries(Object.entries(kn.ties || {}).map(([x, t]) => [x, t.slice()])),
      pending: [],
      history: [],
      shown: m.shown,
    };
  });
  const byId = new Map(recs.map(r => [r.id, r]));
  let seq = 0;
  let intervalMiss = false;
  const allowed = (rec, M, token, survived) => {
    const key = `show|${rec.exact ? 'x' : 's'}|${M}|${token}`;
    const store = trace.pure?.has(key) ? trace.pure : simCache?.__pure?.has(key) ? simCache.__pure : cache;
    if (!store.has(key)) { intervalMiss = true; return null; }
    const band = store.get(key);
    if (!band || !survived) return band;
    return band[0] <= 1 && band[1] >= 1 ? [1, 1] : null;
  };
  const initChain = (rec) => {
    const mask = rec.kn.keys;
    splitCounts.fill(0);
    for (let k = 0; k < KEYS; k++) if (mask[k]) splitCounts[KEY_HP[k]]++;
    let off = 0;
    for (let h = 0; h < SPAN; h++) { splitOffsets[h] = off; splitCursor[h] = off; off += splitCounts[h]; }
    splitOffsets[SPAN] = off;
    for (let k = 0; k < KEYS; k++) if (mask[k]) splitBuf[splitCursor[KEY_HP[k]]++] = k;
    const groups = [];
    const byMax = new Map();
    for (let hp = 0; hp < SPAN; hp++) {
      const start = splitOffsets[hp];
      const end = splitOffsets[hp + 1];
      if (start === end) continue;
      const M = rec.hpTable[hp];
      let val = byMax.get(M);
      if (!val) { val = [M]; byMax.set(M, val); }
      groups.push({ hp, def: -1, spd: -1, val, keys: splitBuf.slice(start, end), parent: null, parentChainId: 0 });
    }
    rec.chain = new KeyChain(groups);
  };
  const { narrowVia, sourceMaskOf } = sourceProjection(byId, initChain);
  const narrowDealt = (V, vChange, ok) => {
    const entry = V?.history.at(-1);
    if (!entry || entry.change !== vChange || !vChange.table) return;
    applyDealt(V, entry, vChange, ok, true);
  };
  const applyStep = (rec, change, token, survived, filterTags = null) => {
    const { next, supported, dealt, dealtOk, source } = advanceHP(
      rec, change, token, survived, { allowed, viaAliveOf, sourceMaskOf, replay: true, filterTags });
    if (dealtOk) {
      shrinkDealtOk(change.victim, dealtOk);
      narrowDealt(change.hurt, change.victim, change.victim.dealtOk);
    }
    rec.history.push({ change, token, survived, pre: rec.chain, seq: seq++ });
    rec.chain = next;
    if (dealt) change._replayedDealt = dealt;
    if (supported && token !== null) narrowVia(change.via, supported);
    if (source) {
      const narrow = (R, c) => {
        if (!R.chain) initChain(R);
        const gate = { same: true, ...c, turn: change.turn };
        applyStep(R, gate, null, false);
        return gate;
      };
      projectSource(change, source, byId, narrow, narrowVia);
    }
  };
  const replayedChanges = new Array(traceSteps.length);
  for (let si = 0; si < traceSteps.length; si++) {
    const step = traceSteps[si];
    const rec = recs[step.recIdx];
    if (step.kind === 'init') {
      if (!rec.chain) initChain(rec);
      continue;
    }
    const sc = step.change;
    let change;
    let filterTags = null;
    if (sc.totalInfo) {
      const ti = sc.totalInfo;
      const S = rec;
      const hits = ti.hitStepIdxs.map(idx => replayedChanges[idx]);
      const hurtRecs = ti.hurtRecIdxs.map(idx => recs[idx]);
      const okHits = hits.every(h => h?._replayedDealt?.size > 0);
      if (!okHits) {
        change = { band: ti.fallbackBand, turn: sc.turn };
      } else {
        const lasts = hits.map((h, i) => ({ change: h, byA: h._replayedDealt, victim: hurtRecs[i] }));
        const V = ti.spanVictimIdx >= 0 ? recs[ti.spanVictimIdx] : null;
        const spanFirst = ti.spanFirstStepIdx >= 0 ? replayedChanges[ti.spanFirstStepIdx] : null;
        const span = V && spanFirst ? lostSince(V, hits) : null;
        const { perA, rest, off, totals, index } = ti;
        const support = damageTotals(S, lasts, { rest, perA, off, V, before: span, narrowDealt, recorded: ti });
        if (!support?.byA.size) {
          change = { band: ti.fallbackBand, turn: sc.turn };
        } else {
          const { byA, allowedTags, narrowPassed } = support;
          filterTags = new Set();
          for (const [a, sums] of byA) {
            for (const t of sums) {
              const tid = index.get(t);
              if (tid !== undefined) filterTags.add(a + SPAN * tid);
            }
          }
          change = {
            dim: null,
            table: sc.table,
            rolls: sc.rolls,
            via: span ? { rec: V, dim: 'hp' } : perA ? { rec: S, stat: off } : null,
            after: p => narrowPassed(p, true),
            narrowFromPassed: p => narrowPassed(p, false),
            allowedTags,
            spanVictim: span ? V : null,
            totals,
            hits,
            rest,
            perA,
            rollAt: sc.rollAt,
            realRoll: sc.realRoll,
            realFace: sc.realFace,
            uncertain: sc.uncertain,
            unpinned: sc.unpinned,
            backUncertain: sc.backUncertain,
            proved: sc.proved,
            logAt: sc.logAt,
            turn: sc.turn,
            final: sc.final,
            gate: sc.gate,
            noDealt: sc.noDealt,
            _sharedRows: sc._decodedRows,
          };
        }
      }
    } else if (sc.dealtOf && sc.victimStepIdx >= 0 && !replayedChanges[sc.victimStepIdx]?._replayedDealt?.size) {
      change = { band: sc.fallbackBand || 'down', turn: sc.turn, logAt: sc.logAt };
    } else {
      change = {
        dim: sc.dim,
        same: sc.same,
        band: sc.band,
        gate: sc.gate,
        final: sc.final,
        noDealt: sc.noDealt,
        feedsDealt: sc.feedsDealt,
        allowSet: sc.allowSet ? new Set(sc.allowSet) : null,
        allow: sc.allow,
        table: sc.table,
        rolls: sc.rolls,
        lethal: sc.lethal,
        dealtOf: sc.dealtOf,
        victim: sc.victimStepIdx >= 0 ? replayedChanges[sc.victimStepIdx] : null,
        hurt: sc.hurtRecIdx >= 0 ? recs[sc.hurtRecIdx] : null,
        via: sc.via ? { rec: recs[sc.via.recIdx], stat: sc.via.stat, dim: sc.via.dim } : null,
        dealtBy: sc.dealtByRecIdx >= 0 ? recs[sc.dealtByRecIdx] : null,
        sourceStates: sc.sourceStates,
        sourceMembers: sc.sourceMembers,
        extras: sc.extras,
        rollAt: sc.rollAt,
        realRoll: sc.realRoll,
        realFace: sc.realFace,
        uncertain: sc.uncertain,
        unpinned: sc.unpinned,
        backUncertain: sc.backUncertain,
        proved: sc.proved,
        logAt: sc.logAt,
        turn: sc.turn,
        _sharedRows: sc._decodedRows,
      };
    }
    replayedChanges[si] = change;
    if (!rec.chain) initChain(rec);
    applyStep(rec, change, step.token, step.survived, filterTags);
    if (intervalMiss) return null;
  }

  for (let pass = 0; pass < 16; pass++) {
    if (pass > 0) pruneForward(recs, allowed, sourceMaskOf, !exact, true);
    if (intervalMiss) return null;
    const cutRecs = new Set();
    const { moved, diedMidway } = backward(recs, { exact, byId, allowed, narrowVia, sourceMaskOf, VERIFY_TRACE, replay: true });
    if (intervalMiss) return null;
    for (const rec of recs) {
      if (!rec.chain) continue;
      if (rec.pathGroups && rec.chain instanceof KeyChain && rec.chain.groups) {
        if (rec.pathGroups.length < rec.chain.groups.length) {
          rec.chain = new KeyChain(rec.pathGroups.map(a => a.root));
          cutRecs.add(rec);
        }
        continue;
      }
      if (!rec.pathKeys) continue;
      for (const k of rec.chain.keys()) {
        if (!rec.pathKeys.has(k)) { rec.chain.delete(k); cutRecs.add(rec); }
      }
    }
    const dimCut = cutRecs.size > 0 && recs.some(r => r.history.some(({ change }) =>
      (change.via?.dim && cutRecs.has(change.via.rec))
      || (change.spanVictim && cutRecs.has(change.spanVictim))
      || (change.sourceStates && (cutRecs.has(change.dealtBy)
        || (change.extras || []).some(ex => !FLAT.includes(ex.stat) && cutRecs.has(byId.get(ex.owner)))))));
    if (!moved && !diedMidway && !dimCut) break;
  }

  if (orders.length) {
    const speedMap = new Map();
    for (const rec of recs) speedMap.set(rec.id, { dom: rec.flat });
    orderSpeeds(speedMap, orders);
  }
  for (const rec of recs) {
    if (!rec.chain || !Object.keys(rec.ties).length) continue;
    const sup = supported(rec.chain.keys(), rec.flat, rec.ties);
    const keep = new Set(sup.keys);
    for (const k of rec.chain.keys()) if (!keep.has(k)) rec.chain.delete(k);
    for (const x of FLAT) rec.flat[x] = sup.dom[x];
  }

  let outExact = null;
  let outRolls = null;
  let outCoupled = coupled;
  if (exact) {
    const found = exactPaths(tracePre, recs, byId, unprovedAt);
    outCoupled = Math.min(coupled, found?.coupled ?? Infinity, beforeTurn);
    outExact = found && exactTurns(tracePre, found.tokens, tracePrefix, outCoupled, found.cutAt, found.stopAt, found.unproved);
    outRolls = found?.rolls || null;
  }

  return {
    recs: recs.map((rec, i) => ({
      id: rec.id,
      keys: rec.chain ? (rec.chain instanceof KeyChain ? rec.chain.toKeys() : [...rec.chain.keys()]) : rec.knKeys,
      flat: rec.flat,
      ties: rec.ties,
      seen: !!rec.chain,
      needsNaturePass: recMeta[i].needsNaturePass,
      lent: recMeta[i].lent,
      partners: recMeta[i].partners,
      hitPartners: recMeta[i].hitPartners || recMeta[i].partners,
    })),
    orders,
    scaffoldOrders,
    cutoffSpeeds,
    events: [],
    checks,
    cutoff,
    exact: outExact,
    rolls: outRolls,
    coupled: outCoupled,
    reach,
    hpOnly,
    ...snapshotJointResult(joints, recs, trace.prefixVerifiedAll, allowed, viaAliveOf, sourceMaskOf),
  };
}

async function evidencePassOnce({ inputLog, observed, channel, knowledge, cache, simCache = cache, record, exact = false, truth = null, beforeTurn = Infinity, lenient = false, fixedParty = false, joints = false, traceOnly = false, hidden = null, natureHits = false, natureOf = null, disguiseCandidates = null, guide = false, focusSet = null, moveVetoes }) {
  // The reads under every hidden item and ability have no trace: a pass with
  // any is never replayed from one, nor records one.
  const hiddenAny = !!hidden && Object.keys(hidden).length > 0;
  if (lenient && (exact || record)) throw new Error('a lenient pass is a lookahead: it proves nothing and records nothing');
  if (guide === 'rolls' && !lenient) throw new Error('lookahead rolls are guesses only');
  if (fixedParty && !lenient) throw new Error('a fixed party is only a guess for the lookahead');
  const traceKey = `trace|${channel}|${beforeTurn}`;
  if (traceOnly && (record || lenient || truth || hiddenAny || !cache.has(traceKey) || !cache.has('raw'))) return null;
  const lines = (Array.isArray(inputLog) ? inputLog : String(inputLog).split('\n'))
    .map(l => String(l).trimEnd())
    .filter(l => l.startsWith('>'));
  let pre = cache.get('raw');
  if (!pre) {
    const scaffold = cache.get('scaffold');
    if (scaffold?.inputLog === inputLog && scaffold?.rawLog) {
      pre = scaffold.rawLog;
      count('raw logs reused from a rebuild');
      if (verifyTrace()) {
        const replayed = await replayRaw(lines);
        const drift = firstDivergence(maskTimestamps(pre), maskTimestamps(replayed));
        if (drift) throw new Error(`VERIFY_TRACE rebuild drift at raw line ${drift.index}: ${drift.expected} -> ${drift.actual}`);
      }
    } else pre = await replayRaw(lines);
    cache.set('raw', pre);
  }
  const view = channelView(pre, channel);
  const hitKeys = !lenient && !exact && [...knowledge.values()].some(kn => kn.natures || kn.nature) ? new Map() : null;
  const prefix = verifiedPrefix(view, observed, beforeTurn, lenient, hitKeys);
  if (!record && !lenient && !truth && !hiddenAny) {
    const trace = cache.get(traceKey);
    if (trace && trace.pre === pre && trace.prefixCutoff === prefix.cutoffAt && trace.prefixObserved === prefix.observedLine
      && trace.prefixVerifiedAll === !!prefix.verifiedAll && isSubsetKnowledge(knowledge, trace.baseKnowledge)) {
      const replayed = replayEvidenceTrace(trace, { knowledge, cache, simCache, exact, beforeTurn, joints });
      if (replayed) {
        count('evidence passes replayed from trace');
        // Feedback uses the already recorded trace even under verification.
        // Ordinary joint passes exercise the full comparison.
        if (!verifyTrace() || traceOnly) return replayed;
        const full = await evidencePassFull({
          lines, pre, view, prefix, observed, channel, knowledge, cache, simCache,
          record, exact, truth, beforeTurn, lenient, recordTrace: false, joints, hitKeys, disguiseCandidates,
        });
        assertSamePassResult(replayed, full);
        return replayed;
      }
    }
  }
  if (traceOnly) return null;
  const recordTrace = !ev && !focusSet && (!lenient || guide === true) && !truth && !hiddenAny && !cache.has(traceKey);
  return evidencePassFull({
    lines, pre, view, prefix, observed, channel, knowledge, cache, simCache,
    record, exact, guessRolls: guide === 'rolls', truth, beforeTurn, lenient, fixedParty, recordTrace, traceKey, joints, hidden, hitKeys, natureHits, natureOf, disguiseCandidates, focusSet, moveVetoes,
  });
}

/** EV formats use the same verified stream, hidden-equipment alternatives
 * and order reader. They project the simulator's distinct stored stats to
 * EV/IV pairs instead of allocating a joint Stat Point table. */
async function trainingEvidence({ inputLog, observed, channel, knowledge, hidden, readTraining, beforeTurn = Infinity }) {
  verificationFlags();
  const lines = inputLog.filter(l => l.startsWith('>'));
  const pre = await replayRaw(lines);
  const view = channelView(pre, channel);
  const prefix = verifiedPrefix(view, observed, beforeTurn, false);
  if (!prefix.verifiedAll && prefix.turn !== beforeTurn) return null;
  return evidencePassFull({
    lines, pre, view, prefix, observed, channel, knowledge, cache: new Map(), simCache: new Map(),
    record: true, exact: false, beforeTurn, hidden, readTraining,
  });
}

async function evidencePassFull({ lines, pre, view, prefix, observed, channel, knowledge, cache, simCache, record, exact, guessRolls = false, truth, beforeTurn, lenient, fixedParty = false, recordTrace, traceKey, joints = false, hidden = null, hitKeys, natureHits, natureOf = null, disguiseCandidates, readTraining, focusSet = null, moveVetoes }) {
  // A lenient pass reads every line the rebuilt battle printed with another HP
  // as the replay printed it.
  if (prefix.hpOnly.size) {
    for (const entry of view) {
      const obs = prefix.hpOnly.get(entry.at);
      if (obs !== undefined) entry.line = withObservedHp(entry.line, obs);
    }
  }

  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
  // The stream keeps what a hook throws to itself and leaves the battle
  // stopped halfway through an action: thrown here instead, as what it is.
  let thrown = null;
  const pushError = stream.pushError;
  stream.pushError = function (err, ...rest) { thrown ||= err; return pushError.call(this, err, ...rest); };
  let ctx = null;
  try {
    for (const line of lines) {
      if (thrown) throw thrown;
      if (ctx && stream.battle.turn >= beforeTurn) break;
      if (!ctx && /^>p[1-4] /.test(line)) {
        const hKey = ev || readTraining ? '' : hiddenCacheKey(hidden);
        const closedCache = c => {
          if (!hidden || hKey === '') return c;
          if (hKey === null) return new Map();
          const byEquipment = (c[HIDDEN_CACHE] ||= new Map());
          let sub = byEquipment.get(hKey);
          if (!sub) {
            if (byEquipment.size >= 64) byEquipment.delete(byEquipment.keys().next().value);
            byEquipment.set(hKey, sub = new Map());
          }
          return sub;
        };
        ctx = attachInference(stream.battle, {
          view, prefix, channel, knowledge, cache: closedCache(cache), simCache: closedCache(simCache),
          rawCache: cache, pureCache: simCache,
          record, exact: exact || guessRolls, truth, observed, lenient, fixedParty, recordTrace, joints, hidden, hitKeys, natureHits, natureOf, disguiseCandidates, readTraining, focusSet, moveVetoes,
        });
      }
      await stream.write(line);
      // Draw ordinals count from installation, and `playThrough` installs right
      // after `>start`, so a roll found here is addressed the way a pin is.
      if (line.startsWith('>start')) install(stream.battle);
      if (ctx?.state.ended || (ctx && stream.battle.turn >= beforeTurn)) break;
      if (ev && ctx && ctx.state.overBudget()) break;
    }
    if (thrown) throw thrown;
    if (!ctx) throw new Error('the input log makes no choices, so there is nothing to infer from');
    ctx.finish();
    if (guessRolls) {
      // Some histories cannot be represented by a trace. Ask the same
      // path finder on the pinned lookahead, without building any proof.
      ctx.rolls = ctx.paths(pre)?.rolls;
    } else if (exact) {
      const found = ctx.paths(pre);
      ctx.coupled = Math.min(ctx.state.coupled, found?.coupled ?? Infinity, beforeTurn);
      ctx.exact = found && exactTurns(pre, found.tokens, prefix, ctx.coupled, found.cutAt, found.stopAt, found.unproved);
      ctx.rolls = found?.rolls || null;
    }
    const clock = l => (String(l).startsWith('|t:|') ? '|t:|' : l);
    const drift = firstDivergence(stream.battle.log.map(clock), pre.slice(0, stream.battle.log.length).map(clock));
    if (drift) throw new Error(`inference perturbed the battle at raw line ${drift.index}: ${drift.actual} -> ${drift.expected}`);
  } finally {
    stream.destroy?.();
    await Promise.race([drain, Promise.resolve()]);
  }
  const result = ctx.result();
  const out = {
    ...result,
    exact: result.hiddenTaint ? null : ctx.exact || null,
    rolls: result.hiddenTaint ? null : ctx.rolls || null,
    coupled: ctx.coupled ?? ctx.state.coupled, reach: prefix.turn, hpOnly: prefix.hpOnly.size,
  };
  if (recordTrace && traceKey) {
    const tr = ctx.buildTrace?.(pre, prefix, out);
    if (!tr) out.noTrace = true;
    if (tr && !lenient) cache.set(traceKey, tr);
    // A trace over mismatched HP must never be in the cache from which
    // proofs are read. It can still suggest a second team's guesses and
    // rolls to try. The only test of these is a fresh, strict rebuild.
    if (tr && lenient) out.guideGuess = (trial, rolls) => {
      if (!isSubsetKnowledge(trial, tr.baseKnowledge)) return null;
      const read = replayEvidenceTrace(tr, { knowledge: trial, cache, simCache, exact: rolls });
      if (!read) return null;
      return rolls ? read.rolls : read.recs;
    };
  }
  return out;
}

/**
 * The verified turns of a scaffold as the omniscient channel shows them, with
 * every hidden HP replaced by the exact value an evidence path chose - those
 * before turn `coupled`, where the paths chosen one Pokemon at a time can be
 * no path of the two together. From raw line `cutAt` on they are what a
 * rebuild must reach but no proof: each turn from there says how many of its
 * lines were proved (`proved`).
 */
function exactTurns(raw, tokens, prefix, coupled = Infinity, cutAt = Infinity, stopAt = Infinity, unproved = null) {
  const view = channelView(raw, -1);
  const turns = new Map();
  let k = 0;
  let lines = [];
  // Where proof ends and only what a rebuild must reach goes on: the turn and
  // the number of its lines before raw line `cutAt`.
  let provedAt = null;
  const proved = t => (provedAt === null || t < provedAt.k ? {} : { proved: t === provedAt.k ? provedAt.n : 0 });
  // A path that ends a Pokemon on 0 HP prints it fainted, whatever HP the
  // scaffold left it on; one that leaves it standing takes the observed line's
  // status when the scaffold fainted it at the cutoff.
  const withHp = (line, token, obsLine = null) => {
    if (token === undefined) return line;
    const parts = line.split('|');
    const at = HP_FIELD[parts[1]];
    const obsParts = obsLine ? String(obsLine).split('|') : null;
    const field = obsParts && obsParts[1] === parts[1] && obsParts[2] === parts[2]
      ? String(obsParts[at] || '')
      : String(parts[at] || '');
    const suffix = field.includes(' ') ? field.slice(field.indexOf(' ')) : '';
    parts[at] = token === '0' ? '0 fnt' : `${token}${suffix === ' fnt' ? '' : suffix}`;
    return parts.join('|');
  };
  const sameHpTarget = (a, b) => {
    const x = (battleLines([a])[0] || a || '').split('|');
    const y = String(b || '').split('|');
    const at = HP_FIELD[x[1]];
    return at !== undefined && x.length === y.length && x.every((p, idx) => idx === at || p === y[idx]);
  };
  for (const entry of view) {
    if (prefix.turn !== null && k > prefix.turn) break;
    // The omniscient view shows a split line's secret half one index before
    // the half the observing channel shows.
    const split = /^\|split\|/.test(raw[entry.at - 1] || '');
    const cut = entry.at === prefix.cutoffAt || (split && entry.at === prefix.cutoffAt - 1);
    if (prefix.turn !== null && k === prefix.turn && (cut || entry.at > prefix.cutoffAt)) {
      // The failing line itself is proved only when it is a hidden HP the path
      // chose; anything else there is the scaffold's mistake, not the truth.
      if (cut && tokens.has(entry.at) && entry.at < stopAt && !unproved?.has(entry.at)
        && prefix.observedLine && sameHpTarget(entry.line, prefix.observedLine)) {
        if (entry.at >= cutAt && provedAt === null) provedAt = { k, n: lines.length };
        lines.push(withHp(entry.line, tokens.get(entry.at), prefix.observedLine));
      }
      break;
    }
    if (k >= coupled) break;
    if (entry.at >= stopAt) {
      if (lines.length) turns.set(k, { lines, partial: true, ...proved(k) });
      return turns;
    }
    if (entry.at >= cutAt && provedAt === null) provedAt = { k, n: lines.length };
    lines.push(withHp(entry.line, tokens.get(entry.at)));
    if (/^\|turn\|\d+/.test(entry.line)) {
      turns.set(k, { lines, partial: false, ...proved(k) });
      k++;
      lines = [];
    }
  }
  if (prefix.turn !== null && prefix.turn < coupled && lines.length) {
    turns.set(prefix.turn, { lines, partial: true, ...proved(prefix.turn) });
  }
  return turns;
}

// ------------------------------------------------- what a dry run hands back

const isPlain = v => v !== null && typeof v === 'object'
  && (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype) && !Object.isFrozen(v);

/**
 * A plain object or array as it is now, `depth` levels down, so that it can
 * be handed back in place: whoever holds it - a handler's `effectState`, a
 * volatile's state - holds the same object afterwards, with the same fields.
 * Anything else it refers to, a Pokemon or a frozen dex entry, is kept by
 * identity. `shallow` names fields kept by identity only.
 */
function keep(obj, depth, shallow = null) {
  ownReads++;
  try { return keepNow(obj, depth, shallow); } finally { ownReads--; }
}
const EMPTY_KEYS = [];
function keepNow(obj, depth, shallow) {
  let subs = null;
  if (Array.isArray(obj)) {
    const vals = obj.slice();
    if (depth > 0) {
      for (let i = 0; i < vals.length; i++) {
        if (isPlain(vals[i])) (subs ||= []).push(keepNow(vals[i], depth - 1, null));
      }
    }
    return { obj, keys: null, vals, subs };
  }
  let any = false;
  for (const _ in obj) { any = true; break; }
  if (!any) return { obj, keys: EMPTY_KEYS, vals: EMPTY_KEYS, subs: null };
  const keys = Object.keys(obj);
  const vals = new Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = obj[k];
    vals[i] = v;
    if (depth > 0 && isPlain(v) && !shallow?.has(k)) (subs ||= []).push(keepNow(v, depth - 1, null));
  }
  return { obj, keys, vals, subs };
}

function putBack(kept) {
  ownReads++;
  try { putBackNow(kept); } finally { ownReads--; }
}
function putBackNow({ obj, keys, vals, subs }) {
  if (!keys) {
    if (obj.length !== vals.length) obj.length = vals.length;
    for (let i = 0; i < vals.length; i++) if (obj[i] !== vals[i]) obj[i] = vals[i];
  } else if (keys.length === 0) {
    for (const k in obj) if (Object.hasOwn(obj, k)) delete obj[k];
  } else {
    const nKeys = keys.length;
    let i = 0;
    let same = true;
    for (const k in obj) {
      if (i >= nKeys || k !== keys[i]) { same = false; break; }
      if (obj[k] !== vals[i]) obj[k] = vals[i];
      i++;
    }
    if (!same || i !== nKeys) {
      if (!same) {
        const had = new Set(keys);
        const del = [];
        for (const k in obj) if (Object.hasOwn(obj, k) && !had.has(k)) del.push(k);
        for (let j = 0; j < del.length; j++) delete obj[del[j]];
      }
      for (let j = i; j < nKeys; j++) {
        const k = keys[j];
        if (obj[k] !== vals[j] || !Object.hasOwn(obj, k)) obj[k] = vals[j];
      }
      if (!same && i + 1 < nKeys && isPlain(obj)) restoreKeyOrder(obj, keys, i);
    }
  }
  if (subs) for (let i = 0; i < subs.length; i++) putBackNow(subs[i]);
}

// Showdown visits effect dictionaries in insertion order. A removed
// volatile added back above can now follow its peers. Reinsert just
// the displaced suffix, preserving objects and property watchers.
function restoreKeyOrder(obj, keys, i) {
  const now = Object.keys(obj);
  while (i < keys.length && now[i] === keys[i]) i++;
  if (i === keys.length) return;
  const moved = keys.slice(i).map(k => [k, Object.getOwnPropertyDescriptor(obj, k)]);
  if (moved.some(([, d]) => !d?.configurable)) return;
  for (const [k] of moved) delete obj[k];
  for (const [k, d] of moved) Object.defineProperty(obj, k, d);
  count('dry runs restoring key order');
}

// The battle's own fields an event can move: what is acting, the last damage,
// the counter that orders new effect states, and the event being run.
const BATTLE_FIELDS = ['activeMove', 'activePokemon', 'activeTarget', 'lastDamage', 'lastMove', 'lastSuccessfulMoveThisTurn',
  'effectOrder', 'effect', 'effectState', 'event', 'events', 'eventDepth', 'quickClawRoll', 'midTurn', 'ended', 'winner', 'requestState'];
const POKEMON_SHALLOW = new Set(['set']);
const SIDE_SHALLOW = new Set(['team', 'pokemon', 'activeRequest', 'choice']);

/**
 * Everything an event run dry can change, with the means to hand it back:
 * each Pokemon on the field - HP, status and its state, volatiles and each
 * one's state, item, ability and their states, boosts, stored stats, forme,
 * types and flags such as `ateBerry` - both sides' conditions and slot
 * conditions, the field's weather, terrain and pseudo-weather, the faint
 * queue, the action queue, the hints already given, and the log - and each
 * Pokemon of `extra` that is off the field, as a revive hands one back:
 * whether it fainted, its status and its HP. Returns the restore.
 */
function snapshot(battle, extra = []) {
  const log = saveLog(battle);
  const fields = BATTLE_FIELDS.map(k => battle[k]);
  const hints = battle.hints.size;
  const parts = [keep(battle.faintQueue, 0), keep(battle.queue.list, 0), keep(battle.field, 3)];
  for (const side of battle.sides) {
    parts.push(keep(side, 3, SIDE_SHALLOW));
    for (const p of side.active) if (p) parts.push(keep(p, 3, POKEMON_SHALLOW));
  }
  for (const p of extra) {
    if (p && !p.side.active.includes(p)) parts.push(keep(p, 3, POKEMON_SHALLOW));
  }
  const restore = () => {
    log();
    for (let i = 0; i < BATTLE_FIELDS.length; i++) if (battle[BATTLE_FIELDS[i]] !== fields[i]) battle[BATTLE_FIELDS[i]] = fields[i];
    // A set keeps its order, so the hints given before are its first ones.
    if (battle.hints.size !== hints) {
      const all = [...battle.hints];
      battle.hints.clear();
      for (const h of all.slice(0, hints)) battle.hints.add(h);
    }
    for (const part of parts) putBack(part);
  };
  restore.taken = { length: battle.log.length, fields, hints, parts };
  return restore;
}

/** Where two snapshots differ, or null when they hold the same state (`ENCOREABLE_VERIFY_ROWS`). */
function snapshotDiff(a, b) {
  const diff = (x, y, path) => {
    if (x.obj !== y.obj) return `${path}: another object`;
    if ((x.keys === null) !== (y.keys === null)) return `${path}: array and object`;
    if (x.keys) {
      const xs = new Map(x.keys.map((k, i) => [k, x.vals[i]]));
      const ys = new Map(y.keys.map((k, i) => [k, y.vals[i]]));
      for (const k of xs.keys()) if (!ys.has(k)) return `${path}.${k}: gone`;
      for (const k of ys.keys()) if (!xs.has(k)) return `${path}.${k}: new`;
      if (x.keys.some((k, i) => k !== y.keys[i])) return `${path}: changed key order`;
      for (const [k, v] of xs) {
        const w = ys.get(k);
        if (v !== w && !(Number.isNaN(v) && Number.isNaN(w))) return `${path}.${k}: ${String(v).slice(0, 40)} / ${String(w).slice(0, 40)}`;
      }
    } else {
      if (x.vals.length !== y.vals.length) return `${path}: length ${x.vals.length} / ${y.vals.length}`;
      for (let i = 0; i < x.vals.length; i++) {
        const v = x.vals[i];
        const w = y.vals[i];
        if (v !== w && !(Number.isNaN(v) && Number.isNaN(w))) return `${path}.${i}: ${String(v).slice(0, 40)} / ${String(w).slice(0, 40)}`;
      }
    }
    const xSubs = x.subs || [];
    const ySubs = y.subs || [];
    if (xSubs.length !== ySubs.length) return `${path}: ${xSubs.length} / ${ySubs.length} parts`;
    for (let i = 0; i < xSubs.length; i++) {
      const d = diff(xSubs[i], ySubs[i], `${path}>${i}`);
      if (d) return d;
    }
    return null;
  };
  if (a.length !== b.length) return 'log length';
  if (a.hints !== b.hints) return 'hints';
  for (let i = 0; i < a.fields.length; i++) if (a.fields[i] !== b.fields[i]) return `battle.${BATTLE_FIELDS[i]}`;
  if (a.parts.length !== b.parts.length) return 'parts';
  for (let i = 0; i < a.parts.length; i++) {
    const d = diff(a.parts[i], b.parts[i], `part ${i}`);
    if (d) return d;
  }
  return null;
}

// Calls onGet on every read of p[prop] until the returned undo. A property
// another reader already turned into an accessor (the move-preparation
// replay guards HP that way) is wrapped too, so its reads are not lost.
function watchProp(p, prop, onGet, onSet) {
  const desc = Object.getOwnPropertyDescriptor(p, prop);
  if (!desc) return null;
  if (!('value' in desc)) {
    Object.defineProperty(p, prop, {
      configurable: true, enumerable: desc.enumerable,
      get() { onGet(); return desc.get.call(this); },
      set(v) { onSet?.(); desc.set.call(this, v); },
    });
    return () => Object.defineProperty(p, prop, desc);
  }
  let cur = desc.value;
  Object.defineProperty(p, prop, {
    configurable: true, enumerable: desc.enumerable,
    get() { onGet(); return cur; },
    set(v) { onSet?.(); cur = v; },
  });
  return () => Object.defineProperty(p, prop, { ...desc, value: cur });
}

function attachInference(battle, { view, prefix, channel, knowledge, cache, simCache = cache, rawCache = cache, pureCache = simCache, record, exact = false, truth = null, observed = null, lenient = false, fixedParty = false, recordTrace = false, joints: keepJoints = false, hidden = null, hitKeys, natureHits, natureOf = null, disguiseCandidates, readTraining, focusSet = null, moveVetoes }) {
  const activeFocus = focusSet instanceof Set && !record && !keepJoints && !readTraining && !ev ? focusSet : null;
  const VERIFY_TRACE = verifyTrace();
  const VERIFY_ROWS = verifyRows();
  const misses = rememberEmptyHandlers(battle, VERIFY_ROWS);
  const st = install(battle);
  const actions = battle.actions;
  // `coupled`: the first turn with a Pain Split between two Pokemon both shown
  // as percentages that could be on too many HPs together to be linked
  // (`jointPainSplit`).
  const state = { ended: false, dry: 0, hold: 0, coupled: Infinity };
  const events = [];
  const pendingHits = new Map();
  const unshownMoveChoices = new WeakMap();
  const hitReading = hit => hit?.supported ? (hit.natureUnion ? 'union' : 'fixed') : hit?.natureDeferred ? 'deferred' : null;
  const cutoffHitKey = (offset = 0) => hitKeys && prefix.observedIndex !== undefined
    ? `${prefix.turn}:${prefix.observedIndex + offset}` : undefined;
  const reportHit = (key, reading) => {
    if (key !== undefined && reading) damageReading(key, reading);
  };
  // Hits on a Substitute, until the line says whether it broke, each tracked
  // Substitute's remaining HP across hits, and the last fresh one calculated
  // for `applyRecoilDamage` inside `onTryPrimaryHit`.
  const subGates = new Map();
  const subTracks = new WeakMap();
  const allSubTracks = [];
  const subJoints = [];
  let subHit = null;
  const damageContext = new Map();
  const healContext = new Map();
  // Each foe hit recorded in `pokemon.attackedBy` -> the change that dealt it,
  // when that move hit that Pokemon once.
  const attackOf = new WeakMap();
  const MOVABLE = ['atk', 'def', 'spa', 'spd', 'spe'];
  let viewPos = 0;
  let hitOrdinal = 0;
  // Inside the simulator's own damage calculation of a dry row, not the
  // snapshot `guarded` takes around it, which reads every field of everyone.
  let calculating = 0;
  let trainingRoll = null;
  let inRandomizer = false;
  // A run of class rows, while its rows are computed: the snapshot the first
  // took (`guarded`).
  let rowRun = null;
  // A run of dry questions at the same instant can restore one snapshot
  // between questions. Only a top-level guarded call may use it, and
  // VERIFY_ROWS checks the restored state before each subsequent use.
  const sameStart = fn => {
    if (rowRun || state.dry || hiddenSlots.length) return fn();
    rowRun = { restore: null, depth: 1 };
    try { return fn(); } finally { rowRun = null; }
  };
  let changeOrdinal = 0;
  let seq = 0;

  // An unanswered dry question aborts the proof currently under construction.
  // Evidence already applied and the real battle's state are outside that scope.
  let hiddenTaint = false;
  // What readied the move of the hit being read (`prepLooked`), by Pokemon.
  let hitPrep = null;
  let hiddenSafe = 0;
  // Interrupting a dry question abandons it like any other unresolved
  // dependency, so only complete observations count.
  // Check hidden alternatives and cached rows without using up the EV
  // proof budget midway through a row. The census still counts all
  // simulator events, including nested checks, exactly once.
  let checkedEvents = 0, checkingAt = null, sharedHealthEvents = 0;
  const proofEvents = () => (checkingAt ?? eventsNow()) - checkedEvents + sharedHealthEvents;
  const verifyAlternatives = (fn, kind = 'EV hidden verification events') => {
    // A Stat Point reading has its own search meter. Checking another
    // hidden assignment must not use a later equipment class's share.
    if (!ev) return checkRow(fn);
    if (checkingAt !== null) return fn();
    checkingAt = eventsNow();
    try { return fn(); }
    finally {
      const cost = eventsNow() - checkingAt;
      checkingAt = null;
      checkedEvents += cost;
      count(kind, cost);
    }
  };
  if (ev) state.overBudget = () => proofEvents() >= natureHits.until;
  let dryProof = false;
  let checkingHidden = 0;
  let inGuardedAgain = 0;
  const taint = () => {
    if (dryProof || checkingHidden) throw UNRESOLVED_DRY;
    hiddenTaint = true;
  };
  const independent = (read, fallback) => {
    if ((!ev && !hiddenSlots.length) || dryProof) return read();
    dryProof = true;
    try {
      return read();
    } catch (error) {
      if (error !== UNRESOLVED_DRY) throw error;
      count('proofs set aside because a dry answer depended on unshown equipment');
      return fallback;
    } finally {
      dryProof = false;
    }
  };
  // Format-pure tables (`statModify` stat tables and `getHealth` display bands)
  // depend on no battle state or hidden equipment, so every pass shares them.
  const pureMemo = (key, make) => {
    if (checkingHidden || ev || readTraining) return memo(key, make);
    const store = (pureCache.__pure ||= new Map());
    if (store.has(key)) return store.get(key);
    const value = make();
    if (!hiddenTaint && store.size < 32768) store.set(key, value);
    return value;
  };
  const memo = (key, make) => {
    if (checkingHidden) return make();
    let value = cache.get(key);
    if (value === undefined) {
      value = make();
      if (!hiddenTaint) cache.set(key, value);
    }
    return value;
  };
  // What this pass read of the nature it fixed for one Pokemon (`natureOf`):
  // a bit per stat in NATURE_STATS, or NATURE_ITSELF. Another nature that
  // gives the same on all of it reads the battle the same. An answer cached
  // by nature brings back what finding it read.
  let natureRead = 0;
  const readNature = (rec, bits) => { if (rec.id === natureOf) natureRead |= bits; };
  const natureMemo = (key, make) => {
    if (natureOf === null || checkingHidden) return memo(key, make);
    const at = `reads|${natureOf}|${key}`;
    if (cache.get(key) !== undefined) {
      natureRead |= cache.get(at) ?? NATURE_ITSELF;
      return cache.get(key);
    }
    const outer = natureRead;
    natureRead = 0;
    try {
      const value = memo(key, make);
      if (!hiddenTaint) cache.set(at, natureRead);
      return value;
    } finally {
      natureRead |= outer;
    }
  };
  const MAX_SIM_SIGS = 2048;
  const MAX_SIM_CACHE = 131072;
  // Both caches only append and evict from the front. A live iterator
  // follows the appends and never reaches the end (we evict only at
  // capacity). Starting at the front each time scans all the deleted keys.
  const evictOldest = table => {
    const keys = table.__oldest ||= table.keys();
    table.delete(keys.next().value);
  };
  const internHitSig = (sig, store = simCache) => {
    if (store === cache) return sig;
    const ids = (store.__sigIds ||= new Map());
    let id = ids.get(sig);
    if (id === undefined) {
      if (ids.size >= MAX_SIM_SIGS) evictOldest(ids);
      id = (store.__nextSigId = (store.__nextSigId || 0) + 1);
      ids.set(sig, id);
    }
    return id;
  };
  const simMemo = (key, make) => {
    if (checkingHidden) return make();
    let value = simCache.get(key);
    if (value !== undefined) return value;
    value = make();
    if (simCache !== cache && simCache.size >= MAX_SIM_CACHE) {
      evictOldest(simCache);
    }
    if (!hiddenTaint) simCache.set(key, value);
    return value;
  };

  // Every place the simulator and one of this pass's own shortcuts disagreed,
  // so the shortcut was not used there. Each is a line of evidence given up.
  const checks = [];
  const noted = new Set();
  const note = (what, reason) => {
    const key = `${battle.turn}|${what}|${reason}`;
    if (noted.has(key)) return;
    noted.add(key);
    count(`set aside: ${String(reason).replace(/\d+/g, 'n')}`);
    checks.push({ turn: battle.turn, what, reason });
  };

  // ------------------------------------------------------------ who is who

  const onlyLiveNatureName = (kn) => {
    if (!kn?.natures) return null;
    let only = null;
    for (const [name, sub] of kn.natures) {
      if (!sub.keys.includes(1) || !FLAT.every(x => sub.dom[x].includes(1))) continue;
      if (only) return null;
      only = name;
    }
    return only;
  };
  const natureTagged = [...knowledge].filter(([, kn]) => !kn.known && (kn.nature || kn.natures));
  const passKey = natureTagged.length ? `|${natureTagged.map(([id, kn]) => `${id}:${kn.nature || onlyLiveNatureName(kn) || '*'}`).join(',')}` : '';
  let traceable = recordTrace && !natureTagged.length;
  const noTrace = reason => {
    if (traceable) count(`trace unavailable: ${reason}`);
    traceable = false;
  };
  const traceSteps = [];
  const baseKnowledge = traceable ? new Map([...knowledge].map(([id, kn]) => [id, {
    known: !!kn.known,
    spent: kn.spent,
    keys: kn.known ? null : kn.keys.slice(),
    dom: kn.known ? null : { atk: kn.dom.atk.slice(), spa: kn.dom.spa.slice(), spe: kn.dom.spe.slice() },
    ties: kn.known ? {} : Object.fromEntries(Object.entries(kn.ties || {}).map(([x, t]) => [x, t.slice()])),
  }])) : null;

  const recs = [];
  const byPokemon = new Map();
  const byIdent = new Map();
  // Take this before the rebuild makes its team-preview picks. An unpicked
  // Pokemon can still have been the replay's disguiser.
  const disguisers = [];
  const couldBeDisguised = pokemon => disguisers.some(other => other !== pokemon && other.side === pokemon.side);
  // The stored-stat writes of the handler running right now, when one is being
  // asked about per candidate.
  let writes = null;
  for (const side of battle.sides) {
    for (const [index, pokemon] of side.pokemon.entries()) {
      const id = `${side.id}:${index}`;
      if (prefix.observedLine && (disguiseCandidates?.has(id) || couldDisguise(battle.dex, pokemon.set)
        || hidden?.[id]?.abilities?.some(ability => setsIllusion(battle.dex, ability)))) disguisers.push(pokemon);
      const kn = knowledge.get(id);
      if (!kn) continue;
      const byForme = new Map();
      const bySet = new WeakMap();
      // The HP history below is indexed by the initial maximum. Some
      // permanent changes can replace it. Later displays then need a new
      // history, and cannot be tested against the old table.
      let hpSpecies = pokemon.species;
      if (ev && kn.known) {
        kn.keys.fill(0);
        kn.keys[inputOf(pokemon.set).hp] = 1;
      }
      const onlyNat = !kn.nature ? onlyLiveNatureName(kn) : null;
      const candidateNature = kn.nature || onlyNat || pokemon.set.nature;
      const rec = {
        id,
        _idx: recs.length,
        side: side.id,
        pokemon,
        name: pokemon.name,
        kn,
        unpinned: !!kn.natures && !kn.nature && !onlyNat,
        needsNaturePass: false,
        knKeys: readTraining ? null : maskKeys(kn.keys),
        exact: channel === -1 || side.id === `p${channel}`,
        chain: null,
        flat: readTraining ? null : { atk: kn.dom.atk.slice(), spa: kn.dom.spa.slice(), spe: kn.dom.spe.slice() },
        ties: Object.fromEntries(Object.entries(kn.ties || {}).map(([x, t]) => [x, t.slice()])),
        tieVer: 0,
        pending: [],
        history: [],
        shown: [],
        statFor(natureName, stat, sp, forme = pokemon.species) {
          const species = stat === 'hp' ? hpSpecies : forme;
          const set = pokemon.set;
          let bySpecies = bySet.get(set);
          if (!bySpecies) bySet.set(set, bySpecies = new Map());
          let byNature = bySpecies.get(species);
          if (!byNature) bySpecies.set(species, byNature = new Map());
          let table = byNature.get(natureName || '');
          let key;
          if (!table) {
            const ivKey = STAT_IDS.map(s => pokemon.set?.ivs?.[s] ?? 31).join(',');
            key = `${species.id}|${pokemon.level}|${ivKey}|${natureName || ''}`;
            table = byForme.get(key);
          }
          if (!table) {
            table = pureMemo(`stbl|${key}`, () => {
              const t = {};
              const baseEvs = investments(pokemon.set);
              for (const s of STAT_IDS) {
                t[s] = Int32Array.from({ length: SPAN }, (_, v) => battle.statModify(
                  species.baseStats, { ...pokemon.set, nature: natureName,
                    evs: { ...baseEvs, [s]: ev ? 4 * Math.max(0, v - 31) : v },
                    ...(ev && { ivs: { ...pokemon.set.ivs, [s]: Math.min(v, 31) } }) }, s));
              }
              return t;
            });
            byForme.set(key, table);
          }
          byNature.set(natureName || '', table);
          return table[stat][sp];
        },
        ownStat(stat, forme = pokemon.species) {
          return this.statFor(pokemon.set.nature, stat, investments(pokemon.set)[stat], forme);
        },
        // A stat as the simulator computes it for this Pokemon's current forme,
        // or for the forme it had when another Pokemon copied the stat.
        stat(stat, sp, forme = pokemon.species) {
          readNature(this, NATURE_STATS[stat] || 0);
          return this.statFor(candidateNature, stat, sp, forme);
        },
      };
      recs.push(rec);
      byPokemon.set(pokemon, rec);
      byIdent.set(`${side.id}:${pokemon.name}`, rec);

      // A max HP its own Stat Points do not give - a species with a fixed HP -
      // says nothing about its HP Stat Points.
      if (!readTraining && rec.stat('hp', investments(pokemon.set).hp) !== pokemon.baseMaxhp) {
        rec.fixedHp = pokemon.baseMaxhp;
        note(`${pokemon.species.name}'s max HP`, 'is not the one its Stat Points give, so HP lines say nothing about them');
      }
      if (!readTraining) rec.hpTable = Int32Array.from({ length: SPAN }, (_, v) => rec.fixedHp ?? rec.stat('hp', v));
      if (!readTraining && pokemon.updateMaxHp) {
        const update = pokemon.updateMaxHp;
        override(pokemon, 'updateMaxHp', function (...args) {
          const before = this.baseMaxhp, at = battle.log.length;
          const full = !state.dry && this.hp === before && this.maxhp === before;
          const result = update.apply(this, args);
          if (!state.dry && !state.ended && before !== this.baseMaxhp) {
            noTrace();
            state.coupled = Math.min(state.coupled, battle.turn);
            // Read the entrance at the old maximum, before the silent
            // heal. With no intervening change, every surviving key
            // starts the new history full. Keep the keys, not the old
            // display: the reverse scan uses one maximum throughout.
            const fresh = full && !state.hold && this.hp === this.maxhp && this.maxhp === this.baseMaxhp &&
              !this.illusion && !this.transformed && !rec.fixedHp;
            // Even when we must stop, finish any pending hit at the old maximum.
            sync(at);
            const first = rec.history[0]?.change;
            if (fresh && !state.ended && !rec.pending.length && rec.history.length === 1 && first.same &&
                first.turn === battle.turn && rec.shown.length === 1 && !rec.hpLent.size && !rec.coupled.size) {
              hpSpecies = this.species;
              rec.hpTable = Int32Array.from({ length: SPAN }, (_, v) => rec.stat('hp', v));
              rec.knKeys = [...rec.chain.keys()];
              rec.history.length = rec.shown.length = 0;
              rec.lastToken = null;
              initChain(rec);
              return result;
            }
            state.ended = true;
            note(`${pokemon.name}'s maximum HP`, 'changed during the battle. Later observations were left out of the Stat Point ranges.');
          }
          return result;
        });
      }

      // A stat the simulator writes outside `setSpecies` - Power Split, Guard
      // Split, Power Trick, Speed Swap, Transform - is no longer the one this
      // Pokemon's own Stat Points give, until its next `setSpecies` (a switch
      // out). Where the write was asked about per candidate (`askWrites`,
      // `transformInto`), `deps` says what the stat depends on now; any other
      // write leaves it `unmapped`, and whatever reads it is set aside. Writes
      // are watched rather than values compared: an average that happens to
      // equal the old value still stops depending on the spread.
      rec.deps = {};
      rec.unmapped = new Set();
      // Whose Stat Points a written stat was moved by, read or not: the other
      // Pokemon a search may have to move to change what reads it. `hpLent`
      // keeps the same for HP - recoil, drain, Wish, Pain Split, a Substitute
      // Shed Tail made - across switches, which reset stored stats, not HP.
      rec.lent = {};
      rec.hpLent = new Set();
      rec.coupled = new Set();
      // Every other Pokemon whose Stat Points a hit read together with this
      // one's: whom narrowing this one can narrow, through a hit.
      rec.partners = new Set();
      rec.hitPartners = new Set();
      rec.damagedBy = new Set();
      let settingSpecies = 0;
      pokemon.storedStats = new Proxy(pokemon.storedStats, {
        set(target, key, value) {
          target[key] = value;
          if (!state.dry && !settingSpecies) {
            if (writes) writes.push([rec, key]);
            else rec.unmapped.add(key);
          }
          return true;
        },
      });
      const setSpecies = pokemon.setSpecies;
      override(pokemon, 'setSpecies', function (...args) {
        settingSpecies++;
        try {
          return setSpecies.apply(this, args);
        } finally {
          settingSpecies--;
          if (!state.dry && !args[2]) {
            rec.deps = {};
            rec.unmapped.clear();
            rec.lent = {};
          }
        }
      });
      const gotAttacked = pokemon.gotAttacked;
      override(pokemon, 'gotAttacked', function (move, damage, source) {
        try {
          return gotAttacked.call(this, move, damage, source);
        } finally {
          if (!state.dry && !state.ended && typeof damage === 'number' && source && !this.isAlly(source)) {
            const entry = this.attackedBy.at(-1);
            const src = byPokemon.get(source);
            const id = toID(move);
            const hits = src?.moveHits && toID(src.moveHits.move) === id
              ? src.moveHits.all.filter(x => x.victim === rec)
              : null;
            if (entry) attackOf.set(entry, hits?.length === 1 ? hits[0].change : null);
          }
        }
      });
    }
  }
  const byId = new Map(recs.map(rec => [rec.id, rec]));
  const { narrowVia, sourceMaskOf } = sourceProjection(byId, initChain);
  const lendHp = (a, b) => {
    if (!a || !b || a === b) return;
    if (!b.kn.known) a.hpLent.add(b.id);
    if (!a.kn.known) b.hpLent.add(a.id);
  };

  /**
   * What one stored stat of a Pokemon is, as a function of at most two
   * candidate values: `{ owner, stat, at(v) }` for one, `{ owner: null,
   * deps: [d1, d2], at(v1, v2) }` for a pair, `CONSTANT` when it is the same
   * whatever the spread - a known Pokemon's, or one copied from it - or null
   * when nothing of that shape says.
   */
  const CONSTANT = { owner: null };
  function depOf(rec, stat) {
    if (rec.unmapped.has(stat)) return null;
    if (rec.deps[stat]) return rec.deps[stat];
    if (rec.kn.known) return CONSTANT;
    if (stat !== 'hp' && rec.unpinned) { rec.needsNaturePass = true; return null; }
    readNature(rec, NATURE_STATS[stat] || 0);
    // The forme it is now: a copy Transform kept stays what it was when
    // copied after the original Mega Evolves or changes forme.
    const forme = rec.pokemon.species;
    return { owner: rec, stat, own: rec.ownStat(stat, forme), at: v => rec.stat(stat, v, forme) };
  }
  const depVars = dep => (dep.deps || (dep.owner ? [dep] : []));
  const ownValue = dep => investments(dep.owner.pokemon.set)[dep.stat];
  const ownAt = dep => (dep.own !== undefined ? dep.own : dep.deps ? dep.at(ownValue(dep.deps[0]), ownValue(dep.deps[1])) : dep.at(ownValue(dep)));
  const damageStats = new Map();
  // A nature subpass names the Pokemon whose nature it fixed: it reads across
  // the others' natures only the hits that read a stat of that one, since no
  // other hit can narrow it.
  // An equipment pass asks for the stat support of its holder, or of
  // every holder when the whole team is being settled.
  const projectNature = natureHits?.project;
  // In doubles the class can also bear on a partner's hits. Read
  // those rows too, even when only the holder keeps the projection.
  const natureFocus = typeof natureHits === 'string' ? natureHits :
    battle.gameType === 'singles' && typeof projectNature === 'string' ? projectNature : null;
  function damageDep(rec, stat) {
    const dep = depOf(rec, stat);
    if (dep || !natureHits || rec.unmapped.has(stat) || (!FLAT.includes(stat) && !KEY_DIM[stat])) return dep;
    const forme = rec.pokemon.species;
    return {
      owner: rec, stat, forme,
      variants(v) {
        const key = `${rec.id}|${forme.id}|${stat}`;
        let rows = damageStats.get(key);
        if (!rows) {
          rows = Array.from({ length: SPAN }, () => new Set());
          for (const [nature, sub] of rec.kn.natures) {
            if (ev) {
              const allowed = sub.inputs[stat];
              for (let v = 0; v < SPAN; v++) if (!allowed || allowed[v]) rows[0].add(rec.statFor(nature, stat, v, forme));
              continue;
            }
            if (!sub.keys.includes(1) || FLAT.some(s => !sub.dom[s].includes(1))) continue;
            // Project the nature's own domain onto this axis. Forgetting its
            // ties to other axes can only add possible damage.
            let values = sub.dom[stat];
            if (!values) {
              values = new Uint8Array(SPAN);
              let remaining = SPAN;
              for (let k = 0; k < KEYS && remaining; k++) {
                if (!sub.keys[k]) continue;
                const sp = KEY_DIM[stat][k];
                if (!values[sp]) { values[sp] = 1; remaining--; }
              }
            }
            for (const sp of aliveOf(values)) rows[sp].add(rec.statFor(nature, stat, sp, forme));
          }
          damageStats.set(key, rows);
        }
        return rows[v];
      },
    };
  }
  /** Whether a stored stat is still the one the Pokemon's own Stat Points give. */
  const plain = (rec, stat) => !rec.unmapped.has(stat) && !rec.deps[stat];
  // A Pokemon by the species it is, not one it has transformed into.
  const label = rec => rec.pokemon.baseSpecies.name;
  // The same, marked with whose it is, inside a description: `result` turns
  // the marks into each name's place in the text and its Pokemon's id.
  const named = rec => `${MARK}${rec.id}${MARK_END}${label(rec)}`;
  // What an event did to one Pokemon: the spread count before and after, each
  // stat's range after, which of those ranges it moved, and - where it read
  // HP, Defence and Special Defence together - which HP goes with which
  // Defence and which Special Defence after it.
  // The next event often sees exactly the last event's result. The
  // chain can change HP without changing any spread. Compare the actual
  // keys, flat domains and tie tables, which can all change in place.
  // Keep only the most recent measurement per Pokémon, within this pass.
  const measurements = new Map();
  const sameNumbers = (a, b) => {
    if (!a || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  const recordFor = rec => record && (!natureOf || rec.id === natureOf);
  const measure = rec => {
    const spent = rec.kn.spent;
    const saved = measurements.get(rec);
    const chain = rec.chain;
    const isKC = !chain || chain instanceof KeyChain;
    const chainVer = chain instanceof KeyChain ? chain._ver : 0;
    const sameMeta = Boolean(saved && isKC && saved.spent === spent && saved.tieVer === rec.tieVer
      && FLAT.every(s => sameNumbers(saved.flat[s], rec.flat[s])));
    const fastHit = Boolean(sameMeta && saved.chain === chain && saved.chainVer === chainVer && saved.knKeys === rec.knKeys);
    if (fastHit && !VERIFY_ROWS) return saved.result;
    const keys = chain instanceof KeyChain ? chain.toKeys() :
      chain ? [...chain.keys()] : rec.knKeys.slice();
    const reusable = fastHit || Boolean(sameMeta && sameNumbers(saved.keys, keys));
    if (reusable && !VERIFY_ROWS) {
      saved.chain = chain;
      saved.chainVer = chainVer;
      saved.knKeys = rec.knKeys;
      return saved.result;
    }
    const { values, grids } = valuesOf(keys, rec.flat, spent, rec.ties);
    const count = spreadCount(keys, rec.flat, rec.ties);
    const result = { count: spent ? count.spent : count.total, keyCount: keys.length,
      stats: rangesOfValues(values), grids, real: holdsReal(rec) };
    if (reusable && JSON.stringify(saved.result) !== JSON.stringify(result)) {
      throw new Error(`VERIFY_ROWS different measurements of ${rec.id}`);
    }
    if (isKC) {
      measurements.set(rec, {
        chain, chainVer, knKeys: rec.knKeys, keys, spent, tieVer: rec.tieVer, result,
        flat: Object.fromEntries(FLAT.map(s => [s, rec.flat[s].slice()])),
      });
    }
    return result;
  };
  // Whether a Pokemon's real spread, where a grader gave it (`truth`), is
  // still among what the pass keeps for it - ties aside. Only ever reported.
  const holdsReal = (rec) => {
    const t = truth?.[rec.id];
    if (!t) return null;
    const k = (t.hp * SPAN + t.def) * SPAN + t.spd;
    return (rec.chain ? rec.chain.has(k) : rec.knKeys.includes(k)) && ['atk', 'spa', 'spe'].every(x => !!rec.flat[x][t[x]]);
  };
  // A diagnosis (`ENCOREABLE_HIDDEN_DEBUG` with a grader's `truth`): where in
  // the pass a real spread was first lost, told on stderr.
  const realHeld = new Map();
  state.watchReal = (where) => {
    if (!HIDDEN_DEBUG || !truth) return;
    for (const rec of recs) {
      const held = holdsReal(rec);
      if (held === null) continue;
      if (realHeld.get(rec) !== false && !held) {
        const t = truth[rec.id];
        const lost = ['atk', 'spa', 'spe'].filter(x => !rec.flat[x][t[x]]);
        process.stderr.write(`[real lost] ${rec.id} ${lost.join(',') || 'chain'} at ${where}, line ${battle.log.length}, turn ${battle.turn}: ${String(new Error().stack).split('\n').slice(2, 8).map(x => x.trim().replace(/^at /, '')).join(' < ')}\n`);
      }
      realHeld.set(rec, held);
    }
  };
  const sameRange = (a, b) => (a === null ? b === null : b !== null && a.min === b.min && a.max === b.max);
  const sameGrid = (a, b) => a.every((v, i) => v === b[i]);
  function cutOf(rec, before) {
    if (!before) return null;
    const after = measure(rec);
    if (after === before || after.count === before.count) return null;
    const paired = after.keyCount !== before.keyCount
      && (!sameGrid(after.grids.def, before.grids.def) || !sameGrid(after.grids.spd, before.grids.spd));
    return {
      id: rec.id,
      pokemon: label(rec),
      before: before.count,
      after: after.count,
      stats: after.stats,
      narrowed: STAT_IDS.filter(s => !sameRange(before.stats[s], after.stats[s])),
      ...(before.real && !after.real ? { lostReal: true } : {}),
      ...(paired ? { grids: { def: packBits(after.grids.def), spd: packBits(after.grids.spd) } } : {}),
    };
  }

  function initChain(rec) {
    if (traceable && !rec._traceInited) {
      rec._traceInited = true;
      traceSteps.push({ kind: 'init', recIdx: rec._idx });
    }
    // Keys on one HP Stat Point share one group and one list: nothing writes a
    // chain's lists in place, and a step that sees the same list gives the same answer.
    const knKeys = rec.knKeys;
    splitCounts.fill(0);
    for (let i = 0; i < knKeys.length; i++) splitCounts[KEY_HP[knKeys[i]]]++;
    let off = 0;
    for (let h = 0; h < SPAN; h++) { splitOffsets[h] = off; splitCursor[h] = off; off += splitCounts[h]; }
    splitOffsets[SPAN] = off;
    for (let i = 0; i < knKeys.length; i++) {
      const k = knKeys[i];
      splitBuf[splitCursor[KEY_HP[k]]++] = k;
    }
    const groups = [];
    const byMax = new Map();
    for (let hp = 0; hp < SPAN; hp++) {
      const start = splitOffsets[hp];
      const end = splitOffsets[hp + 1];
      if (start === end) continue;
      const M = rec.hpTable[hp];
      let val = byMax.get(M);
      if (!val) { val = [M]; byMax.set(M, val); }
      groups.push({ hp, def: -1, spd: -1, val, keys: splitBuf.slice(start, end), parent: null, parentChainId: 0 });
    }
    rec.chain = new KeyChain(groups);
  }

  /** The HP values behind one printed display, read off the simulator's `getHealth`. */
  function interval(rec, M, token) {
    return pureMemo(`show|${rec.exact ? 'x' : 's'}|${M}|${token}`, () => {
      const want = hpRank(token, rec.exact);
      if (!want || (rec.exact && want.max !== null && want.max !== M)) return null;
      const p = rec.pokemon;
      const saved = [p.hp, p.maxhp];
      const rankAt = (h) => {
        p.hp = h;
        p.maxhp = M;
        const shown = p.getHealth();
        return hpRank(String(rec.exact ? shown.secret : shown.shared).split(' ')[0], rec.exact)?.rank ?? -1;
      };
      try {
        let lo = 0;
        let hi = M;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (rankAt(mid) < want.rank) lo = mid + 1; else hi = mid; }
        const first = lo;
        hi = M;
        while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (rankAt(mid) > want.rank) hi = mid - 1; else lo = mid; }
        return rankAt(first) === want.rank ? [first, lo] : null;
      } finally {
        [p.hp, p.maxhp] = saved;
      }
    });
  }

  // ------------------------------------------------------------ dry runs

  /**
   * Run `fn` dry on damage roll `roll`. Any other die it throws takes the face
   * the real calculation's die with the same range took (`draws`), so a chance
   * inside the calculation - Fickle Beam doubling its power - lands as it did.
   */
  function withRoll(roll, fn, draws = null) {
    const random = (m, n) => m === ROLLS && n === undefined ? roll : (n === undefined ? 0 : m);
    const undo = override(battle, 'random', trainingRoll ? (m, n) => {
      trainingRoll(inRandomizer && m === ROLLS && n === undefined);
      return random(m, n);
    } : random);
    const prevDry = st.dry;
    st.dry = { roll, draws: draws ? draws.map(d => ({ ...d, used: false })) : null };
    try { return fn(); } finally { st.dry = prevDry; undo(); }
  }

  function patchAll(patches, series = null) {
    // The ordinary damage grid patches the same two Pokemon from
    // guarded's one snapshot. If only stored stats vary, each row can
    // use the first row's undo, including for any incidental HP writes.
    if (series?.undoStats) {
      for (const { pokemon, stats } of patches) {
        for (const s in stats) if (Object.hasOwn(stats, s)) pokemon.storedStats[s] = stats[s];
      }
      return series.undoStats;
    }
    const undo = [];
    for (const { pokemon, stats, hp, maxhp, set } of patches) {
      const savedSet = pokemon.set;
      const hasEvs = maxhp !== undefined && savedSet?.evs && typeof savedSet.evs.hp === 'number';
      const saved = {
        stored: { ...pokemon.storedStats }, hp: pokemon.hp, maxhp: pokemon.maxhp, baseMaxhp: pokemon.baseMaxhp,
        hpEv: hasEvs ? savedSet.evs.hp : null,
      };
      if (set !== undefined) pokemon.set = set;
      if (stats) for (const s in stats) if (Object.hasOwn(stats, s)) pokemon.storedStats[s] = stats[s];
      if (maxhp !== undefined) {
        if (hasEvs) savedSet.evs.hp = saved.hpEv + maxhp - saved.baseMaxhp;
        pokemon.maxhp = maxhp;
        pokemon.baseMaxhp = maxhp;
      }
      if (hp !== undefined) pokemon.hp = hp;
      undo.push(() => {
        if (set !== undefined) pokemon.set = savedSet;
        Object.assign(pokemon.storedStats, saved.stored);
        pokemon.hp = saved.hp;
        pokemon.maxhp = saved.maxhp;
        pokemon.baseMaxhp = saved.baseMaxhp;
        if (hasEvs) savedSet.evs.hp = saved.hpEv;
      });
    }
    const restore = () => { for (let i = undo.length - 1; i >= 0; i--) undo[i](); };
    // A row that patched nothing has nothing to hand back for the next one, and
    // the snapshot does not cover a Pokemon off the field (Future Sight's user).
    if (series && patches.length) series.undoStats = restore;
    return restore;
  }

  // ------------------------------------------- items and abilities unshown
  // With a closed sheet (`hidden`), an inferred Pokemon could hold any item,
  // or have any ability, that no probe ruled out where the log never showed
  // one. The rebuild runs on one of them. A hit is read under every one that
  // could have changed it, and keeps what any of them allows. A dry question
  // that cannot account for another answer invalidates the proof that asked it.
  //
  // Which could have changed a dry run is the simulator's own answer: every
  // handler it looked up on a Pokemon during the run (`getCallback`), by name.
  // An item or ability with none of those handlers was never asked, and
  // leaves the run as no item or no ability would. One whose handler reads a
  // state it builds up as the battle goes, or that adds a condition with such
  // a handler, cannot be asked dry: its state here would be a fresh one.
  const hiddenSlots = [];
  // An entry creates a new itemState even when the item never changed.
  // Stop attributing an order to the initial item after any real write.
  const changedItems = new WeakSet();
  for (const rec of recs) {
    const h = hidden?.[rec.id];
    if (!h) continue;
    const p = rec.pokemon;
    if (h.items?.length > 1) {
      hiddenSlots.push({ rec, kind: 'item', ids: [...new Set(h.items.map(x => toID(x)))], setRaw: p.set.item, setId: toID(p.set.item) });
    }
    if (h.abilities?.length > 1) {
      hiddenSlots.push({ rec, kind: 'ability', ids: [...new Set(h.abilities.map(x => toID(x)))], setRaw: p.set.ability, setId: toID(p.set.ability), bySpecies: new Map() });
    }
  }
  // The slots that can bear on a run right now: an active Pokemon's, while it
  // still holds the item it began with, and has the ability its set gives it
  // in a forme that could have another (a Mega Evolution has one, fixed).
  // A Pokemon whose ability moved to it (Transform, or any ability the
  // simulator set other than by a forme change: Trace, Skill Swap, Role Play)
  // holds whatever the Pokemon it came from held, even when the rebuild moved
  // the same name (ally Skill Swap shows neither): one of the abilities of
  // every Pokemon whose set has that name under the rebuild, its own too.
  const MOVED = Symbol('ability moved here');
  const moved = p => p.transformed || !!p.abilityState?.[MOVED];
  const liveSlots = (includeInactive = false) => {
    ownReads++;
    try { return liveSlotsNow(includeInactive); } finally { ownReads--; }
  };
  const liveSlotsNow = includeInactive => {
    const out = [];
    for (let i = 0; i < hiddenSlots.length; i++) {
      const slot = hiddenSlots[i];
      const p = slot.rec.pokemon;
      if (!includeInactive && (!p.isActive || p.fainted)) continue;
      if (slot.kind === 'item') {
        const curItem = p.item || '';
        const setId = p.set.item === slot.setRaw ? slot.setId : toID(p.set.item);
        if (curItem === setId || toID(curItem) === setId) out.push(slot);
        continue;
      }
      if (moved(p)) continue;
      const curAbil = p.ability || '';
      const setId = p.set.ability === slot.setRaw ? slot.setId : toID(p.set.ability);
      if (curAbil !== setId && toID(curAbil) !== setId) continue;
      const sp = p.species;
      let filtered = slot.bySpecies.get(sp);
      if (filtered === undefined) {
        const now = new Set(Object.values(sp.abilities || {}).map(a => toID(a)));
        const ids = slot.ids.filter(a => now.has(a));
        filtered = ids.length > 1 ? { rec: slot.rec, kind: 'ability', ids } : null;
        slot.bySpecies.set(sp, filtered);
      }
      if (filtered) out.push(filtered);
    }
    const sides = battle.sides;
    for (let si = 0; si < sides.length; si++) {
      const side = sides[si];
      const active = side.active;
      for (let ai = 0; ai < active.length; ai++) {
        const p = active[ai];
        if (!p || p.fainted || !moved(p)) continue;
        const pAbil = toID(p.ability);
        const ids = new Set();
        for (let i = 0; i < hiddenSlots.length; i++) {
          const slot = hiddenSlots[i];
          if (slot.kind === 'ability' && slot.setId === pAbil) {
            for (let j = 0; j < slot.ids.length; j++) ids.add(slot.ids[j]);
          }
        }
        if (ids.size > 1) out.push({ rec: byPokemon.get(p) || { pokemon: p, id: `${side.id}: ${p.name}` }, kind: 'ability', ids: [...ids] });
      }
    }
    return out;
  };
  // What each run looked up: per Pokemon, the handler names asked of it.
  let lookups = null;
  let checkingTypes = null, finding = null, checkingEntry = false;
  // The same, in the real battle, while a move is used up to its first damage
  // calculation (`useMove`): what readied the move - its type, its flags, its
  // hits - which a hit's dry rows, starting from the readied move, never ask.
  let prepLooked = null;
  // The handler a recorded name resolves to on an effect, as the simulator
  // resolves it (`onSwitchIn` is an item's or ability's `onStart`).
  let resolveCallback = (p, effect, name) => effect[name];
  const singleEvent = battle.singleEvent;
  const lookupsNow = () => lookups || (prepLooked && !prepLooked.frozen && !state.dry ? prepLooked.names : null);
  if (hiddenSlots.length) {
    // The simulator's own look-ups of a handler or a name, each recorded as
    // what it asked: the item or ability it read on the way is not a read of
    // its own. Any other read (Acrobatics' `pokemon.item`, Iron Ball in
    // `isGrounded`, `getItem()` in a move) could tell any two apart: `#item:*`.
    // Track each active Pokemon's consecutive move streak since switch-in so
    // onStart-installed move-counting volatiles (like Metronome) can be seeded
    // across every reachable state through Showdown's own TryMove callback.
    const stayMoves = new WeakMap();
    const batonSides = new WeakSet();
    const origSwitchIn = actions.switchIn;
    if (typeof origSwitchIn === 'function') {
      actions.switchIn = function (pokemon, pos, sourceEffect = null, isDrag) {
        if (!state.dry && pokemon) {
          if (sourceEffect?.id === 'batonpass' || sourceEffect?.self?.volatileStatus === 'batonpass') {
            batonSides.add(pokemon.side);
          }
          if (batonSides.has(pokemon.side)) {
            stayMoves.set(pokemon, { lastMove: '', streak: 5, turns: 5, uncertain: true });
          } else {
            stayMoves.delete(pokemon);
          }
        }
        return origSwitchIn.call(this, pokemon, pos, sourceEffect, isDrag);
      };
    }
    let dispatching = 0;
    let checkingIgnore = false;
    // A read made by this program's own code (a snapshot, a slot's id) is
    // bookkeeping, told by where it was made; one that cannot be placed counts.
    const readHere = (getter, holder) => {
      if (holder && (checkingTypes || checkingEntry) && groundingItemReads && holder.isGrounded === Pokemon.prototype.isGrounded &&
          readBy(getter, holder.isGrounded, 1)) {
        for (const key of groundingItemReads) asked(holder, key);
        count('EV prepared grounding reads');
        return true;
      }
      if (!OWN_DIR || typeof Error.captureStackTrace !== 'function') return false;
      const limit = Error.stackTraceLimit;
      const at = {};
      Error.stackTraceLimit = 1;
      try { Error.captureStackTrace(at, getter); } finally { Error.stackTraceLimit = limit; }
      const frame = typeof at.stack === 'string' ? at.stack.split('\n')[1] || '' : '';
      return OWN_DIR.some(dir => frame.includes(dir));
    };
    const dispatch0 = fn => function () {
      dispatching++;
      try { return fn.call(this); } finally { dispatching--; }
    };
    const dispatch3 = fn => function (a, b, c) {
      dispatching++;
      try { return fn.call(this, a, b, c); } finally { dispatching--; }
    };
    battle.findPokemonEventHandlers = dispatch3(battle.findPokemonEventHandlers);
    battle.findEventHandlers = dispatch3(battle.findEventHandlers);
    const rawGetCallback = battle.getCallback;
    resolveCallback = (p, effect, name) => rawGetCallback.call(battle, p, effect, name);
    const askedOf = (target, callbackName) => {
      if (checkingTypes && callbackName !== finding) checkingTypes.get(callbackName)?.add(null);
      if (!state.dry && !prepLooked && callbackName === 'onTryMove' && target && typeof target === 'object') {
        const cur = stayMoves.get(target);
        stayMoves.set(target, { lastMove: '', streak: 5, turns: (cur?.turns || 0) + 1, uncertain: true });
      }
      const into = lookupsNow();
      if (into && target && typeof target === 'object') {
        let names = into.get(target);
        if (!names) into.set(target, names = new Set());
        names.add(callbackName);
      }
    };
    misses.asked = askedOf;
    battle.getCallback = function (target, effect, callbackName) {
      askedOf(target, callbackName);
      dispatching++;
      try { return rawGetCallback.call(this, target, effect, callbackName); } finally { dispatching--; }
    };
    battle.singleEvent = function (eventid, effect, effectState, target, source, sourceEffect, relayVar, customCallback) {
      const into = lookupsNow();
      if (into && target && typeof target === 'object' && (effect?.effectType === 'Item' || effect?.effectType === 'Ability')) {
        let names = into.get(target);
        if (!names) into.set(target, names = new Set());
        checkingTypes?.get(`on${eventid}`)?.add(null);
        names.add(`on${eventid}`);
      }
      return singleEvent.call(this, eventid, effect, effectState, target, source, sourceEffect, relayVar, customCallback);
    };
    // A check of an item or ability by name (`hasItem`, `hasAbility`, Klutz
    // in `ignoringItem`) asks no handler: it is recorded as one, `#item:<id>`.
    // `ignoringAbility` asks whether any active Pokemon holds Neutralizing
    // Gas, and the asker's own ability only once something could suppress it.
    const asked = (p, name) => {
      const into = lookupsNow();
      if (!into || !p || typeof p !== 'object') return;
      let names = into.get(p);
      if (!names) into.set(p, names = new Set());
      names.add(name);
    };
    for (const side of battle.sides) {
      for (const p of side.pokemon) {
        for (const [prop, kind] of [['item', 'item'], ['ability', 'ability']]) {
          const desc = Object.getOwnPropertyDescriptor(p, prop);
          if (!desc || !('value' in desc)) continue;
          let cur = desc.value;
          const wild = `#${kind}:*`;
          Object.defineProperty(p, prop, {
            configurable: true, enumerable: desc.enumerable,
            get: function get() {
              if (!dispatching && !ownReads) {
                const into = lookupsNow();
                if (into && !into.get(this)?.has(wild) && !readHere(get, kind === 'item' && this)) asked(this, wild);
              }
              return cur;
            },
            set(v) {
              if (kind === 'item' && !state.dry && !ownReads && !hiddenSafe) changedItems.add(p);
              cur = v;
            },
          });
        }
        p.ignoringItem = dispatch0(p.ignoringItem);
        for (const [method, kind] of [['hasItem', 'item'], ['hasAbility', 'ability']]) {
          const orig = p[method];
          const prefixTag = `#${kind}:`;
          p[method] = function (what) {
            if (typeof what === 'string') {
              asked(this, prefixTag + toID(what));
            } else if (Array.isArray(what)) {
              for (let i = 0; i < what.length; i++) asked(this, prefixTag + toID(what[i]));
            } else {
              asked(this, prefixTag + toID(what));
            }
            dispatching++;
            try { return orig.call(this, what); } finally { dispatching--; }
          };
        }
        const ignoringAbility = p.ignoringAbility;
        p.ignoringAbility = function (...args) {
          const watching = lookupsNow() && this.isActive;
          let own = false;
          if (watching) {
            const active = battle.getAllActive();
            for (const q of active) asked(q, '#ability:neutralizinggas');
            own = !!(this.transformed || this.volatiles['gastroacid'] || active.some(q => ownReadAbility(q) === 'neutralizinggas'));
            if (own) asked(this, '#ability:*');
          }
          dispatching++;
          try {
            const out = ignoringAbility.apply(this, args);
            // `--verify hidden`: the reads recorded here are this program's
            // reading of the simulator's; asked again under every ability
            // they leave out, it must answer alike, or a pin moved them.
            // Every active Pokemon's hidden ability is asked, also one an
            // assignment in force already moved off its set's (`liveSlots`
            // passes those by).
            if (watching && verifyHidden() && !checkingIgnore) {
              checkingIgnore = true;
              try {
                const active = hiddenSlots.filter(s => s.rec.pokemon.isActive && !s.rec.pokemon.fainted);
                for (const slot of new Set([...active, ...liveSlots()])) {
                  if (slot.kind !== 'ability') continue;
                  for (const id of slot.ids) {
                    if (id === 'neutralizinggas' || (own && slot.rec.pokemon === this)) continue;
                    const again = withHidden([[slot, id]], () => ignoringAbility.apply(this, args));
                    if (again !== out) throw new Error(`ignoringAbility: ${slot.rec.id}'s ability ${id || 'none'} answers otherwise, and no read of it was recorded`);
                  }
                }
              } finally {
                checkingIgnore = false;
              }
            }
            return out;
          } finally {
            dispatching--;
          }
        };
        const setAbility = p.setAbility;
        p.setAbility = function (ability, source, sourceEffect, isFromFormeChange = false, isTransform = false) {
          const was = this.abilityState;
          const out = setAbility.call(this, ability, source, sourceEffect, isFromFormeChange, isTransform);
          if (!isFromFormeChange && this.abilityState !== was) this.abilityState[MOVED] = true;
          return out;
        };
      }
    }
    const weatherSuppressors = battle.dex.abilities.all().filter(a => a.suppressWeather).map(a => a.id);
    const suppressingWeather = battle.field.suppressingWeather;
    let checkingSuppress = false;
    battle.field.suppressingWeather = function (...args) {
      const watching = lookupsNow();
      if (watching) {
        for (const side of battle.sides) {
          for (const q of side.active) {
            if (!q || q.fainted) continue;
            for (const id of weatherSuppressors) asked(q, `#ability:${id}`);
            asked(q, '#ability:neutralizinggas');
          }
        }
      }
      dispatching++;
      try {
        const out = suppressingWeather.apply(this, args);
        if (watching && verifyHidden() && !checkingSuppress) {
          checkingSuppress = true;
          try {
            const active = hiddenSlots.filter(s => s.rec.pokemon.isActive && !s.rec.pokemon.fainted);
            for (const slot of new Set([...active, ...liveSlots()])) {
              if (slot.kind !== 'ability') continue;
              const cur = toID(slot.rec.pokemon.ability);
              if (cur === 'neutralizinggas' || battle.dex.abilities.get(cur).suppressWeather) continue;
              for (const id of slot.ids) {
                if (id === 'neutralizinggas' || battle.dex.abilities.get(id).suppressWeather) continue;
                const again = withHidden([[slot, id]], () => suppressingWeather.apply(this, args));
                if (again !== out) throw new Error(`suppressingWeather: ${slot.rec.id}'s ability ${id || 'none'} answers otherwise, and no read of it was recorded`);
              }
            }
          } finally {
            checkingSuppress = false;
          }
        }
        return out;
      } finally {
        dispatching--;
      }
    };
    const skillSwap = battle.skillSwap;
    battle.skillSwap = function (source, target) {
      const was = [source.abilityState, target.abilityState];
      const out = skillSwap.call(this, source, target);
      if (source.abilityState !== was[0]) source.abilityState[MOVED] = true;
      if (target.abilityState !== was[1]) target.abilityState[MOVED] = true;
      return out;
    };
    // Keep an isolated pass/fail question apart from callbacks that
    // prepared the move itself. Record which listeners Showdown consulted
    // in the actual step. A second lookup outside that step still counts.
    // The damage rows and the Damage event make their own inquiries
    // on every impact, including later hits on the same target.
    if (natureHits && !readTraining) {
      for (const [step, name] of [
        ['hitStepTryHitEvent', 'onTryHit'],
        ['hitStepTypeImmunity', 'onNegateImmunity'],
        ['hitStepAccuracy', 'onModifyAccuracy'],
      ]) {
        const run = actions[step];
        actions[step] = function (targets, source, move) {
          const prep = prepLooked;
          if (!prep?.start || prep.frozen || state.dry || move.smartTarget ||
              !byPokemon.get(source)?.kn.known) return run.apply(this, arguments);
          // Keep the ordinary preparation replay for a single impact
          // when every assignment fits its search. It also reads Damage
          // over the possible HP starts. Stat Point classes already have
          // their own preparation budget for a single target.
          if (!move.spreadHit && (!ev || !move.multihit &&
              prep.slots.reduce((n, slot) => n * slot.ids.length, 1) <= PREPARED_ASSIGNMENTS)) {
            return run.apply(this, arguments);
          }
          const names = prep.names;
          prep.names = new Map();
          const find = battle.findEventHandlers;
          const test = { move, types: new Set(), flags: new Set() };
          const observe = () => {
            test.types.add(move.type);
            for (const flag in move.flags) if (move.flags[flag]) test.flags.add(flag);
          };
          let isolated = true, found = false;
          const restore = override(battle, 'findEventHandlers', function (...args) {
            const handlers = find.apply(this, args);
            if (name !== 'onTryHit') {
              if (handlers.length) isolated = false;
            } else if (found && args[1] === 'TryHit') {
              isolated = false;
            } else if (args[1] === 'TryHit' && Array.isArray(args[0])) {
              if (args[0] !== targets || args[2] !== source) isolated = false;
              found = true;
              // Showdown sorts TryHit left to right, independently of
              // Speed. A listener inserted anywhere in
              // its ordered list must see its guard fail, even between
              // two callbacks which change the move and change it back.
              for (const handler of handlers) {
                const callback = handler.callback;
                if (typeof callback !== 'function') continue;
                handler.callback = function (...params) {
                  observe();
                  try { return callback.apply(this, params); } finally { observe(); }
                };
              }
            }
            return handlers;
          });
          let results;
          try {
            observe();
            results = run.apply(this, arguments);
            return results;
          } finally {
            restore();
            observe();
            // The other two steps may change which targets are hit.
            // Only a successful test of every target can be discounted.
            isolated &&= name === 'onTryHit' ? found :
              results?.length === targets.length && results.every(v => v === true);
            for (const [p, seen] of prep.names) {
              if (!names.has(p)) names.set(p, new Set());
              for (const key of seen) {
                if (isolated && key === name && targets.includes(p)) {
                  prep.tests ||= new Map();
                  if (!prep.tests.has(p)) prep.tests.set(p, new Map());
                  const tests = prep.tests.get(p);
                  if (!tests.has(name)) {
                    tests.set(name, test);
                    continue;
                  }
                }
                names.get(p).add(key);
              }
            }
            prep.names = names;
          }
        };
      }
    }
    const useMove = actions.useMove;
    actions.useMove = function (move, pokemon, options) {
      if (state.dry) return useMove.call(this, move, pokemon, options);
      const outer = prepLooked;
      const moveObj = battle.dex.moves.get(move);
      const moveId = moveObj.id;
      const stay = stayMoves.get(pokemon);
      let moveStreak = changedItems.has(pokemon) || batonSides.has(pokemon.side) ? 5
        : !stay ? 0
          : stay.uncertain ? Math.min(5, Math.max(1, stay.turns))
            : stay.lastMove === moveId ? Math.min(5, stay.streak) : 0;
      if (pokemon.volatiles?.twoturnmove) moveStreak = Math.max(moveStreak, 1);
      const prep = { names: new Map(), frozen: false, hits: 0, spreads: 0, moveStreak };
      if (readTraining && !outer) prep.trainingSlots = liveSlots();
      if (hiddenSlots.length) prep.unshown = liveSlots();
      prepLooked = prep;
      try {
        const probe = prep.trainingSlots?.length && (byPokemon.get(pokemon)?.kn.known ||
          (training?.fixedDamage && moveObj.damage) ||
          (training?.preparedPair && prep.trainingSlots.every(s => s.kind === 'ability')) ||
          recs.some(rec => rec.kn.known && rec.exact && rec.pokemon.isActive));
        const focusActive = !activeFocus || battle.sides.some(s => s.active.some(p => p && activeFocus.has(byPokemon.get(p)?.id)));
        const slots = (natureHits || probe) && !outer && focusActive && moveObj.category !== 'Status' ? liveSlots() : [];
        if (!slots.length) return useMove.call(this, move, pokemon, options);
        const pokemonInBattle = battle.sides.flatMap(side => side.pokemon);
        const start = snapshot(battle, pokemonInBattle);
        const arg = typeof move === 'object' && !Object.isFrozen(move) ? cloneMove(move) : move;
        const run = () => useMove.call(this, typeof arg === 'object' && !Object.isFrozen(arg) ? cloneMove(arg) : arg, pokemon, options);
        const live = () => useMove.call(this, move, pokemon, options);
        withDice(st, () => {
          prep.start = start;
          prep.pokemon = pokemonInBattle;
          prep.run = run;
          prep.slots = slots;
          prep.logAt = battle.log.length;
          const trace = st.trace;
          const at = trace.length;
          prep.dice = () => trace.slice(at);
          prep.result = live();
        });
        return prep.result;
      } finally {
        prepLooked = outer;
        const cur = stayMoves.get(pokemon);
        if (outer || moveObj.callsMove) {
          stayMoves.set(pokemon, { lastMove: '', streak: 5, turns: (cur?.turns || 0) + 1, uncertain: true });
        } else if (cur && !cur.uncertain && cur.lastMove === moveId) {
          cur.streak++;
          cur.turns++;
        } else if (cur?.uncertain) {
          cur.turns++;
        } else {
          stayMoves.set(pokemon, { lastMove: moveId, streak: 1, turns: (cur?.turns || 0) + 1, uncertain: false });
        }
      }
    };
  }
  const itemUserMatches = (item, pokemon) => {
    if (!item?.itemUser?.length || !pokemon || pokemon.transformed) return true;
    const sp = pokemon.species, bsp = pokemon.baseSpecies;
    const nums = new Set([sp?.num, bsp?.num].filter(n => n != null));
    const names = new Set([sp?.name, sp?.baseSpecies, bsp?.name, bsp?.baseSpecies].filter(Boolean).map(toID));
    for (const u of item.itemUser) {
      const us = battle.dex.species.get(u);
      if (names.has(toID(u)) || (us.exists && (nums.has(us.num) || names.has(toID(us.baseSpecies))))) return true;
    }
    return false;
  };
  // Read only the fields that the pinned callbacks actually test.
  // An unrecognized callback keeps its own assignment.
  const testsByEvent = getDexInfoTable(battle.dex, 'guards');
  function moveTests(name) {
    if (!testsByEvent.has(name)) {
      const guards = new Set();
      for (const item of battle.dex.items.all()) {
        const fn = item[name];
        const guard = typeof fn === 'function' && getFnMeta(fn).moveGuard;
        if (guard && (guard.field === 'flags' || guard.field === 'fields')) guards.add(guard);
      }
      testsByEvent.set(name, guards);
    }
    return testsByEvent.get(name);
  }
  // A listener can be inert even when consulted. Record every type
  // and category at the callback, and whether the critical ratio is read only
  // after fixing the observed result. A further listener can make
  // the order matter, even if the answer does not.
  const apart = (a, b) => battle.comparePriority({ ...a, speed: 0, effectOrder: 0 }, { ...b, speed: 0, effectOrder: 0 });
  function isolatedListeners(fn) {
    const run = battle.runEvent, find = battle.findEventHandlers;
    const types = new Map(['onSourceModifyDamage', 'onBasePower', 'onModifyCritRatio', 'onModifyMove', 'onModifyAtk', 'onModifySpA']
      .map(name => [name, new Set()]));
    const observe = (name, move) => {
      const seen = types.get(name);
      seen.add(move.type ?? null);
      // A word used for both a type and a category can only cause
      // an extra assignment. Keep the guard objects for field tests.
      seen.add(move.category ?? null);
      if (name !== 'onModifyMove' && name !== 'onBasePower') return;
      for (const guard of moveTests(name)) {
        if (guard.field === 'flags' ? !move.flags || move.flags[guard.value] : move[guard.value]) seen.add(guard);
      }
    };
    // Every intermediate move matters when the simulator can place
    // an item between two other listeners. Observe the temporary
    // callbacks on the event list only. The move's own callback can
    // be inserted later, so also read both edges of the whole event.
    function observeBetween(name, handlers, move) {
      for (const handler of handlers) {
        const callback = handler.callback;
        if (typeof callback !== 'function') continue;
        handler.callback = function (...args) {
          observe(name, move);
          try { return callback.apply(this, args); }
          finally { observe(name, move); }
        };
      }
    }
    let reading;
    checkingTypes = types;
    const restoreRun = override(battle, 'runEvent', function (event, target, source, move, amount, onEffect, fastExit) {
      const name = event === 'ModifyDamage' ? 'onSourceModifyDamage' : event === 'BasePower' ? 'onBasePower' :
        event === 'ModifyAtk' || event === 'ModifySpA' ? 'on' + event :
        event === 'ModifyMove' && amount === move ? 'onModifyMove' :
        event === 'ModifyCritRatio' && typeof move?.willCrit === 'boolean' ? 'onModifyCritRatio' : null;
      if (!name || fastExit || (event !== 'ModifyMove' && typeof amount !== 'number') || typeof move?.type !== 'string' || (onEffect && name !== 'onBasePower' && move['on' + event] !== undefined)) {
        return run.apply(this, arguments);
      }
      observe(name, move);
      const parent = reading;
      reading = { event, move, handlers: null };
      finding = name;
      let delivered;
      try {
        delivered = run.apply(this, arguments);
        return delivered;
      }
      finally {
        const { handlers } = reading;
        reading = parent;
        finding = null;
        // runEvent can prepend the move's own handler to the array
        // returned by findEventHandlers. Read the final list, never
        // just the ability and field effects that were found first.
        const seen = types.get(name);
        const defence = name === 'onSourceModifyDamage';
        // ModifyMove passes the move as the relay value too. Its
        // input and output cover both possible positions around a
        // single other callback only if it returned the same move.
        const relay = name === 'onModifyMove' && delivered === move && handlers?.length === 1;
        if (!handlers || (handlers.length && !defence && !relay && name !== 'onBasePower')) seen.add(null);
        else if (handlers.length && !seen.has(null)) {
          for (const h of handlers) {
            if (h.effectHolder === battle.field) continue;
            const kind = h.effect.effectType;
            if (h.effectHolder === target && (h.effect === move || kind === 'Ability' || (defence && kind === 'Item'))) continue;
            if (defence && h.effectHolder === source && kind === 'Ability') continue;
            seen.add(null);
          }
          // Reordering a tie could change which listener saw which
          // input. Demand separation even with equal holder Speeds.
          for (let i = 0; i < handlers.length; i++) {
            for (let j = 0; j < i; j++) if (!apart(handlers[i], handlers[j])) seen.add(null);
          }
          const prior = seen.listeners;
          if (!prior) seen.listeners = handlers;
          else if (prior.length !== handlers.length || prior.some((h, i) =>
            h.effectHolder !== handlers[i].effectHolder || battle.comparePriority(h, handlers[i]))) seen.add(null);
        }
        observe(name, move);
      }
    });
    const restoreFind = override(battle, 'findEventHandlers', function (...args) {
      const handlers = find.apply(this, args);
      if (finding) {
        if (reading.event === args[1]) {
          reading.handlers = handlers;
          if ((finding === 'onBasePower' && (handlers.length > 1 || reading.move.onBasePower !== undefined)) ||
              (finding === 'onSourceModifyDamage' && handlers.length > 1)) {
            observeBetween(finding, handlers, reading.move);
          }
        }
        finding = null;
      }
      return handlers;
    });
    try { return { ...recording(fn), types }; }
    finally {
      checkingTypes = null;
      restoreFind();
      restoreRun();
    }
  }
  const recording = (fn) => {
    const saved = lookups;
    const mine = new Map();
    lookups = mine;
    try { return { out: fn(), looked: mine }; } finally {
      lookups = saved;
      if (saved) for (const [p, names] of mine) { let s0 = saved.get(p); if (!s0) saved.set(p, s0 = new Set()); for (const n of names) s0.add(n); }
    }
  };
  const isPureBeforeMoveVeto = (c) => getCondMeta(c).pureBeforeMoveVeto;

  // An item whose volatile is created solely during the current hit
  // (`duration === 1` on `onSourceTryPrimaryHit`), solely on `onEat` (2 states:
  // absent or eaten), or solely on `onStart` with `onTryMove` counting moves in
  // the current stay (bounded by `moveStreak`, seeded through Showdown's own
  // `onStart` and `onTryMove`). Never borrow a counter from the provisional team.
  const freshVolatile = (slot, id, mode) => {
    const actor = mode?.source;
    if (!actor || slot.kind !== 'item' || slot.rec.pokemon !== actor || !id) return;
    const curItem = ownReadItem(actor);
    if (actor.volatiles[id] && curItem !== id) return;
    const { effect, conds, unknownCond } = infoOf(slot.kind, id);
    if (unknownCond || conds.length !== 1 || (actor.volatiles[conds[0].id] && curItem !== conds[0].id)) return;
    // The item's only handler can add this condition during this hit.
    // Replaying the whole move reaches that handler under the item.
    const primary = /^\s*onSourceTryPrimaryHit\s*\(\s*\w+\s*,\s*(\w+)\b[^)]*\)\s*\{[^{}]*\{\s*\1\.addVolatile\(\s*['"]([^'"]+)['"]\s*\)\s*;?\s*\}\s*\}$/;
    if (conds[0].duration === 1 && primary.exec(String(effect.onSourceTryPrimaryHit))?.[2] === conds[0].id &&
        Object.entries(effect).every(([k, v]) => k === 'onSourceTryPrimaryHit' || !k.startsWith('on') || v == null)) {
      return { event: null };
    }
    if (conds[0].id !== id) return;
    const attach = /^\s*on(?:Start|Eat)\s*\(\s*(\w+)\s*\)\s*\{\s*\1\.addVolatile\(\s*['"]([^'"]+)['"]\s*\)\s*;?\s*\}$/;
    const event = ['Start', 'Eat'].find(k => attach.exec(String(effect['on' + k]))?.[2] === id);
    if (!event || Object.entries(effect).some(([k, v]) =>
      k.startsWith('on') && k !== 'on' + event && v != null &&
      (event !== 'Eat' || k !== 'onResidual' || String(v).includes('addVolatile')))) return;
    const [condition] = conds;
    if (Object.keys(condition).some(k => k.startsWith('on') &&
      !['onStart', 'onTryMove', 'onTryMovePriority', 'onModifyDamage', 'onSourceAccuracy'].includes(k))) return;
    if (condition.onStart &&
        !/^\s*onStart\s*\([^)]*\)\s*\{(?:\s*this\.effectState\.\w+\s*=\s*(?:''|""|\d+|true|false)\s*;)+\s*\}$/.test(String(condition.onStart))) return;
    return { event, effect, maxRepeats: event === 'Start' ? (mode.moveStreak ?? 5) : 0 };
  };
  const dexItemInfo = getDexInfoTable(battle.dex, 'item');
  const dexAbilInfo = getDexInfoTable(battle.dex, 'ability');
  const infoOf = (kind, id) => {
    const table = kind === 'item' ? dexItemInfo : dexAbilInfo;
    return table.get(id) || getDexEffectInfo(battle.dex, kind, id);
  };
  // 0: never asked in the run; 1: asked, and asked again dry it answers as it
  // would have; 2: asked, and it would have answered from a state it builds up.
  const bearing = (slot, id, looked, mode = false, types, discount) => {
    const forPrepared = mode?.unannounced ? false : mode;
    const p = slot.rec.pokemon;
    const names = looked.get(p);
    if (!names || !id) return 0;
    const info = infoOf(slot.kind, id);
    let b = 0;
    if (names.has(info.hashKey) || names.has(slot.kind === 'item' ? '#item:*' : '#ability:*')) b = 1;
    const hNames = info.handlerNames;
    const scanHandlers = hNames.length <= names.size;
    const conds = info.conds;
    const checkName = (name) => {
      // A handler is any value the simulator would take for one: a function,
      // or a constant it uses as the answer (Stall's fractional priority).
      const fn = resolveCallback(p, info.effect, name);
      if (fn !== undefined && fn !== null) {
        const meta = typeof fn === 'function' ? getFnMeta(fn) : null;
        const seen = types?.get(name);
        if (slot.kind === 'item' && !conds.length && seen?.size && !seen.has(null)) {
          // A pure change to the ratio cannot change the result the
          // simulator was already given. A direct item lookup or any
          // other callback still brings this assignment into the table.
          if (name === 'onModifyCritRatio' && meta?.pureRatio) {
            discount?.add(id);
            count('EV isolated ratio listeners skipped');
            return 0;
          }
          const guard = meta?.moveGuard;
          const field = guard?.field === 'flags' || guard?.field === 'fields';
          const inactive = guard && (field ? moveTests(name).has(guard) && !seen.has(guard) : !seen.has(guard.value));
          if (inactive) {
            const others = seen.listeners;
            const item = others && battle.resolvePriority({ effect: info.effect, effectHolder: p }, name);
            const defence = others && name === 'onSourceModifyDamage';
            if (!others || others.every(h => (defence || h.effectHolder === battle.field ||
                (h.effectHolder === p && h.speed === item.speed)) && apart(h, item))) {
              if (name === 'onModifyMove' && others) count('EV inactive move relay listeners');
              if (defence) count('EV inactive defence listeners');
              else if (others?.length > 1) count('EV intermediate listener inputs');
              else if (others && (others[0].effectHolder === battle.field || others[0].effect.effectType === 'Move')) {
                count('EV isolated field or move listeners');
              }
              // Earlier generations can apply a type-specific item
              // at the stat event instead of the power event.
              const stat = name === 'onModifyAtk' || name === 'onModifySpA';
              if (stat) count('EV inactive stat listeners');
              if (stat || defence || guard.field !== 'type') discount?.add(id);
              if (field) count('EV inactive move fields');
              return 0;
            }
          }
        }
        if (slot.kind === 'item' && name !== 'onTakeItem' && !conds.length && info.effect.itemUser?.length &&
            !itemUserMatches(info.effect, p)) return 0;
        if (forPrepared && name === 'onModifyMove' && meta?.pureLockCond && isPureBeforeMoveVeto(battle.dex.conditions.get(meta.pureLockCond))) {
          // Only locks a choice volatile without touching `move`; its stat
          // modifiers are read directly during `getDamage`.
        } else {
          const emptyPublicStart = slot.kind === 'ability' && info.publicStart && !p.abilityState?.[MOVED] &&
            Object.keys(p.abilityState || {}).every(k => k === 'id' || k === 'target' || k === 'effectOrder');
          if (emptyPublicStart && meta?.emptyStateGuard && !p.abilityState?.[meta.emptyStateGuard]) return 0;
          if (meta?.stateful &&
              !emptyPublicStart &&
              !(training && forPrepared && name === 'onDamage' && meta.setsFlag) &&
              !(mode?.unannounced === p && slot.kind === 'item' &&
                name === 'onFractionalPriority' && meta.announcedPriority)) return 2;
          b = 1;
        }
      }
      if (conds.length && conds.some(c => {
        const cfn = c?.[name];
        if (cfn == null) return false;
        // A move can already carry its critical result before the
        // draw would be made. isolatedListeners accepts this callback
        // only with a boolean willCrit on every path and no other listener.
        if (name === 'onModifyCritRatio' && typeof cfn === 'function' && getFnMeta(cfn).pureRatio) {
          const seen = types?.get(name);
          if (forPrepared?.fixedCrit || (seen?.size && !seen.has(null))) return false;
        }
        const cm = getCondMeta(c);
        if (forPrepared && name === 'onBeforeMove' && cm.pureBeforeMoveVeto) return false;
        if (cm.publicStart && !p.volatiles?.[c.id]) return false;
        return true;
      })) {
        if (!freshVolatile(slot, id, forPrepared)) return 2;
        b = 1;
      }
      return 0;
    };
    if (scanHandlers) {
      for (let i = 0; i < hNames.length; i++) {
        const name = hNames[i];
        if (!names.has(name)) continue;
        if (checkName(name) === 2) return 2;
      }
    } else {
      for (const name of names) {
        if (checkName(name) === 2) return 2;
      }
    }
    if (b && info.unknownCond) return 2;
    return b;
  };
  function swapHidden(slot, id, dryRows = true) {
    ownReads++;
    try { return swapHiddenNow(slot, id, dryRows); } finally { ownReads--; }
  }
  function swapHiddenNow(slot, id, dryRows) {
    const p = slot.rec.pokemon;
    const key = slot.kind === 'item' ? 'item' : 'ability';
    const stateKey = slot.kind === 'item' ? 'itemState' : 'abilityState';
    const was = [p[key], p[stateKey]];
    p[key] = id;
    p[stateKey] = battle.initEffectState({ id, target: p }, was[1]?.effectOrder ?? 0);
    if (was[1]?.[MOVED]) p[stateKey][MOVED] = true;
    const entry = dryRows && { p, key, stateKey, id, was: was[0], fresh: { ...p[stateKey] }, proto: Object.getPrototypeOf(p[stateKey]) };
    if (entry) hiddenInForce.push(entry);
    return () => {
      if (entry) hiddenInForce.splice(hiddenInForce.lastIndexOf(entry), 1);
      p[key] = was[0];
      p[stateKey] = was[1];
    };
  }
  // A run of rows shares one snapshot (`rowRun`); one taken under another
  // assignment holds that one's state, so none is shared across them.
  const withHidden = (assign, fn) => {
    const run = rowRun;
    rowRun = null;
    const undo = assign.map(([slot, id]) => swapHidden(slot, id));
    try { return fn(); } finally {
      for (const u of undo.reverse()) u();
      rowRun = run;
    }
  };
  // Whether the hit, under some assignment of unshown items and abilities,
  // reads a stat its shape does not vary, or any HP its shape holds (Swarm, a
  // pinch Berry): the shape held it because it moved nothing at the rebuild's
  // own Stat Points, and rows read at its HP could miss what another dealt.
  const readsMore = (hit, alts, goingIn) => {
    const key = !ev && !readTraining
      ? `rmore|${hit.ord}|${hit.targetHp ? 1 : 0}${hit.sourceHp ? 1 : 0}|${hit.readers.map(r => `${r.who}:${r.key}`).join(',')}` : null;
    if (key && !checkingHidden && cache.has(key)) return cache.get(key);
    const { source, target } = hit;
    const held = [[target, hit.targetHp], [source, hit.sourceHp]].filter(([, h]) => !h).map(([p]) => p);
    const reading = () => {
      const stats = [];
      const hp = new Set();
      const undo = [];
      for (const p of new Set([source, target])) {
        for (const m of ['calculateStat', 'getStat']) {
          const orig = p[m];
          p[m] = function (stat, ...rest) { stats.push([p, toID(stat)]); return orig.call(this, stat, ...rest); };
          undo.push(() => { p[m] = orig; });
        }
      }
      for (const p of held) {
        for (const prop of ['hp', 'maxhp', 'baseMaxhp']) {
          const u = watchProp(p, prop, () => { if (calculating && !livenessDepth) hp.add(p); });
          if (u) undo.push(u);
        }
      }
      try { dryRow(hit, goingIn, new Map()); } finally { for (const u of undo.reverse()) u(); }
      return { stats, hp };
    };
    hiddenSafe++;
    try {
      const out = alts.some(alt => withHidden(alt, () => {
        const { stats, hp } = reading();
        if (hp.size) return true;
        for (const [p, id] of stats) {
          const who = p === source ? 'source' : 'target';
          const key = roomStat(id);
          if (hit.readers.some(r => r.who === who && r.key === key)) continue;
          const dep = depOf(byPokemon.get(p), key);
          if (!dep || depVars(dep).length) return true;
        }
        return false;
      }));
      if (key && !checkingHidden && !hiddenTaint) cache.set(key, out);
      return out;
    } finally {
      hiddenSafe--;
    }
  };
  const memoAlts = (key, slots, find, cap = Infinity) => {
    if (ev || readTraining) return find();
    const raw = memo(key, () => {
      try {
        const found = find();
        if (found === false || found?.length > cap) return false;
        return !found ? found : found.map(alt => alt.map(([slot, id]) => [slot.rec.id, slot.kind, id]));
      } catch (error) {
        if (error === UNRESOLVED_DRY) return UNRESOLVED_DRY;
        throw error;
      }
    });
    if (raw === UNRESOLVED_DRY) throw UNRESOLVED_DRY;
    if (!raw) return raw;
    const byKey = new Map(slots.map(slot => [`${slot.rec.id}|${slot.kind}`, slot]));
    return raw.map(alt => alt.map(([pid, kind, id]) => [byKey.get(`${pid}|${kind}`), id]));
  };
  // Two answers of a dry question alike: plain values and arrays, maps, sets
  // and objects of them by content; anything of the battle's own (a Pokemon,
  // a side, an effect) only as the same object.
  const sameAnswer = (a, b, seen = new Map()) => {
    if (Object.is(a, b)) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    if (seen.get(a) === b) return true;
    seen.set(a, b);
    if (a instanceof Map) return a.size === b.size && [...a].every(([k, v]) => b.has(k) && sameAnswer(v, b.get(k), seen));
    if (a instanceof Set) return a.size === b.size && [...a].every(v => b.has(v));
    if (Array.isArray(a)) return a.length === b.length && a.every((v, k) => sameAnswer(v, b[k], seen));
    if (ArrayBuffer.isView(a)) return a.length === b.length && a.every((v, k) => v === b[k]);
    const proto = Object.getPrototypeOf(a);
    if (proto !== Object.prototype && proto !== null) return false;
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every(k => Object.hasOwn(b, k) && sameAnswer(a[k], b[k], seen));
  };
  // Every assignment of `lists`, or null past MAX_HIDDEN_COMBOS: counted
  // before one is built.
  const product = (lists) => {
    if (lists.reduce((n, list) => n * list.length, 1) > MAX_HIDDEN_COMBOS) return null;
    return lists.reduce((acc, list) => acc.flatMap(a => list.map(x => [...a, x])), [[]]);
  };
  const MAX_HIDDEN_COMBOS = 256;
  const hasItemClause = !!battle.dex.formats.getRuleTable(battle.format)?.has('itemclause');
  const itemClauseOk = (slots, combo) => {
    if (!hasItemClause) return true;
    const seenSide = [new Set(), new Set()];
    for (let k = 0; k < slots.length; k++) {
      const id = combo[k];
      if (!id || slots[k].kind !== 'item') continue;
      const sideIdx = slots[k].rec.side === 'p2' ? 1 : 0;
      if (seenSide[sideIdx].has(id)) return false;
      seenSide[sideIdx].add(id);
    }
    return true;
  };
  // The assignments of hidden items and abilities `run` is to be read under,
  // each `[[slot, id], ...]`: null where none on the field bears on it, false
  // where one bears on it in a way a dry run cannot ask, or in more ways than
  // are worth asking. `run` is a dry run at the rebuild's own Stat Points.
  // An id of '' stands for every item or ability the run never asked: no item,
  // or no ability. Each assignment is run once and what it looked up read off:
  // an item or ability that one asked bears on that assignment's way through.
  const itemEquiv = itemEquivMap(battle.dex);
  function hiddenAlternatives(run, slots = liveSlots(), ask = (assign, run) => withHidden(assign, run), forPrepared = false, isolate = false) {
    if (!slots.length) return null;
    const rel = slots.map(() => new Set());
    // Without per-item attribution or Item Clause, mechanically identical items
    // on the same slot need only one representative unless Showdown asks by ID.
    const dedupItems = !readTraining && !hasItemClause;
    const dedupEq = dedupItems ? slots.map(() => new Set()) : null;
    const dedupSkipped = dedupItems ? slots.map(() => new Set()) : null;
    // A different ability can change the move type or add a listener.
    // Ask about the abilities with inert items first. Each assignment
    // contributes its own item lookups and type tests. Only then charge
    // the whole product, before spending rows needed by later hits.
    const checkTypes = isolate || forPrepared?.canFit && (training || (ev && forPrepared.source));
    const pending = checkTypes && slots.some(s => s.kind === 'ability')
      ? slots.map(s => s.kind === 'item' ? new Set() : null) : null;
    // Count items, not callback visits. The same item can be inert
    // for several abilities but active for the last one.
    const discounts = checkTypes && slots.map(s => s.kind === 'item' ? new Set() : null);
    let priced = 0;
    const seen = new Set();
    hiddenSafe++;
    try {
      for (;;) {
        const combos = product(slots.map((_, k) => ['', ...rel[k]]));
        if (!combos) return false;
        if (forPrepared?.canFit) {
          // Each larger product still includes every assignment visited.
          const legal = hasItemClause ? combos.filter(c => itemClauseOk(slots, c)) : combos;
          let saved = 0;
          if (discounts && discounts.some((d, k) => d && rel[k].size)) {
            const full = rel.reduce((n, ids, k) => n * (1 + ids.size + (discounts[k]?.size || 0)), 1);
            saved = full - combos.length - priced;
            priced += saved;
          }
          if (!forPrepared.canFit(legal.length - seen.size, saved)) return false;
        }
        let grew = false;
        for (const combo of combos) {
          if (!itemClauseOk(slots, combo)) continue;
          const sig = combo.join('|');
          if (seen.has(sig)) continue;
          seen.add(sig);
          const record = checkTypes && slots.some((s, i) => s.kind === 'item' && !combo[i])
            ? isolatedListeners : recording;
          const { looked, types } = record(() => ask(slots.map((sl, k) => [sl, combo[k]]), run));
          // Price the first expansion before discounting power items.
          // An ability can still bring every one of them back into play.
          const broad = pending && seen.size === 1 && types?.get('onBasePower');
          if (broad?.size && !broad.has(null) && forPrepared.reserve) {
            const all = new Map(types);
            all.delete('onBasePower');
            all.delete('onModifyCritRatio');
            all.delete('onModifyMove');
            const sizes = slots.map(sl => 1 + sl.ids.filter(id => id && bearing(sl, id, looked, forPrepared, all)).length);
            if (sizes.some((n, k) => n > 1 && slots[k].kind === 'ability')) {
              forPrepared.reserve(sizes.reduce((a, b) => a * b, 1) - 1);
            }
          }
          const power = types?.get('onBasePower');
          if (power?.listeners && !power.has(null)) forPrepared.listener?.(power.listeners.length);
          for (let k = 0; k < slots.length; k++) {
            if (combo[k] !== '') continue;
            const names = dedupItems && slots[k].kind === 'item' ? looked.get(slots[k].rec.pokemon) : null;
            const wildItem = Boolean(names?.has('#item:*'));
            for (const id of slots[k].ids) {
              if (!id || rel[k].has(id)) continue;
              const b = bearing(slots[k], id, looked, forPrepared, types, discounts?.[k]);
              if (b === 2) {
                // A later reading can try items with their real state from
                // the start. Only a hint for partitioning: the original
                // question still has no answer.
                const slot = slots[k];
                const separate = slot.kind === 'item' && hidden?.[slot.rec.id]?.statefulItems;
                if (separate) for (const other of slot.ids) {
                  if (bearing(slot, other, looked, forPrepared) === 2) separate.add(other);
                }
                return false;
              }
              if (b !== 1) continue;
              discounts?.[k]?.delete(id);
              if (dedupItems && slots[k].kind === 'item' && !wildItem && !names?.has(`#item:${id}`)) {
                const eq = itemEquiv.get(id);
                if (eq !== undefined) {
                  if (dedupEq[k].has(eq)) { dedupSkipped[k].add(id); continue; }
                  dedupEq[k].add(eq);
                }
              }
              if (dedupSkipped) dedupSkipped[k].delete(id);
              if (pending?.[k]) pending[k].add(id);
              else { rel[k].add(id); grew = true; }
            }
          }
        }
        if (!grew && pending) {
          for (const [k, items] of pending.entries()) {
            if (!items?.size) continue;
            for (const id of items) { rel[k].add(id); discounts[k].delete(id); }
            items.clear();
            grew = true;
          }
        }
        if (!grew) break;
      }
    } finally {
      hiddenSafe--;
    }
    if (rel.every(r => !r.size)) return null;
    const choices = slots.map((sl, k) => [...(sl.ids.some(id => !rel[k].has(id) && !dedupSkipped?.[k].has(id)) ? [''] : []), ...rel[k]]);
    const combos = product(choices);
    if (!combos) return false;
    const legal = combos.filter(combo => itemClauseOk(slots, combo));
    return legal.length ? legal.map(combo => slots.map((sl, k) => [sl, combo[k]])) : false;
  }
  // The proof can use this dry answer if every supported assignment gives
  // the same answer and lines. A stateful effect or an exhausted enumeration
  // leaves the answer unresolved.
  function taintCheck(looked, again, slotsAtStart) {
    if (hiddenSafe || !looked.size) return;
    // Asked again under every assignment of those that bear on it, the
    // lookups of each rerun added in: an alternative that takes another way
    // through can bring in another that bears, until none is new.
    const seen = new Map([...looked].map(([p, n]) => [p, new Set(n)]));
    const tried = new Set();
    let alike = true;
    for (let round = 0; alike; round++) {
      const bear = [];
      let blocked = false;
      for (const slot of slotsAtStart) {
        if (!seen.has(slot.rec.pokemon)) continue;
        const ids = [];
        const names = !hasItemClause && slot.kind === 'item' ? seen.get(slot.rec.pokemon) : null;
        const wildItem = Boolean(names?.has('#item:*'));
        const seenEq = !hasItemClause && slot.kind === 'item' && !wildItem ? new Set() : null;
        for (const id of slot.ids) {
          const b = id ? bearing(slot, id, seen) : 0;
          if (b === 2) blocked = true;
          if (b) {
            if (seenEq && !names?.has(`#item:${id}`)) {
              const eq = itemEquiv.get(id);
              if (eq !== undefined) {
                if (seenEq.has(eq)) continue;
                seenEq.add(eq);
              }
            }
            ids.push(id);
          }
        }
        if (ids.length) bear.push({ slot, ids: ['', ...ids] });
      }
      if (!bear.length) return;
      const combos = product(bear.map(b => b.ids));
      if (blocked || !combos || round >= 4) { alike = false; break; }
      const fresh = combos.filter(c => !tried.has(bear.map((b, k) => `${b.slot.rec.id}|${b.slot.kind}|${c[k]}`).join('/')));
      if (!fresh.length) {
        count('dry questions an unshown item or ability was asked on and answered alike');
        return;
      }
      for (const [i, c] of fresh.entries()) {
        tried.add(bear.map((b, k) => `${b.slot.rec.id}|${b.slot.kind}|${c[k]}`).join('/'));
        const res = again(bear.map((b, k) => [b.slot, c[k]]), i === 0);
        for (const [p, n] of res.looked) { let s0 = seen.get(p); if (!s0) seen.set(p, s0 = new Set()); for (const x of n) s0.add(x); }
        if (!res.same) { alike = false; break; }
      }
    }
    count('dry questions an unshown item or ability was asked on and answered otherwise');
    if (HIDDEN_DEBUG) {
      process.stderr.write(`[hidden] unresolved dry answer at ${String(new Error().stack).split('\n').slice(3, 7).map(x => x.trim().replace(/^at /, '')).join(' < ')}\n`);
    }
    taint();
  }

  /**
   * Run `fn` dry: whatever it does to the battle is handed back afterwards
   * (`snapshot`), and no die it throws touches the generator - each takes the
   * bottom of its range, unless a caller handed it the real run's (`withRoll`).
   * Every dry run of the evidence pass goes through here. `extra` names
   * Pokemon off the field that the run may change.
   */
  function guarded(fn, extra = [], keepHP = null, fixedItem = null) {
    if (ev && dryProof && !checkingHidden && state.overBudget()) throw UNRESOLVED_DRY;
    state.dry++;
    const dry = st.dry;
    st.dry ||= { roll: 0, draws: null };
    // Inside a run of class rows (`rowRun`), each row starts from the state
    // the one before handed back, which is the run's first snapshot: it is
    // taken once and handed back after each.
    const outer = rowRun && state.dry === rowRun.depth && (extra === rowRun.extra || (!extra.length && !rowRun.extra?.length));
    // A question about one specified item keeps it fixed in every
    // rerun. Only the other slots (including its holder's ability)
    // can vary. A getItem() inside the callback would otherwise ask
    // about the entire item pool and exhaust the assignment budget.
    const ask = fixedItem ? () => withHidden([fixedItem], fn) : fn;
    const watch = state.dry === 1 && hiddenSlots.length && !hiddenSafe;
    const skipRestore = Boolean(outer && rowRun.skipRestore && !rowRun.used && !watch);
    if (skipRestore) rowRun.used = true;
    let restore = null;
    if (!skipRestore) {
      if (outer && rowRun.restore) {
        restore = rowRun.restore;
        const moved = VERIFY_ROWS && snapshotDiff(restore.taken, snapshot(battle, extra).taken);
        if (moved) throw new Error(`a dry run's snapshot was used again on a state that had moved (${moved}), at raw line ${battle.log.length}`);
      } else {
        restore = snapshot(battle, extra);
        if (outer && !rowRun.skipRestore) rowRun.restore = restore;
      }
    }
    if (outer) rowRun.clean = false;
    try {
      if (!watch) return ask();
      const roll = st.dry.roll;
      const from = battle.log.length;
      const slots = liveSlots(true);
      const slotsAtStart = fixedItem ? slots.filter(s => s !== fixedItem[0]) : slots;
      const { out, looked } = recording(ask);
      const printed = battle.log.slice(from);
      // The same question from the same start under an assignment: the same
      // answer and the same lines. Its own dry state is handed back after.
      const again = (assign, first) => {
        // Between assignments of one batch we only collect lookup names.
        // The previous finally already restored the whole battle.
        if (first) restore();
        else {
          count('hidden assignments sharing a restore');
          const moved = VERIFY_ROWS && snapshotDiff(restore.taken, snapshot(battle, extra).taken);
          if (moved) throw new Error(`state changed between hidden assignments (${moved}) at raw line ${from}`);
        }
        st.dry.roll = roll;
        hiddenSafe++;
        checkingHidden++;
        inGuardedAgain++;
        try {
          const before = battle.log.length;
          const { out: alt, looked: more } = recording(() => withHidden(assign, ask));
          const lines = battle.log.slice(before);
          // An HP reader can keep different endpoints, provided that
          // every other field agrees and it retains the entire union.
          const same = keepHP ? sameLines(lines, printed) && keepHP(alt, out) :
            sameAnswer(alt, out) && lines.length === printed.length && lines.every((l, k) => l === printed[k]);
          return { same, looked: more };
        } catch {
          return { same: false, looked: new Map() };
        } finally {
          inGuardedAgain--;
          checkingHidden--;
          hiddenSafe--;
          restore();
          st.dry.roll = roll;
        }
      };
      taintCheck(looked, again, slotsAtStart);
      return out;
    } finally {
      // Handed back while still dry, so no hook reads the restore as a write.
      if (restore) {
        if (!(outer && rowRun.clean)) {
          restore();
        } else if (VERIFY_ROWS) {
          const moved = snapshotDiff(restore.taken, snapshot(battle, extra).taken);
          if (moved) throw new Error(`a clean dry run moved state (${moved}), at raw line ${battle.log.length}`);
        }
      }
      st.dry = dry;
      state.dry--;
      if (!state.dry) state.watchReal('a dry run');
    }
  }

  // The empty id covers every alternative the simulator never asked
  // about. Only link rows still attributable to the original slot.
  const speedRows = (alts, rows, id, kind) => {
    if (!readTraining) return;
    const k = alts[0].findIndex(([slot]) => slot.kind === kind && slot.rec.id === id);
    if (k < 0) return;
    const [slot] = alts[0][k];
    const p = slot.rec.pokemon;
    if (kind === 'item' ? changedItems.has(p) : !originalAbility(slot.rec, slot)) return;
    const groups = new Map();
    for (const [j, alt] of alts.entries()) {
      const choice = alt[k][1];
      if (!groups.has(choice)) groups.set(choice, []);
      groups.get(choice).push(rows[j]);
    }
    if (kind === 'ability' && groups.size === 1) return;
    return { kind, state: kind === 'item' ? p.itemState : slot, groups, ids: slot.ids, actual: p[kind] };
  };
  const hiddenForSpeed = !hiddenSlots.length ? null : {
    // An HP-dependent priority cannot be tied to a hidden holder's
    // item on the strength of the rebuild's current HP alone.
    watchHP(p, fn, uncertain) {
      const undo = ['hp', 'maxhp', 'baseMaxhp'].map(key =>
        watchProp(p, key, () => { if (!livenessDepth) uncertain(); }));
      try { return fn(); } finally { for (const restore of undo) restore?.(); }
    },
    // Whether an item or ability the log never showed is on `p` right now.
    live: p => liveSlots().some(slot => slot.rec.pokemon === p),
    // The speeds `compute` gives under each, as the highest and the lowest at
    // each Stat Point (`hi`, `lo`), beside the rebuild's own: null where one
    // gives none, or bears on it in a way a dry run cannot ask. Keep
    // both outcomes of a silent draw under the very same held item.
    speeds(read, compute, other) {
      const snap = snapshot(battle);
      const runSnap = (assign, fn, wrapGuarded = false) => {
        if (ev && dryProof && !checkingHidden && state.overBudget()) throw UNRESOLVED_DRY;
        if (VERIFY_ROWS) {
          const moved = snapshotDiff(snap.taken, snapshot(battle).taken);
          if (moved) throw new Error(`shared speed snapshot moved (${moved}), at raw line ${battle.log.length}`);
        }
        const prevRun = rowRun;
        const undo = assign ? assign.map(([slot, id]) => swapHidden(slot, id)) : null;
        state.dry++;
        rowRun = wrapGuarded ? { depth: state.dry + 1, skipRestore: true, used: false } : null;
        const dry = st.dry;
        st.dry ||= { roll: 0, draws: null };
        try {
          return fn();
        } finally {
          rowRun = prevRun;
          if (undo) for (let i = undo.length - 1; i >= 0; i--) undo[i]();
          snap();
          st.dry = dry;
          state.dry--;
          if (!state.dry) state.watchReal('a dry run');
        }
      };
      const alts = hiddenAlternatives(other ? () => [read(), other()] : read, liveSlots(),
        (assign, r) => runSnap(assign, r));
      hiddenSafe++;
      try {
        const base = runSnap(null, () => compute(read), true);
        if (!base || (alts === null && !other)) return base;
        if (alts === false) return null;
        const rows = fn => (alts || [null]).map(alt => runSnap(alt, () => compute(fn), true));
        const each = alts ? rows(read) : [base];
        if (other) each.push(...rows(other));
        if (each.some(r => !r || r.owner !== base.owner || !!r.tables !== !!base.tables)) return null;
        const fold = (pick) => {
          const table = Float64Array.from(base.table, (_, v) => pick(each.map(r => r.table[v])));
          if (!base.tables) return { owner: base.owner, table };
          const tables = {};
          const done = [];
          for (const n of Object.keys(base.tables)) {
            if (each.some(r => !r.tables[n])) return null;
            const prev = done.find(d => d.base === base.tables[n] && d.refs.every((t, k) => t === each[k].tables[n]));
            if (prev) { tables[n] = prev.out; continue; }
            const out = Float64Array.from(base.tables[n], (_, v) => pick(each.map(r => r.tables[n][v])));
            tables[n] = out;
            done.push({ base: base.tables[n], refs: each.map(r => r.tables[n]), out });
          }
          return { owner: base.owner, table, tables };
        };
        const hi = fold(v => Math.max(...v));
        const lo = fold(v => Math.min(...v));
        const assignments = alts && (other ? alts.concat(alts) : alts);
        const held = assignments && speedRows(assignments, each, base.owner, 'item');
        const ability = assignments && speedRows(assignments, each, base.owner, 'ability');
        return hi && lo ? { ...base, hi, lo, held, ability } : null;
      } finally {
        hiddenSafe--;
      }
    },
    // What `fn` gives under each that bears on it, as a list: null where one
    // bears on it in a way a dry run cannot ask.
    each(fn, mode, action) {
      const snap = snapshot(battle);
      const runSnap = (assign, r, wrapGuarded = true) => {
        if (ev && dryProof && !checkingHidden && state.overBudget()) throw UNRESOLVED_DRY;
        if (VERIFY_ROWS) {
          const moved = snapshotDiff(snap.taken, snapshot(battle).taken);
          if (moved) throw new Error(`shared each snapshot moved (${moved}), at raw line ${battle.log.length}`);
        }
        const prevRun = rowRun;
        const undo = assign ? assign.map(([slot, id]) => swapHidden(slot, id)) : null;
        state.dry++;
        rowRun = wrapGuarded ? { depth: state.dry + 1, skipRestore: true, used: false } : null;
        const dry = st.dry;
        st.dry ||= { roll: 0, draws: null };
        try {
          return r();
        } finally {
          rowRun = prevRun;
          if (undo) for (let i = undo.length - 1; i >= 0; i--) undo[i]();
          snap();
          st.dry = dry;
          state.dry--;
          if (!state.dry) state.watchReal('a dry run');
        }
      };
      const alts = hiddenAlternatives(() => fn(), liveSlots(), (assign, r) => runSnap(assign, r, true), mode);
      hiddenSafe++;
      try {
        if (alts === false) return null;
        const rows = (alts || [null]).map(alt => runSnap(alt, fn, true));
        if (action && alts) action.ability = speedRows(alts, rows, action.owner, 'ability');
        if (mode?.unannounced && readTraining) {
          // No lookup in the queue question means every initial
          // item gave this fraction. A later sort can still read it.
          const assignments = alts ?? [liveSlots().map(slot => [slot, ''])];
          mode.held = speedRows(assignments, rows, byPokemon.get(mode.unannounced)?.id, 'item');
        }
        return rows;
      } finally {
        hiddenSafe--;
      }
    },
    // `fn` run with no question it asks counted against the pass.
    safe(fn) {
      hiddenSafe++;
      try { return fn(); } finally { hiddenSafe--; }
    },
    independent,
  };

  // An EV move can depend on IV-derived data even when the stored
  // stats agree. Watch the actual preparation as well as dry branches.
  let unknownInput = false;
  if (ev) {
    const use = actions.useMove;
    actions.useMove = function (...args) {
      if (state.dry) return use.apply(this, args);
      const was = unknownInput;
      const undo = [];
      const mark = () => { if (!state.dry && !ownReads) unknownInput = true; };
      for (const { pokemon, kn } of recs) {
        if (kn.known || !pokemon.isActive) continue;
        for (const field of ['hpType', 'hpPower', 'happiness']) {
          const restore = watchProp(pokemon, field, mark);
          if (restore) undo.push(restore);
        }
      }
      try { return use.apply(this, args); } finally {
        for (const restore of undo.reverse()) restore();
        unknownInput = was;
      }
    };
  }
  const training = readTraining?.({
    battle, state, memo, guarded, recs, byPokemon, byIdent, view, prefix, record, events, label, note, checks, hpLine,
    hidden: hiddenForSpeed, couldBeDisguised, tainted: () => hiddenTaint, checkRow,
  });

  // A holder can reveal a lock even if changing its item in the
  // whole replay makes an earlier hit diverge. Ask the item to
  // install its condition on a shown move, then ask the condition
  // whether the next shown move was offered for selection.
  const rejectLock = training?.rejectLock || (moveVetoes && !ev && !lenient && prefix.verifiedAll &&
    !disguiseCandidates?.size && ((rec, item) => {
      if (!moveVetoes.has(rec.id)) moveVetoes.set(rec.id, new Set());
      moveVetoes.get(rec.id).add(item);
    }));
  if (rejectLock && hiddenSlots.length && !view.some(e => e.line.startsWith('|swap|'))) watchMoveVetoes();
  function watchMoveVetoes() {
    // Look ahead only to avoid probes. Require one direct action
    // per turn and verify it against the original queue below.
    const moves = new Map();
    let turn = 0;
    for (const { line, at } of view) {
      if (at >= prefix.cutoffAt) break;
      if (line.startsWith('|turn|')) turn = Number(line.slice(6));
      if (!line.startsWith('|move|')) continue;
      const [, , who, name] = line.split('|');
      const key = turn + '|' + who;
      const direct = !/\|\[(?:still|from|notarget)\]/.test(line);
      moves.set(key, direct && !moves.has(key) ? { at, name } : null);
    }
    const shown = (p, offset = 0) => moves.get(battle.turn + offset + '|' + p);
    const choices = new Map(), active = new WeakMap();
    for (const slot of hiddenSlots) {
      if (slot.kind !== 'item') continue;
      const locks = [];
      for (const id of slot.ids) {
        const item = battle.dex.items.get(id);
        const key = item.onModifyMove && getFnMeta(item.onModifyMove).pureLockCond;
        const after = item.onAfterMove && PURE_LOCK_AFTER_RE.exec(String(item.onAfterMove))?.[2];
        const condition = (key || after) && battle.dex.conditions.get(key || after);
        if (condition?.onDisableMove && !condition.duration) {
          locks.push({ item, condition, event: key ? 'ModifyMove' : 'AfterMove' });
        }
      }
      // The pinned item handler iterates slots independently. Don't
      // let a callback that consults other slots use guessed moves.
      const disabling = slot.ids.map(id => battle.dex.items.get(id)).filter(item =>
        item.onDisableMove && slotLocalDisable(item.onDisableMove));
      if (!locks.length && !disabling.length) continue;
      const rec = slot.rec, p = rec.pokemon;
      const ability = hiddenSlots.find(s => s.kind === 'ability' && s.rec === rec);
      const original = () => {
        if (changedItems.has(p) || moved(p) || ownReadItem(p) !== slot.setId) return false;
        if (!ability) return true;
        const live = liveSlots().find(s => s.kind === 'ability' && s.rec === rec);
        return live && originalAbility(rec, live);
      };
      choices.set(p, { slot, locks, disabling, original });
    }
    if (!choices.size) return;
    function remember(offer, action, kind, p, target, move) {
      // Only the two item callbacks which install a condition without
      // any other work. Ask at their actual event, before the next request.
      if (!shown(p, 1) || !move || action?.pokemon !== p || action.move?.id !== move.id ||
          p.lastMove?.id !== move.id || !offer.original()) return;
      if (kind === 'AfterMove' && action !== active.get(p)?.shown) return;
      const locks = [];
      for (const { item, condition, event } of offer.locks) {
        if (event !== kind || ownReadItem(p) === item.id) continue;
        const state = independent(() => guarded(() => {
          if (p.ignoringItem() || p.volatiles[condition.id]) return;
          singleEvent.call(battle, event, item, p.itemState, p, target, move, kind === 'ModifyMove' ? move : undefined);
          const lock = p.volatiles[condition.id];
          if (lock?.move === move.id && !lock.duration) return { id: condition.id, target: p, move: lock.move, sourceEffect: item };
        }, [], null, [offer.slot, item.id]), null);
        if (state) locks.push({ item, effect: condition, state });
      }
      if (locks.length || kind === 'ModifyMove') active.set(p, {
        turn: battle.turn, state: p.itemState, action, move: move.id, locks, shown: kind === 'AfterMove' && action,
        stay: p.volatiles, moves: p.moveSlots, ids: p.moveSlots.map(s => s.id),
      });
    }
    // Ask at the actual request. A suppression can end before the
    // action, or start after the player was asked to choose.
    const requests = new WeakMap(), event = battle.runEvent;
    battle.runEvent = function (kind, p, ...args) {
      const offer = !state.dry && !state.ended && choices.get(p);
      if (offer) {
        if (kind === 'ModifyMove' || kind === 'AfterMove') {
          remember(offer, current, kind, p, args[0], args[1]);
        } else if (kind === 'DisableMove') {
          requests.delete(p);
          const prior = active.get(p);
          active.delete(p);
          const tests = offer.disabling.map(item => ({ item, effect: item, state: p.itemState }));
          // Switching replaces volatiles. A changed moveset can end a
          // lock even though its holder stayed on the field.
          if (prior?.shown && prior.turn + 1 === battle.turn && prior.state === p.itemState &&
              prior.stay === p.volatiles && p.hasMove(prior.move) && prior.moves === p.moveSlots &&
              prior.ids.every((id, i) => p.moveSlots[i]?.id === id)) tests.push(...prior.locks);
          if (tests.length && p.isActive && shown(p) && offer.original() &&
              !battle.findEventHandlers(p, 'LockMove').length && !battle.findEventHandlers(p, 'SemiLockMove').length) {
            const denied = new Map();
            for (const { item, effect, state } of tests) {
              if (ownReadItem(p) === item.id) continue;
              const ids = independent(() => guarded(() => {
                singleEvent.call(battle, 'DisableMove', effect, state, p);
                return p.moveSlots.filter(m => m.disabled === true && m.disabledSource === item.name).map(m => m.id);
              }, [], null, [offer.slot, item.id]), null);
              if (ids?.length) denied.set(item.id, ids);
            }
            if (denied.size) requests.set(p, { turn: battle.turn, state: p.itemState, moves: p.moveSlots, denied });
          }
        } else if (kind === 'OverrideAction') {
          const request = requests.get(p);
          if (request && request.turn === battle.turn && !battle.findEventHandlers(p, kind, args[0]).length) {
            request.move = args[1]?.id;
          } else requests.delete(p);
        }
      }
      return event.call(this, kind, p, ...args);
    };
    // A second action inserted during the turn can print an ordinary
    // move line with no source tag. Only the original queue entry
    // answers the request. Even an identical new entry is untrusted.
    const queued = new WeakSet(), run = battle.runAction;
    let current;
    battle.runAction = function (action) {
      if (state.dry || state.ended) return run.call(this, action);
      if (action.choice === 'beforeTurn') {
        for (const a of battle.queue.list) if (a.choice === 'move') queued.add(a);
      }
      const previous = current;
      current = queued.has(action) ? action : null;
      try { return run.call(this, action); } finally { current = previous; }
    };
    const add = battle.addMove;
    battle.addMove = function (kind, p, name, ...rest) {
      const offer = !state.dry && !state.ended && kind === 'move' && choices.get(p);
      if (offer && battle.log.length < prefix.cutoffAt) {
        const move = battle.activeMove;
        const displayed = shown(p);
        if (move && current?.pokemon === p && current.move?.id === move.id && !current.sourceEffect &&
            !move.isZ && !move.isMax && !move.isExternal && !move.sourceEffect && !move.hasBounced &&
            !move.callsMove && p.hasMove(move.id) && p.lastMove?.id === move.id && offer.original() &&
            displayed?.at === battle.log.length && displayed.name === name && battle.dex.moves.get(name).id === move.id) {
          const req = requests.get(p);
          if (req && req.turn === battle.turn && req.state === p.itemState && req.moves === p.moveSlots && req.move === move.id) {
            for (const [id, ids] of req.denied) if (ids.includes(move.id)) rejectLock(offer.slot.rec, id);
          }
          const pending = active.get(p);
          if (pending?.action === current) pending.shown = current;
        }
      }
      return add.call(this, kind, p, name, ...rest);
    };
  }

  /**
   * What a dry calculation keeps of the hit data the real one ran with: that
   * the move came through its target's Protect, which the simulator decided in
   * the hit step before any damage and which quarters the damage. The crit is
   * the copy's own `willCrit`, and the type effectiveness its own calculation.
   */
  function carriedHitData(move, target) {
    const bypassProtect = move.moveHitData?.[target.getSlot()]?.bypassProtect;
    return bypassProtect ? { [target.getSlot()]: { crit: false, typeMod: 0, bypassProtect } } : undefined;
  }

  /**
   * The move one dry calculation runs on: a fresh copy of the one taken before
   * the real calculation, so no dry run sees another's changes - Beat Up takes
   * an ally off its list each time. Where that copy did not reproduce the real
   * hit, the real move itself, handed back afterwards as it was.
   */
  function onMove(hit, fn) {
    if (!hit.onReal) {
      const copy = cloneMove(hit.clone);
      copy.moveHitData = hit.hitData;
      return fn(copy);
    }
    const move = hit.move;
    const snap = cloneMove(move);
    const hitData = move.moveHitData;
    move.moveHitData = hit.hitData;
    move.willCrit = hit.crit;
    try {
      return fn(move);
    } finally {
      restoreMove(move, snap);
      move.moveHitData = hitData;
    }
  }

  /**
   * Sixteen damage values for one set of stats. `getDamage` runs once; every
   * roll re-runs only `modifyDamage`, memoised on the value it is handed.
   */
  function dryRow(hit, patches, post, stageMemo = null) {
    count('damage rows run');
    return costing('damage rows run', () => dryRowOnce(hit, patches, post, stageMemo));
  }
  function dryRowOnce(hit, patches, cachedPost, cachedStages = null) {
    return guarded(() => {
      // An alternative re-running the outer closure (`guarded`'s `again`)
      // must ask all stages under its own equipment and cannot reuse the
      // first run's ModifyDamage or stage memo. A fresh `moveChange` inside
      // `preparedMoveChange`'s `--verify hidden` builds its own private maps.
      const post = inGuardedAgain ? new Map() : cachedPost;
      const stageMemo = inGuardedAgain ? null : cachedStages;
      const logBefore = battle.log.length;
      const statRows = rowRun && state.dry === 1 && !hiddenSlots.length && !hit.sourceHp && !hit.targetHp;
      const undoPatch = patchAll(patches, statRows ? stageMemo : null);
      let row = null;
      if (stageMemo) { stageMemo.uncached = 0; stageMemo.inModify = false; }
      const origModify = actions.modifyDamage;
      const undoModify = override(actions, 'modifyDamage', function (base, pokemon, target, move, suppress) {
        let cached = post.get(base);
        if (!cached) {
          if (stageMemo) stageMemo.uncached++;
          cached = [];
          for (let r = 0; r < ROLLS; r++) {
            restoreItems(hit.items);
            if (stageMemo) stageMemo.inModify = true;
            try {
              cached.push(withRoll(r, () => origModify.call(this, base, pokemon, target, move, suppress), hit.draws));
              // A single roll can witness the requested exact loss
              // or cover every starting HP for a knockout.
              if (cachedStages?.witness?.(cached.at(-1))) break;
            } finally {
              if (stageMemo) stageMemo.inModify = false;
            }
          }
          post.set(base, cached);
        }
        row = cached;
        return cached[0];
      });
      const canClean = !!(stageMemo && !stageMemo.itemsDiffer && !hit.onReal
        && (!hit.clone.basePowerCallback || (stageMemo.probePower && stageMemo.scratchMove))
        && !hit.clone.damageCallback && !hit.clone.ohko && !hit.clone.damage
        && hit.source.terastallized !== 'Stellar');
      try {
        if (!canClean || !stageMemo.lastClean) restoreItems(hit.items);
        const runWithMove = (move) => {
          if (stageMemo) stageMemo.curMove = move;
          calculating++;
          try { return hit.getDamage.call(actions, hit.source, hit.target, move, true); } finally {
            calculating--;
            if (stageMemo) stageMemo.curMove = null;
          }
        };
        const out = withRoll(0, () => {
          if (canClean && stageMemo.scratchMove) {
            const copy = stageMemo.scratchMove;
            copy.moveHitData = hit.hitData
              ? Object.fromEntries(Object.entries(hit.hitData).map(([k, v]) => [k, { ...v }]))
              : undefined;
            return runWithMove(copy);
          }
          return onMove(hit, runWithMove);
        }, hit.draws);
        if (inGuardedAgain) trainingRoll?.checkAlternative?.(row?.length);
        return row || new Array(ROLLS).fill(typeof out === 'number' ? out : null);
      } finally {
        undoModify();
        undoPatch();
        const isClean = canClean && stageMemo.uncached === 0 && battle.log.length === logBefore;
        if (stageMemo) stageMemo.lastClean = isClean;
        if (isClean && rowRun && state.dry === rowRun.depth) {
          rowRun.clean = true;
        } else {
          restoreItems(hit.items);
          if (stageMemo && stageMemo.moveMutated) stageMemo.scratchMove = null;
        }
      }
    });
  }

  const rowKey = (a, d, hp, h, si) => `${a}|${d}|${hp ?? '-'}|${h ?? '-'}|${si}`;

  /** The stored stat a calculation asking for `stat` reads right now. */
  const roomStat = stat => (!battle.field.pseudoWeather.wonderroom ? stat
    : stat === 'def' ? 'spd' : stat === 'spd' ? 'def' : stat);

  /**
   * A confusion self-hit, as a hit on itself: the simulator's own
   * `getConfusionDamage`, run again for every surviving Attack and Defence and
   * all sixteen rolls. It reads nothing but the Pokemon's own stats, each its
   * own Stat Points' or a constant - one Transform or Imposter copied from a
   * known Pokemon; a stat that stands on anything else is not used.
   */
  function selfHit(pokemon, basePower, real, items, getConfusionDamage) {
    const T = byPokemon.get(pokemon);
    const ord = hitOrdinal++;
    if (!T.chain) initChain(T);
    const def = roomStat('def');
    const hit = {
      S: T, T, A: T, source: pokemon, target: pokemon, real, items, ord, supported: true,
      off: 'atk', offDim: false, offBy: 'source', def, targetHp: false, sourceHp: false, sStates: [null],
      clone: { name: 'confusion' }, what: `${named(T)} hurt itself in its confusion`,
    };
    const varOf = (stat) => {
      const dep = depOf(T, stat);
      if (!dep || dep.deps) return undefined;
      if (!dep.owner) return null;
      return dep.owner === T && dep.stat === stat ? dep : undefined;
    };
    const atkVar = varOf('atk');
    const defVar = varOf(def);
    const rowFor = (atkVal, defVal) => memo(`conf|${ord}|${atkVal}|${defVal}`, () => guarded(() => {
      const stats = {};
      if (atkVar) stats.atk = atkVal;
      if (defVar) stats[def] = defVal;
      const undo = patchAll([{ pokemon, stats }]);
      try {
        return Array.from({ length: ROLLS }, (_, r) => withRoll(r, () => getConfusionDamage.call(actions, pokemon, basePower)));
      } finally {
        undo();
      }
    }));
    const rowAt = (a, d) => rowFor(atkVar ? T.stat('atk', a) : 0, defVar ? T.stat(def, d) : 0);
    const moved = atkVar === undefined || defVar === undefined;
    if (moved || !rowFor(atkVar ? atkVar.own : 0, defVar ? defVar.own : 0).includes(real)) {
      hit.supported = false;
      note(hit.what, moved ? 'a stat it read was moved by another effect, so the hit was not used'
        : 'no dry calculation reproduced the real damage, so the hit was not used');
      return hit;
    }
    if (!atkVar) hit.off = null;
    hit.aVals = atkVar ? aliveOf(T.flat.atk) : [0];
    const dList = [...new Set([...T.chain.keys()].map(k => KEY_DIM[def][k]))];
    const aIdxOf = new Int32Array(SPAN).fill(-1);
    hit.aVals.forEach((a, i) => { aIdxOf[a] = i; });
    const dIdxOf = new Int32Array(SPAN).fill(-1);
    dList.forEach((d, i) => { dIdxOf[d] = i; });
    const classRows = new Array(hit.aVals.length * dList.length);
    for (let ai = 0; ai < hit.aVals.length; ai++) {
      for (let di = 0; di < dList.length; di++) {
        classRows[ai * dList.length + di] = rowAt(hit.aVals[ai], dList[di]);
      }
    }
    hit.classInfo = {
      nTC: 1, nSC: 1, nAC: hit.aVals.length, nDC: dList.length,
      tIdxOf: () => 0, sIdxOf: Int32Array.of(0), aIdxOf, dIdxOf, classRows,
    };
    hit.rowAt = (a, d) => {
      const ai = aIdxOf[a];
      const di = dIdxOf[d];
      return ai >= 0 && di >= 0 ? classRows[ai * dList.length + di] : null;
    };
    hit.sStatesSig = '-';
    return hit;
  }

  const readSelfHit = (pokemon, ...args) => {
    const what = `${named(byPokemon.get(pokemon))} hurt itself in its confusion`;
    return independent(() => sameStart(() => selfHit(pokemon, ...args)), { supported: false, what });
  };
  const sameRow = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

  const HIT_SIG_SKIP_BATTLE = new Set([
    'dex', 'ruleTable', 'id', 'log', 'inherit', 'format', 'teamGenerator',
    'HIT_SUBSTITUTE', 'NOT_FAIL', 'FAIL', 'SILENT_FAIL', 'field', 'sides',
    'prng', 'prngSeed', 'hints', 'deserialized', 'queue', 'actions',
    'sentLogPos', 'sentEnd', 'inputLog', 'messageLog', 'reportExactHP',
    'reportPercentages', 'send',
  ]);
  const HIT_SIG_SKIP_SIDE = new Set(['battle', 'team', 'pokemon', 'choice', 'activeRequest']);
  const HIT_SIG_SKIP_POKEMON = new Set([
    'side', 'battle', 'set', 'baseStoredStats', 'storedStats', 'hp', 'maxhp', 'baseMaxhp',
  ]);
  const isMoveObj = v => Boolean(v && typeof v === 'object' && (
    v.effectType === 'Move'
    || ('basePower' in v && 'category' in v && 'id' in v)
  ));

  function serState(val, seen = new Set(), skipOrder = false) {
    if (val === null || val === undefined) return val === null ? 'n' : 'u';
    const t = typeof val;
    if (t === 'number' || t === 'boolean' || t === 'string') return JSON.stringify(val);
    if (t === 'function') return 'f';
    if (t !== 'object') return '';
    if (val === battle) return 'B';
    if (val.fullname && val.side?.pokemon) return `P:${val.fullname}`;
    if (val.id && Array.isArray(val.pokemon) && val.battle) return `S:${val.id}`;
    const moveLike = isMoveObj(val);
    if (!moveLike && val.effectType && val.id !== undefined && !Object.prototype.hasOwnProperty.call(val, 'duration')) {
      return `E:${val.effectType}:${val.id}`;
    }
    if (seen.has(val)) return '@';
    seen.add(val);
    let out;
    if (Array.isArray(val)) {
      out = `[${val.map(x => serState(x, seen, skipOrder)).join(',')}]`;
    } else if (ArrayBuffer.isView(val)) {
      out = `T[${Array.from(val).join(',')}]`;
    } else if (val instanceof Set) {
      out = `S[${[...val].map(x => serState(x, seen, skipOrder)).join(',')}]`;
    } else if (val instanceof Map) {
      out = `M[${[...val].map(([k, v]) => `${serState(k, seen, skipOrder)}:${serState(v, seen, skipOrder)}`).join(',')}]`;
    } else {
      const keys = Object.keys(val).filter(k => k !== 'battle' && (!skipOrder || k !== 'effectOrder') && (!moveLike || k !== 'moveHitData')).sort();
      out = `{${keys.map(k => `${k}:${serState(val[k], seen, skipOrder)}`).join(',')}}`;
    }
    seen.delete(val);
    return out;
  }

  const sameSnap = items => {
    ownReads++;
    try {
      return items.every(([p, s]) => p.item === s.item
        && p.lastItem === s.lastItem
        && p.usedItemThisTurn === s.usedItemThisTurn
        && p.ateBerry === s.ateBerry
        && serState(p.itemState) === serState(s.itemState)
        && serState(p.volatiles) === serState(s.volatiles)
        && serState(p.abilityState) === serState(s.abilityState));
    } finally {
      ownReads--;
    }
  };

  function buildHitSig(source, target, hit, maskedSlots = null) {
    const post = snapItems([source, target]);
    restoreItems(hit.items);
    try {
      const patchedStats = new Set(hit.readers.map(r => `${r.who}|${r.key}`));
      const bKeys = Object.keys(battle).filter(k => !HIT_SIG_SKIP_BATTLE.has(k)).sort();
      const qActions = battle.queue.list.map(a => (a && typeof a === 'object' && 'speed' in a ? { ...a, speed: 0 } : a));
      const parts = [
        battle.format?.id || String(battle.format), battle.gen,
        source.fullname, target.fullname, hit.crit ? 1 : 0,
        bKeys.map(k => `${k}:${serState(battle[k])}`).join(','),
        serState(battle.field), serState(qActions),
        serState(hit.clone), serState(hit.hitData), serState(hit.draws),
      ];
      for (const side of battle.sides) {
        const sKeys = Object.keys(side).filter(k => !HIT_SIG_SKIP_SIDE.has(k)).sort();
        parts.push(sKeys.map(k => `${k}:${serState(side[k])}`).join(','));
        for (const p of side.pokemon) {
          const who = p === source ? 'source' : p === target ? 'target' : '';
          const patchHp = (p === target && hit.targetHp) || (p === source && hit.sourceHp);
          const st = ['atk', 'def', 'spa', 'spd', 'spe']
            .map(s => (who && patchedStats.has(`${who}|${s}`) ? '?' : p.storedStats[s]))
            .join(',');
          const mask = maskedSlots?.get(p);
          const pKeys = Object.keys(p).filter(k => !HIT_SIG_SKIP_POKEMON.has(k)
            && (!mask?.has('item') || (k !== 'item' && k !== 'itemState'))
            && (!mask?.has('ability') || (k !== 'ability' && k !== 'abilityState'))).sort();
          parts.push(
            pKeys.map(k => `${k}:${serState(p[k])}`).join(','),
            serState({ nature: p.set?.nature, teraType: p.set?.teraType, ivs: p.set?.ivs }),
            patchHp ? `?/${p.set?.evs ? p.set.evs.hp - p.baseMaxhp : 0}` : `${p.hp}/${p.maxhp}/${p.baseMaxhp}`,
            st,
          );
          if (mask?.has('item')) parts.push(`mi:${p.itemState?.effectOrder ?? 0}:${p.itemState?.[MOVED] ? 1 : 0}`);
          if (mask?.has('ability')) parts.push(`ma:${p.abilityState?.effectOrder ?? 0}:${p.abilityState?.[MOVED] ? 1 : 0}`);
        }
      }
      return parts.join('|');
    } finally {
      restoreItems(post);
    }
  }

  const CLOSED_SAFE_PROPS = new Set(['species', 'level', 'gender']);
  const OPEN_UNSAFE_PROPS = new Set(['evs']);
  function watchBackSet(cSet, itemKnown, closed, tracker) {
    return new Proxy(cSet, {
      get(target, prop, receiver) {
        if (calculating && typeof prop === 'string') {
          tracker.props.add(prop);
          if (!itemKnown && (closed ? !CLOSED_SAFE_PROPS.has(prop) : OPEN_UNSAFE_PROPS.has(prop))) {
            tracker.unsafe = true;
          }
        }
        return Reflect.get(target, prop, receiver);
      },
      ownKeys(target) {
        if (calculating && !itemKnown) tracker.unsafe = true;
        return Reflect.ownKeys(target);
      },
    });
  }

  /**
   * Candidate `.set` records for a non-active party slot `backMember` read
   * during a hit, ordered with `backMember.set` first when `backMember` itself
   * is eligible. Returns `{ slot, items, shifted, closed }`, or null when the
   * side's species pool is incomplete.
   */
  function backCandidates(backMember) {
    const side = backMember?.side;
    if (!side || backMember.isActive) return null;
    const slotIdx = side.pokemon.indexOf(backMember);
    if (slotIdx < 0) return null;
    const sideRecs = recs.filter(r => r.side === side.id);
    if (sideRecs.length < side.pokemon.length) return null;
    const allKnown = sideRecs.length > 0 && sideRecs.every(r => r.kn.known);
    const obsLines = (observed || []).filter(l => typeof l === 'string');
    const hasShowteam = obsLines.some(l => l.startsWith(`|showteam|${side.id}|`));
    const pokeLines = obsLines.filter(l => l.startsWith(`|poke|${side.id}|`));
    if (!allKnown && !hasShowteam && pokeLines.length !== sideRecs.length) return null;
    const names = new Set(sideRecs.map(r => r.name));
    const hasIllusion = names.size !== sideRecs.length || sideRecs.some(r => toID(r.pokemon.set.ability) === 'illusion'
      || (!allKnown && !hasShowteam && Object.values(r.pokemon.species.abilities || {}).some(a => toID(a) === 'illusion')));
    const seenIn = (logSlice) => {
      const out = new Set();
      for (const line of logSlice) {
        const parts = String(line || '').split('|');
        if (!['switch', 'drag', 'replace'].includes(parts[1])) continue;
        if (identSide(parts[2]) !== side.id) continue;
        const rec = byIdent.get(`${side.id}:${identName(parts[2])}`);
        if (rec) out.add(rec);
      }
      return out;
    };
    let enteredByNow = null;
    let candRecs;
    if (hasIllusion) {
      candRecs = sideRecs;
    } else {
      const everBrought = obsLines.length ? seenIn(obsLines) : new Set(sideRecs);
      enteredByNow = seenIn(battle.log.slice(0, Math.min(battle.log.length, prefix.cutoffAt)));
      candRecs = sideRecs.filter((r) => {
        if (enteredByNow.has(r)) {
          return !r.pokemon.isActive && r.pokemon.fainted === backMember.fainted && r.pokemon.status === backMember.status;
        }
        if (everBrought.has(r)) return !backMember.fainted && !backMember.status;
        return everBrought.size < side.pokemon.length && !backMember.fainted && !backMember.status;
      });
    }
    if (!candRecs.length) return null;
    const ownRec = candRecs.find(r => r.pokemon === backMember) || null;
    const ordered = ownRec ? [ownRec, ...(fixedParty ? [] : candRecs.filter(r => r !== ownRec))] : candRecs;
    const expandSets = (r) => {
      const recIdx = recs.indexOf(r);
      const known = r.kn.known;
      const base = r.pokemon.species.baseSpecies;
      const wild = !allKnown && !hasShowteam && !enteredByNow?.has(r)
        && pokeLines.some(l => String(l.split('|')[3] || '').includes(`${base}-*`));
      if (!wild) return [{ set: { ...r.pokemon.set }, recIdx, known }];
      const formes = battle.dex.species.all().filter(sp => sp.baseSpecies === base && !sp.battleOnly && !sp.isNonstandard);
      return formes.length
        ? formes.map(sp => ({ set: { ...r.pokemon.set, species: sp.name }, recIdx, known }))
        : [{ set: { ...r.pokemon.set }, recIdx, known }];
    };
    const items = ordered.flatMap(expandSets);
    return { slot: [side.n, slotIdx], items, shifted: !ownRec, closed: !allKnown && !hasShowteam };
  }

  /**
   * The simulator's BasePower result for a hit whose extra variables are read
   * only before or during `BasePower`, so states that exit `BasePower` alike
   * share one damage row per `(a, d)`.
   */
  function bpSignature(hit, s) {
    return guarded(() => {
      const sp = { pokemon: hit.source, stats: {} };
      const tp = { pokemon: hit.target, stats: {} };
      for (const r of hit.readers) {
        if (!r.bys.some(by => by.startsWith('x'))) continue;
        const pokemon = r.who === 'source' ? hit.source : hit.target;
        const dep = depOf(byPokemon.get(pokemon), r.key);
        const ds = depVars(dep);
        if (!s) {
          (r.who === 'source' ? sp : tp).stats[r.key] = ds.length === 1 && ds[0].own !== undefined ? ds[0].own : ownAt(dep);
          continue;
        }
        const val = (by, j) => (by.startsWith('x') ? s[2 + Number(by.slice(1))] : ownValue(ds[j]));
        (r.who === 'source' ? sp : tp).stats[r.key] = r.bys.length === 2 ? dep.at(val(r.bys[0], 0), val(r.bys[1], 1)) : dep.at(val(r.bys[0], 0));
      }
      const undoPatch = patchAll([sp, tp]);
      const DONE = {};
      const RNG = {};
      let got = null;
      const origPrngRandom = battle.prng.random;
      const undoRng = override(battle.prng, 'random', function (...args) {
        if (calculating) throw RNG;
        return origPrngRandom.apply(this, args);
      });
      const origRunEvent = battle.runEvent;
      const undoRun = override(battle, 'runEvent', function (eventid, ...args) {
        const res = origRunEvent.call(this, eventid, ...args);
        if (eventid === 'BasePower') {
          const mv = args[2];
          got = [
            'bp', res, mv?.basePower ?? '', mv?.type ?? '', mv?.category ?? '',
            mv?.hasSheerForce ? 1 : 0, mv?.basePowerBoosted ? 1 : 0,
            mv?.ignoreDefensive ? 1 : 0, mv?.critRatio ?? '', mv?.willCrit ? 1 : 0,
            mv?.overrideOffensiveStat ?? '', mv?.overrideDefensiveStat ?? '',
            mv?.flags ? JSON.stringify(mv.flags) : '',
          ].join('|');
          throw DONE;
        }
        return res;
      });
      try {
        restoreItems(hit.items);
        const out = withRoll(0, () => onMove(hit, move => {
          calculating++;
          try { return hit.getDamage.call(actions, hit.source, hit.target, move, true); } finally { calculating--; }
        }), hit.draws);
        return `early|${out}`;
      } catch (e) {
        if (e === DONE) return got;
        if (e === RNG) return 'rng';
        throw e;
      } finally {
        undoRun();
        undoRng();
        undoPatch();
        restoreItems(hit.items);
      }
    });
  }

  /**
   * What one real damage calculation depends on, and its value for every
   * surviving stat. Computed before the real result lands, in the real position.
   */
  function analyseHit(source, target, move, clone, crit, real, items, getDamage, draws, hpBefore, blockedBySub, prepared = null) {
    const S = byPokemon.get(source);
    const T = byPokemon.get(target);
    const ord = prepared?.ord ?? hitOrdinal++;
    const hit = { S, T, source, target, move, clone, crit, real, items, getDamage, draws, ord, supported: false, hitData: carriedHitData(move, target) };
    clone.willCrit = crit;
    if (!T.chain) initChain(T);
    const what = `${named(S)}'s ${clone.name} hit ${named(T)}`;
    const unshown = unshownMoveChoices.get(move);
    if (unshown) {
      hit.natureDeferred = unshown.length > 0;
      note(what, 'a stat-dependent move choice was not shown in the replay, so the hit was not used');
      return hit;
    }

    // Every row below is a dry calculation standing in for the real one. At the
    // stats this replay is running with, the two answer the same question, so
    // the dry one must deal the real damage on the roll the real one took - not
    // merely on some roll, since a boosted low roll and an unboosted high one
    // can share a value. When the copy of the move does not, the real move is
    // used instead; when neither does, the hit is not used at all.
    // Both are asked at the HP the Pokemon had going in: Final Gambit knocks its
    // own user out before it returns that HP as damage.
    const faces = draws.filter(d => d.from === ROLLS && d.to === -1);
    hit.realFace = faces.length === 1 ? faces[0].value : null;
    const fits = row => (faces.length === 1 ? row[faces[0].value] === real : row.includes(real));
    const goingIn = [...hpBefore].filter(([p, hp]) => p.hp !== hp).map(([pokemon, hp]) => ({ pokemon, hp }));
    // Whether a dry run stands in for this hit, and what it reads, is asked of
    // the rebuild's own items and abilities: what any other would have dealt
    // is asked below, under each (`hiddenAlternatives`).
    hiddenSafe++;
    let check;
    try {
    check = memo(`check|${ord}`, () => {
      if (fits(dryRow(hit, goingIn, new Map()))) return 'copy';
      hit.onReal = true;
      try {
        return fits(dryRow(hit, goingIn, new Map())) ? 'real' : 'none';
      } finally {
        hit.onReal = false;
      }
    });
    } finally {
      hiddenSafe--;
    }
    if (check === 'none') {
      note(what, 'no dry calculation reproduced the real damage, so the hit was not used');
      return hit;
    }
    if (check === 'real') {
      hit.onReal = true;
      note(what, 'the copied move did not reproduce the real damage, so the real move was used');
    }

    const wrapBp = (m, getStage, setStage) => {
      const cb = m?.basePowerCallback;
      if (typeof cb !== 'function') return () => {};
      m.basePowerCallback = function (...args) {
        const prev = getStage();
        setStage('bp');
        try { return cb.apply(this, args); } finally { setStage(prev); }
      };
      return () => { m.basePowerCallback = cb; };
    };

    hiddenSafe++;
    let shape;
    try {
    shape = natureMemo(`hit|${ord}${passKey}${natureHits ? `|nature${natureFocus ? `:${natureFocus}` : ''}` : ''}`, () => {
      // Which stats and HP stages the calculation reads, observed rather than
      // assumed: Body Press, Foul Play and Psyshock read something else, and
      // Wonder Room swaps.
      const reads = [];
      const readStages = [];
      const sStages = new Set();
      const tStages = new Set();
      let stage = 'pre';
      let enteredMod = false;
      let allEnteredMod = true;
      let trackingReads = true;
      const undo = [];
      let pastBp = false;
      let sawBp = false;
      let dryExtraDraw = false;
      const origPrngRandom = battle.prng.random;
      undo.push(override(battle.prng, 'random', function (from, to) {
        if (calculating && st.dry && !(from === ROLLS && to === undefined)) dryExtraDraw = true;
        return origPrngRandom.call(this, from, to);
      }));
      const origHitGetDamage = hit.getDamage;
      undo.push(override(hit, 'getDamage', function (s, t, m, sup) {
        const un = wrapBp(m, () => stage, v => { stage = v; });
        try { return origHitGetDamage.call(this, s, t, m, sup); } finally { un(); }
      }));
      const origRunEvent = battle.runEvent;
      undo.push(override(battle, 'runEvent', function (eventid, ...args) {
        if (!calculating) return origRunEvent.call(this, eventid, ...args);
        const prev = stage;
        if (eventid === 'BasePower' && prev === 'pre') stage = 'bp';
        else if ((eventid === 'ModifyAtk' || eventid === 'ModifySpA') && prev === 'between') stage = 'atk';
        else if ((eventid === 'ModifyDef' || eventid === 'ModifySpD') && prev === 'between') stage = 'def';
        else if (stage !== 'mod' && stage !== 'bp' && stage !== 'atk' && stage !== 'def') stage = 'other';
        try {
          const res = origRunEvent.call(this, eventid, ...args);
          if (trackingReads && eventid === 'BasePower') { sawBp = true; pastBp = true; }
          return res;
        } finally {
          stage = eventid === 'BasePower' && prev === 'pre' ? 'between' : prev;
        }
      }));
      const origActMod = actions.modifyDamage;
      undo.push(override(actions, 'modifyDamage', function (...args) {
        enteredMod = true;
        const prev = stage;
        stage = 'mod';
        try { return origActMod.call(this, ...args); } finally { stage = prev; }
      }));
      for (const p of new Set([source, target])) {
        const calc = p.calculateStat;
        const get = p.getStat;
        undo.push(override(p, 'calculateStat', function (stat, ...rest) {
          const id = toID(stat);
          if (trackingReads) reads.push([p, id, pastBp]);
          if (calculating) readStages.push([p, id, stage]);
          return calc.call(this, stat, ...rest);
        }));
        undo.push(override(p, 'getStat', function (stat, ...rest) {
          const id = toID(stat);
          if (trackingReads) reads.push([p, id, pastBp]);
          if (calculating) readStages.push([p, id, stage]);
          return get.call(this, stat, ...rest);
        }));
        for (const prop of ['hp', 'maxhp', 'baseMaxhp']) {
          const u = watchProp(p, prop, () => { if (calculating && !livenessDepth) (p === source ? sStages : tStages).add(stage); });
          if (u) undo.push(u);
        }
      }
      // Beat Up's power is read off the set of each Pokemon it calls on, and
      // who stands in the back of the party, and where, is a choice the
      // replay never shows: the rebuild's is one guess among others.
      const back = new Set();
      for (const p of battle.sides.flatMap(side => side.pokemon)) {
        const own = Object.getOwnPropertyDescriptor(p, 'set');
        if (p.isActive || !own || !('value' in own)) continue;
        Object.defineProperty(p, 'set', { configurable: true, enumerable: own.enumerable, get() { if (calculating) back.add(p); return own.value; }, set(v) { own.value = v; } });
        undo.push(() => Object.defineProperty(p, 'set', own));
      }
      // No log shows a happiness either, and Return goes by it.
      let happy = false;
      for (const p of new Set([source, target])) {
        if (ev && !byPokemon.get(p)?.kn.known) for (const key of ['hpType', 'hpPower']) {
          const restore = watchProp(p, key, () => { if (calculating) happy = true; });
          if (restore) undo.push(restore);
        }
        const u = !byPokemon.get(p)?.kn.known && watchProp(p, 'happiness', () => { if (calculating) happy = true; });
        if (u) undo.push(u);
      }
      // Nor which move an attacking Z-Move was made from, whose power and
      // category it takes on, unless a sheet leaves only one.
      const based = (move.isZ || move.isMax) && !settledBase(source, move);
      const runShape = (patches) => {
        stage = 'pre';
        enteredMod = false;
        const out = dryRow(hit, patches, new Map());
        if (!enteredMod) allEnteredMod = false;
        return out;
      };
      let base;
      let targetHp = false;
      let sourceHp = false;
      // Trying positive HP on a user already queued to faint before
      // getDamage puts its ability back among the active handlers.
      const queued = p => p.faintQueued && hpBefore.get(p) === 0;
      try {
        base = runShape([]);
        trackingReads = false;
        // HP matters to Water Spout, Multiscale, Brine, pinch abilities, and max
        // HP to a one-hit knockout. Ask rather than list: the row either moves
        // with them or it does not.
        const probe = p => queued(p) ? [] : [...new Set([p.maxhp, p.maxhp - 1, Math.ceil(p.maxhp / 2),
          Math.floor(p.maxhp / 2), Math.floor(p.maxhp / 3), Math.floor(p.maxhp / 4), 1])].filter(h => h >= 1);
        const changes = p => {
          let moved = false;
          for (const h of probe(p)) if (!sameRow(runShape([{ pokemon: p, hp: h }]), base)) moved = true;
          if (!sameRow(runShape([{ pokemon: p, maxhp: p.maxhp + 1 }]), base)) moved = true;
          return moved;
        };
        const moves = (p, stages) => {
          if (stages.size || p.hp <= 0) return changes(p);
          if (VERIFY_ROWS && checkRow(() => changes(p))) {
            throw new Error(`HP probe moved ${what} without reading ${p.name}'s HP`);
          }
          return false;
        };
        targetHp = moves(target, tStages);
        sourceHp = moves(source, sStages);
      } finally {
        for (const u of undo.reverse()) u();
      }

      const physical = clone.category === 'Physical';
      const wantDef = clone.overrideDefensiveStat || (physical ? 'def' : 'spd');
      const shaped = source !== target && clone.overrideDefensivePokemon !== 'source';
      const vars = new Map();
      const readList = [];
      const moved = new Set();
      const unresolvedNature = new Set();
      let missingDep = false;
      for (const [p, s, afterBp] of reads) {
        const rec = byPokemon.get(p);
        const key = roomStat(s);
        const dep = damageDep(rec, key);
        if (!dep) {
          missingDep = true;
          (rec.unmapped.has(key) ? moved : unresolvedNature).add(label(rec));
          continue;
        }
        if (dep.variants) unresolvedNature.add(label(rec));
        const ds = depVars(dep);
        if (!ds.length) continue;
        for (const d of ds) {
          const v = `${d.owner.id}|${d.stat}`;
          if (!vars.has(v)) vars.set(v, { owner: d.owner.id, stat: d.stat, preBp: false, postBp: false });
          const entry = vars.get(v);
          if (afterBp) entry.postBp = true; else entry.preBp = true;
        }
        const who = p === source ? 'source' : 'target';
        if (!readList.some(r => r.who === who && r.key === key)) readList.push({ who, key, ds });
      }
      const isDim = x => x.stat === 'def' || x.stat === 'spd';
      const dims = [...vars.values()].filter(x => x.owner === T.id && isDim(x));
      const others = [...vars.values()].filter(x => !dims.includes(x));
      const offVar = others.find(x => x.owner === S.id && (x.stat === 'atk' || x.stat === 'spa'))
        || others.find(x => x.stat === 'atk' || x.stat === 'spa')
        || others.find(x => FLAT.includes(x.stat))
        || others[0] || null;
      const extraVars = others.filter(x => x !== offVar);
      // If the maximum still matters, the live HP histories cannot
      // pair its alternatives with a queued faint's fixed zero.
      const supportedShape = shaped && !moved.size && dims.length <= 1 && others.length <= 3
        && !(sourceHp && queued(source) || targetHp && queued(target))
        && (!offVar || FLAT.includes(offVar.stat) || offVar.owner !== T.id);
      const def = dims[0]?.stat || roomStat(wantDef);
      const off = offVar ? offVar.stat : null;
      const extras = extraVars.map(x => ({ owner: x.owner, stat: x.stat }));
      const byOf = (d) => {
        const x = vars.get(`${d.owner.id}|${d.stat}`);
        if (x === offVar) return 'a';
        const xIdx = extraVars.indexOf(x);
        return xIdx >= 0 ? `x${xIdx}` : 'd';
      };
      const readers = readList.map(r => ({ who: r.who, key: r.key, bys: r.ds.map(byOf) }));

      const statStages = { a: new Set(), d: new Set(), x: new Set() };
      for (const [p, s, st] of readStages) {
        const who = p === source ? 'source' : 'target';
        const key = roomStat(s);
        const r = readers.find(q => q.who === who && q.key === key);
        if (r) {
          for (const b of r.bys) statStages[b.startsWith('x') ? 'x' : b].add(st);
        }
      }
      const statIn = stages => stages.some(st => statStages.a.has(st) || statStages.d.has(st) || statStages.x.has(st));
      const usesModify = allEnteredMod;
      const sHasAtk = sStages.has('atk');
      const sPurePre = usesModify
        && [...sStages].every(st => st === 'bp' || st === 'atk')
        && (!sStages.has('bp') || (!tStages.has('bp') && !statStages.a.has('bp') && !statStages.d.has('bp')))
        && (!sHasAtk || (!tStages.has('atk') && !statStages.a.has('atk') && !statStages.d.has('atk')))
        && !statIn(['pre', 'def', 'mod', 'other']);
      // One stat per unresolved Pokemon. A pair of independently chosen
      // natures with two stats from the same Pokemon would lose that link.
      // A power callback runs inside each simulator row. With no HP
      // reads it needs no HP axis. Otherwise the source probe must cover
      // base power and any attack modifier together. The same stat-read
      // guard below applies with or without a callback.
      const powerCovered = !clone.basePowerCallback || (!tStages.size
        && (!sStages.size || (sourceHp && sPurePre && sStages.has('bp'))));
      let natureUnion = false;
      if (natureHits && unresolvedNature.size && !missingDep && !blockedBySub && !extraVars.length && !back.size && !targetHp
        && (!sourceHp || sPurePre)
        && !hit.onReal && !dryExtraDraw && usesModify
        && powerCovered && !statIn(['pre', 'bp', 'atk', 'def', 'mod', 'other'])
        && readList.every(r => r.ds.length === 1)) {
        const open = readList.flatMap(r => r.ds.filter(d => d.variants));
        natureUnion = open.length > 0 && new Set(open.map(d => d.owner)).size === open.length
          && (!natureFocus || [...vars.values()].some(x => x.owner === natureFocus));
      }
      const supported = supportedShape && (!unresolvedNature.size || natureUnion);
      const modReadsSourceOrStat = sStages.has('mod') || statIn(['mod']);
      const tOnlyMod = usesModify && !modReadsSourceOrStat && [...tStages].every(st => st === 'mod')
        && !statIn(['pre', 'bp', 'atk', 'def', 'other']);
      const tPureBp = usesModify && [...tStages].every(st => st === 'bp')
        && !sStages.has('bp') && !statIn(['pre', 'bp', 'atk', 'def', 'mod', 'other']);

      // A damage callback that reads no stat and no HP hands on an amount the
      // battle kept from earlier - Counter, Mirror Coat, Metal Burst and
      // Comeuppance return what the user was dealt. That amount was the
      // replay's own, and another spread would have been dealt another.
      const carried = !!clone.damageCallback && !reads.length && !targetHp && !sourceHp && !draws.length;

      // When a non-active party member's `.set` was read, evaluate across every
      // eligible member on that side's sheet unless an unknown set field of that
      // bench slot is read.
      let backSlot = null;
      let backSets = null;
      let backKnown = null;
      let backClosed = false;
      let backProps = null;
      let backGroupMasks = null;
      let backShifted = false;
      if (supported && !carried && back.size === 1) {
        const backMember = [...back][0];
        const info = backCandidates(backMember);
        if (info && info.items.length <= 32) {
          const tracker = { props: new Set(), unsafe: false };
          for (const { set: cSet, known } of info.items) {
            dryRow(hit, [{ pokemon: backMember, set: watchBackSet(cSet, known, info.closed, tracker) }], new Map());
            if (tracker.unsafe) break;
          }
          if (!tracker.unsafe) {
            const readProps = [...tracker.props].sort();
            const dedup = new Map();
            for (const { set: cSet, recIdx, known } of info.items) {
              const sig = JSON.stringify(readProps.map(p => [p, cSet[p]]));
              let grp = dedup.get(sig);
              if (!grp) { grp = { set: cSet, known: true, mask: 0 }; dedup.set(sig, grp); }
              grp.known = grp.known && known;
              if (recIdx >= 0 && recIdx < 30) grp.mask |= (1 << recIdx);
            }
            if (dedup.size > 0 && dedup.size <= 12) {
              const groups = [...dedup.values()];
              backSlot = info.slot;
              backSets = groups.map(g => g.set);
              backKnown = groups.map(g => g.known);
              backClosed = info.closed;
              backProps = readProps;
              backGroupMasks = groups.map(g => g.mask);
              backShifted = info.shifted;
            }
          }
        }
      }
      const backBlocked = back.size > 0 && !backSets;
      const bpOnly = supported && !carried && !back.size && extras.length === 2 && !targetHp && !sourceHp
        && sawBp && !clone.damageCallback && !clone.ohko && !clone.damage
        && !dryExtraDraw && draws.filter(d => d.from === ROLLS).length <= 1
        && extraVars.every(x => !x.postBp)
        && (!offVar || !offVar.preBp)
        && dims.every(x => !x.preBp);
      return {
        off, offOwner: offVar?.owner ?? null, extras,
        def, readers, supported: supported && !carried && !backBlocked && !happy && !based, carried, natureUnion, happy, based,
        moved: [...moved], unresolvedNature: [...unresolvedNature], targetHp, sourceHp, back: backBlocked,
        backSlot, backSets, backKnown, backClosed, backProps, backGroupMasks, backShifted, bpOnly,
        usesModify, sHasAtk, sPurePre, modReadsSourceOrStat, tOnlyMod, tPureBp,
        // No stat a row is handed is read but where the attacking and defending
        // stats are worked out: the rows of one target and source state differ in
        // nothing else, so what follows the base damage is theirs to share.
        pairShares: usesModify && !statIn(['pre', 'mod', 'other']),
        preNoAD: !statStages.a.has('pre') && !statStages.d.has('pre') && !statStages.a.has('other') && !statStages.d.has('other'),
        bpNoAD: !statStages.a.has('pre') && !statStages.d.has('pre') && !statStages.a.has('bp') && !statStages.d.has('bp')
          && !statStages.a.has('other') && !statStages.d.has('other'),
        atkNoD: !statStages.d.has('atk') && !statStages.d.has('pre') && !statStages.d.has('other'),
        atkNoA: !statStages.a.has('atk'),
        defNoA: !statStages.a.has('def') && !statStages.a.has('pre') && !statStages.a.has('other'),
        defNoD: !statStages.d.has('def'),
        modNoAD: usesModify && !statStages.a.has('mod') && !statStages.d.has('mod')
          && !statStages.a.has('pre') && !statStages.d.has('pre')
          && !statStages.a.has('other') && !statStages.d.has('other'),
      };
    });
    } finally {
      hiddenSafe--;
    }
    Object.assign(hit, shape);
    const deferNature = () => {
      hit.natureDeferred = true;
      note(what, `${hit.unresolvedNature.join(' and ')} had an unresolved nature, so this pass did not read the hit`);
    };
    if (hit.bpOnly) {
      hiddenSafe++;
      try {
        if (!String(bpSignature(hit, null)).startsWith('bp|')) hit.bpOnly = false;
      } finally {
        hiddenSafe--;
      }
    }
    if (hit.moved.length) note(what, `${hit.moved.join(' and ')} had a stat it read moved where no one candidate value says what it became, so it was not used`);
    if (hit.unresolvedNature.length && !hit.supported) deferNature();
    if (hit.back) note(what, 'its power was read off a Pokemon in the back of the party, whose place there the replay does not show, so it was not used');
    if (hit.happy) note(what, 'its power goes by a happiness the replay does not show, so it was not used');
    if (hit.based) note(what, 'its power goes by the move it was made from, which the replay does not show, so it was not used');
    if (!hit.supported) return hit;

    // An item or ability the log never showed, on a Pokemon on the field: the
    // hit is read under each that could have changed it (`hiddenAlternatives`),
    // every row the union of theirs.
    if (hiddenSlots.length && !prepared) {
      // One that readied the move (Sheer Force, Pixilate, a Choice item) may
      // have readied it otherwise, and the rows start from the move as the
      // rebuild readied it.
      // A hit no `useMove` readied (Future Sight's, a delayed one) was readied
      // where nothing was recorded: any Pokemon in it with an item or ability
      // the log never showed, on the field or not, sets it aside.
      if (!hitPrep && [...hiddenSlots, ...liveSlots()].some(slot => slot.rec.pokemon === source || slot.rec.pokemon === target)) {
        hit.supported = false;
        count('hits readied outside a move used, with an unshown item or ability in them');
        note(what, 'its move was readied where no item or ability it could have bore on was recorded, so it was not used');
        return hit;
      }
      hit.liveAt = liveSlots();
      const readied = hitPrep || new Map();
      const isolated = prepLooked?.tests;
      let passed = false;
      const prepares = (slot, id) => {
        if (bearing(slot, id, readied, true)) return true;
        const p = slot.rec.pokemon;
        const tests = isolated?.get(p);
        if (!id || !tests) return false;
        const info = infoOf(slot.kind, id);
        for (const [name, test] of tests) {
          if (!info.handlerNames.includes(name)) continue;
          if (test.move !== move || info.unknownCond || info.conds.length ||
              !passedTest(name, resolveCallback(p, info.effect, name), test)) return true;
          passed = true;
        }
        return false;
      };
      // Any Pokemon's, not only the user's or the target's: a third one's
      // ability can decide the weather Weather Ball is readied in.
      // Also the one that the move used up before it hit (Natural Gift): nobody holds it any more.
      const preparedBy = [...prepLooked?.unshown || [], ...liveSlots()].find(slot => [...slot.ids, toID(slot.kind === 'item' ? ownReadItem(slot.rec.pokemon) : ownReadAbility(slot.rec.pokemon))]
        .some(id => prepares(slot, id)));
      if (preparedBy) {
        hit.supported = false;
        if (natureHits && (!natureFocus || S.id === natureFocus || T.id === natureFocus) && !blockedBySub && prepLooked?.start &&
            (prepLooked.hits === 1 || ev && T.kn.known && move.spreadHit)) {
          hit.preparation = prepLooked;
          return hit;
        }
        count(`hits an unshown ${preparedBy.kind} could have readied otherwise`);
        if (HIDDEN_DEBUG) {
          const names = [...(readied.get(preparedBy.rec.pokemon) || [])];
          const by = [...preparedBy.ids, toID(preparedBy.kind === 'item' ? ownReadItem(preparedBy.rec.pokemon) : ownReadAbility(preparedBy.rec.pokemon))]
            .filter(id => id && bearing(preparedBy, id, readied, true))
            .map(id => `${id}(${names.filter(n => infoOf(preparedBy.kind, id).effect[n] != null).join(',')})`);
          process.stderr.write(`[readied] ${hit.clone?.name} ${preparedBy.rec.id} ${preparedBy.kind}: ${by.join(' ')}\n`);
        }
        note(what, 'an item or ability the log never showed could have readied the move otherwise, so it was not used');
        return hit;
      }
      const alts = memoAlts(`halts|${ord}`, hit.liveAt, () => hiddenAlternatives(
        () => dryRow(hit, goingIn, new Map()), hit.liveAt, undefined, false, passed && ev));
      // As with a replayed preparation, leave a larger table open.
      if (passed && (alts?.length > PREPARED_LIMIT || natureHits.linkedOrigins?.has(T.id))) {
        hit.supported = false;
        return hit;
      }
      if (alts === false || (alts && hit.backSets)) {
        hit.supported = false;
        note(what, 'an item or ability the log never showed could have changed it in a way a dry run cannot ask, so it was not used');
        return hit;
      }
      // The rows move only what the rebuild's own calculation read (`shape`):
      // HP or a stat only another reads (Swarm, a pinch Berry) would be read
      // at the rebuild's, so a hit where one does is set aside.
      if (alts && readsMore(hit, alts, goingIn)) {
        hit.supported = false;
        count('hits an unshown item or ability reads more of');
        note(what, 'an item or ability the log never showed could have read an HP or a stat the rebuild did not, so it was not used');
        return hit;
      }
      // A shared HP class must hold under every assignment. The source
      // probe below sees just the current equipment.
      if (alts && hit.natureUnion && hit.sourceHp) {
        hit.supported = false;
        deferNature();
        return hit;
      }
      hit.alts = alts;
      if (alts) hit.bpOnly = false;
    }

    // The attacking stat is a flat domain (Attack, Special Attack) or, for Body
    // Press, a dimension of the user's joint key.
    const A = hit.offOwner ? byId.get(hit.offOwner) : S;
    hit.A = A;
    hit.offDim = hit.off === 'def' || hit.off === 'spd';
    if (hit.offDim && !A.chain) initChain(A);
    hit.aVals = !hit.off || A.kn.known ? [0]
      : hit.offDim ? [...new Set([...A.chain.keys()].map(k => KEY_DIM[hit.off][k]))].sort((x, y) => x - y)
        : aliveOf(A.flat[hit.off]);
    const dVals = new Set();
    const tStates = new Map();
    for (const [k, hs] of T.chain) {
      dVals.add(KEY_DIM[hit.def][k]);
      if (hit.targetHp) for (const h of hs) tStates.set(KEY_HP[k] * HP_BITS + h, [KEY_HP[k], h]);
    }
    // The source states: the HP the attacker could be on, when the hit reads
    // it, and the values of the extra candidates, when there are any - each as
    // `[maxhp, hp, ...xs]`, null where the hit reads no such thing.
    const exObjs = hit.extras.map((ex) => {
      const R = byId.get(ex.owner);
      const dim = !FLAT.includes(ex.stat);
      if (dim && !R.chain) initChain(R);
      const vals = dim ? [...new Set([...R.chain.keys()].map(k => KEY_DIM[ex.stat][k]))] : aliveOf(R.flat[ex.stat]);
      return { rec: R, stat: ex.stat, dim, vals };
    });
    const rawStates = [];
    if (hit.sourceHp || exObjs.length) {
      if (!S.chain) initChain(S);
      // Each state once, told apart by a number: an HP or a max HP is below
      // HP_BITS and a candidate value below SPAN, null counted as one more.
      const seen = new Set();
      const idOf = (M, h, x0, x1) => (((M === null ? 0 : M + 1) * (HP_BITS + 1) + (h === null ? 0 : h + 1)) * (SPAN + 1)
        + (x0 === undefined ? 0 : x0 + 1)) * (SPAN + 1) + (x1 === undefined ? 0 : x1 + 1);
      const readsKey = hit.sourceHp || exObjs.some(eo => eo.rec === S && eo.dim);
      for (const [k, hs] of S.chain) {
        const M = hit.sourceHp ? maxHp(S, KEY_HP[k]) : null;
        const lists = exObjs.map(eo => (eo.rec === S && eo.dim ? [KEY_DIM[eo.stat][k]] : eo.vals));
        for (const h of hit.sourceHp ? hs : [null]) {
          if (!lists.length) {
            const id = idOf(M, h);
            if (!seen.has(id)) { seen.add(id); rawStates.push([M, h]); }
          } else if (lists.length === 1) {
            for (const x0 of lists[0]) {
              const id = idOf(M, h, x0);
              if (!seen.has(id)) { seen.add(id); rawStates.push([M, h, x0]); }
            }
          } else {
            for (const x0 of lists[0]) for (const x1 of lists[1]) {
              const id = idOf(M, h, x0, x1);
              if (!seen.has(id)) { seen.add(id); rawStates.push([M, h, x0, x1]); }
            }
          }
        }
        // Without a source key or HP read every key has exactly the
        // same lists. Still require at least one key before using them.
        if (!readsKey) break;
      }
    }
    const targetStates = hit.targetHp ? [...tStates.values()] : [null];
    hit.sMembers = null;
    hit.sKeys = null;
    const combinations = n => n * Math.max(1, hit.aVals.length) * Math.max(1, dVals.size)
      * targetStates.length * Math.max(1, hit.backSets?.length || 1);
    if (prepared && combinations(Math.max(1, rawStates.length)) * prepared.assignments > 8192) {
      hit.supported = false;
      return hit;
    }
    const limit = 131072;
    // For hits over budget, compare the actual stored values passed to dryRow. If a reader also
    // needs a row axis its value can change there, so keep its states apart.
    const extraReaders = hit.readers.filter(r => r.bys.some(by => by.startsWith('x')));
    const groupStats = !hit.bpOnly && combinations(rawStates.length) > limit && !hit.sourceHp && hit.extras.length === 2 && extraReaders.length &&
      extraReaders.every(r => r.bys.every(by => by.startsWith('x')));
    const extraStats = groupStats && extraReaders.map(r => ({
      dep: depOf(r.who === 'source' ? S : T, r.key),
      cols: r.bys.map(by => 2 + Number(by.slice(1))),
    }));
    if ((hit.bpOnly || groupStats) && rawStates.length) {
      const groups = new Map();
      let ok = true;
      for (const tup of rawStates) {
        const sig = groupStats ? `stats|${extraStats.map(({ dep, cols }) => dep.at(...cols.map(c => tup[c]))).join(':')}`
          : natureMemo(`bp|${ord}|${tup[2]}|${tup[3]}${passKey}`, () => bpSignature(hit, tup));
        if (!groupStats && !String(sig).startsWith('bp|')) { ok = false; break; }
        let g = groups.get(sig);
        if (!g) { g = { rep: tup, sig, members: [] }; groups.set(sig, g); }
        g.members.push(tup);
      }
      if (ok) {
        const list = [...groups.values()];
        hit.sStates = list.map(g => g.rep);
        hit.sMembers = list.map(g => g.members);
        hit.sKeys = list.map(g => g.sig);
      } else {
        hit.bpOnly = false;
        hit.sStates = rawStates;
      }
    } else {
      hit.sStates = rawStates.length ? rawStates : [null];
    }
    if (hit.extras.length >= 2) {
      const combos = combinations(hit.sStates.length);
      if (combos > limit) {
        hit.supported = false;
        note(what, `it depends on ${combos} combinations of Stat Points, more than are run, so it was not used`);
        return hit;
      }
    }
    {
      const joint = new Set([S.id, T.id, A.id, ...hit.extras.map(x => x.owner)].filter(id => id && !byId.get(id)?.kn.known));
      for (const id of joint) for (const oid of joint) if (oid !== id) byId.get(id).partners.add(oid);
    }
    if (hit.extras.length) {
      const involved = new Set([S.id, T.id, A.id, ...hit.extras.map(x => x.owner)].filter(id => id && !byId.get(id)?.kn.known));
      if (involved.size > 1) {
        for (const id of involved) {
          const r = byId.get(id);
          for (const oid of involved) if (oid !== id) r.coupled.add(oid);
        }
      }
    }
    hit.backUncertain = !!(hit.backSets && (hit.backSets.length > 1 || hit.backShifted)) || !!hit.alts;
    const backPokemon = hit.backSlot ? battle.sides[hit.backSlot[0]]?.pokemon[hit.backSlot[1]] : null;
    if (hit.backSlot && !backPokemon) {
      hit.supported = false;
      return hit;
    }

    hit.sStatesSig = hit.sStates[0] === null ? '-'
      : hit.sKeys ? hit.sKeys.join(',')
        : hit.sStates.map(s => s.join(':')).join(',');

    const checkHiddenRows = verifyHidden() && hit.liveAt?.length > 0;
    // A verification pass on open natures needs the very same shared
    // rows as the normal reading. Ask about each patch after lookup,
    // including patches whose rows came from an earlier pass.
    const referenceRows = hit.alts || (checkHiddenRows && (ev || !hit.natureUnion));
    const canonAssign = alt => alt.map(([slot, id]) => [slot.rec.id, slot.kind, id])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    const patchShape = `${hit.readers.map(r => `${r.who}:${r.key}`).join(',')}|${hit.targetHp ? 1 : 0}${hit.sourceHp ? 1 : 0}`;
    const patchKey = patches => JSON.stringify(patches.map(p => [p.pokemon === source ? 0 : p.pokemon === target ? 1 : p.pokemon.fullname, p.stats, p.maxhp, p.hp]));
    // Under `--verify hidden` on a prepared branch, record every raw patch row
    // evaluated so `preparedMoveChange` can verify alternatives directly against
    // the exact rows and reuse verified patch coverage across nature passes.
    const vhRows = prepared && verifyHidden() ? (hit.vhRows = new Map()) : null;
    // Check an actual stat row against every single hidden item and ability,
    // including the ones the lookup probe found irrelevant. Batch across rows
    // so each (slot, id) takes one battle snapshot via `rowRun`, and reuse
    // verified damage unions across passes on the same `inputLog` (`rawCache`).
    const canCacheVerified = checkHiddenRows && !hit.backSets && !ev && !readTraining && !checkingHidden && !hiddenTaint && !hit.onReal;
    const verifiedBucket = canCacheVerified ? alternativeRows(rawCache, JSON.stringify([
      'vhRow', ord, S.id, T.id, move.id, crit, prepared && canonAssign(prepared.assign), prepared?.startKey || '',
      hit.liveAt.map(s => [s.rec.id, s.kind, s.rec.pokemon[s.kind === 'item' ? 'item' : 'ability'], s.ids]),
    ])) : null;
    const pendingVerify = [];
    const pendingVerifyKeys = new Set();
    const verifyAltsNow = (out, patches) => {
      if (!checkHiddenRows) return out;
      const have = new Set(out);
      hiddenSafe++;
      try {
        for (const slot of hit.liveAt) {
          for (const id of slot.ids) {
            if (hasItemClause && slot.kind === 'item' && id
              && hit.liveAt.some(s2 => s2 !== slot && s2.kind === 'item' && s2.rec.side === slot.rec.side && ownReadItem(s2.rec.pokemon) === id)) continue;
            const got = verifyAlternatives(() => withHidden([[slot, id]], () => dryRow(hit, patches, new Map())));
            const miss = got.find(x => !have.has(x));
            if (miss !== undefined) throw new Error(`${what}: ${slot.rec.id}'s ${slot.kind} ${id || 'none'} deals ${miss}, outside the rows read under the hidden alternatives`);
          }
        }
      } finally {
        hiddenSafe--;
      }
      return out;
    };
    const queueVerifyAlts = (out, patches) => {
      if (!checkHiddenRows) return out;
      if (hit.backSets) return verifyAltsNow(out, patches);
      const vKey = patchKey(patches);
      const cachedUnion = !hiddenTaint && !checkingHidden ? verifiedBucket?.rows?.get(vKey) : null;
      if (cachedUnion) {
        const have = new Set(out);
        if (cachedUnion.every(x => have.has(x))) return out;
        // Cached union contains a damage outside `out`: run live to report the exact slot/id.
        return verifyAltsNow(out, patches);
      }
      if (!pendingVerifyKeys.has(vKey)) {
        pendingVerifyKeys.add(vKey);
        pendingVerify.push({ vKey, patches, have: new Set(out), union: verifiedBucket?.rows ? new Set() : null });
      }
      return out;
    };
    const flushVerifyAlts = () => {
      if (!pendingVerify.length) return;
      hiddenSafe++;
      try {
        for (const slot of hit.liveAt) {
          for (const id of slot.ids) {
            if (hasItemClause && slot.kind === 'item' && id
              && hit.liveAt.some(s2 => s2 !== slot && s2.kind === 'item' && s2.rec.side === slot.rec.side && ownReadItem(s2.rec.pokemon) === id)) continue;
            withHidden([[slot, id]], () => {
              const prevRun = rowRun;
              rowRun = { restore: null, depth: state.dry + 1 };
              try {
                for (let pi = 0; pi < pendingVerify.length; pi++) {
                  const item = pendingVerify[pi];
                  const got = verifyAlternatives(() => dryRow(hit, item.patches, new Map()));
                  const miss = got.find(x => !item.have.has(x));
                  if (miss !== undefined) {
                    throw new Error(`${what}: ${slot.rec.id}'s ${slot.kind} ${id || 'none'} deals ${miss}, outside the rows read under the hidden alternatives`);
                  }
                  if (item.union) for (let k = 0; k < got.length; k++) item.union.add(got[k]);
                }
              } finally {
                rowRun = prevRun;
              }
            });
          }
        }
        if (verifiedBucket?.rows && !hiddenTaint && !checkingHidden) {
          for (let pi = 0; pi < pendingVerify.length; pi++) {
            const item = pendingVerify[pi];
            if (!item.union || verifiedBucket.state.remaining <= 0) continue;
            const arr = [...item.union];
            verifiedBucket.state.remaining -= 216 + 2 * item.vKey.length + 16 * arr.length;
            verifiedBucket.rows.set(item.vKey, arr);
          }
        }
      } finally {
        pendingVerify.length = 0;
        pendingVerifyKeys.clear();
        hiddenSafe--;
      }
    };
    const canCacheAlts = !ev && !readTraining && hit.alts && !checkingHidden && !hiddenTaint && !hit.onReal;
    const altBuckets = canCacheAlts
      ? hit.alts.map(alt => alternativeRows(rawCache, JSON.stringify([
        ord, S.id, T.id, move.id, crit, canonAssign(alt), prepared && canonAssign(prepared.assign), prepared?.startKey || '',
      ])))
      : null;
    const canPureAlts = canCacheAlts && rawCache !== pureCache;
    let pureAltBuckets = null;
    const getPureAltBucket = i => {
      if (!canPureAlts) return null;
      if (!pureAltBuckets) {
        pureAltBuckets = new Array(hit.alts.length).fill(null);
        const first = hit.alts[0];
        const sameSlots = first && hit.alts.every(alt => alt.length === first.length && alt.every(([s], k) => s === first[k][0]));
        if (sameSlots) {
          const masked = new Map();
          for (const [slot] of first) {
            let kinds = masked.get(slot.rec.pokemon);
            if (!kinds) masked.set(slot.rec.pokemon, kinds = new Set());
            kinds.add(slot.kind);
          }
          const baseSig = internHitSig(buildHitSig(source, target, hit, masked), pureCache);
          for (let j = 0; j < hit.alts.length; j++) {
            pureAltBuckets[j] = alternativeRows(pureCache, `alt|${patchShape}|${baseSig}|${JSON.stringify(canonAssign(hit.alts[j]))}`);
          }
        } else {
          for (let j = 0; j < hit.alts.length; j++) {
            const sig = withHidden(hit.alts[j], () => internHitSig(buildHitSig(source, target, hit), pureCache));
            pureAltBuckets[j] = alternativeRows(pureCache, `alt|${patchShape}|${sig}`);
          }
        }
      }
      return pureAltBuckets[i];
    };
    const storeRow = (bucket, k, row, evCost) => {
      if (bucket?.rows && bucket.state.remaining > 0) {
        bucket.state.remaining -= 216 + 2 * k.length + 16 * row.length;
        bucket.rows.set(k, { row, events: evCost });
      }
    };
    const readAltRow = (patches, posts, stat) => {
      const useBuckets = altBuckets && !hiddenTaint && !checkingHidden;
      const localKey = useBuckets ? JSON.stringify(patches.map(p => [p.stats, p.maxhp, p.hp])) : null;
      let pKey = null;
      const out = [];
      hiddenSafe++;
      try {
        for (let i = 0; i < hit.alts.length; i++) {
          const bucket = useBuckets ? altBuckets[i] : null;
          const localCached = bucket?.rows?.get(localKey);
          const localEarlier = localCached?.row;
          if (localEarlier && !VERIFY_ROWS) {
            count(prepared ? 'prepared class rows reused' : 'hidden class rows reused');
            if (hit.natureUnion) reusedRowEvents += localCached.events;
            for (let j = 0; j < localEarlier.length; j++) out.push(localEarlier[j]);
            continue;
          }
          const pureBucket = useBuckets && canPureAlts ? getPureAltBucket(i) : null;
          if (pureBucket && pKey === null) pKey = patchKey(patches);
          const pureCached = pureBucket?.rows?.get(pKey);
          const pureEarlier = pureCached?.row;
          if (pureEarlier && !VERIFY_ROWS) {
            count(prepared ? 'prepared class rows reused' : 'hidden class rows reused');
            if (hit.natureUnion) reusedRowEvents += pureCached.events;
            if (!localEarlier && !hiddenTaint) storeRow(bucket, localKey, pureEarlier, pureCached.events);
            for (let j = 0; j < pureEarlier.length; j++) out.push(pureEarlier[j]);
            continue;
          }
          const earlier = localEarlier || pureEarlier;
          if (earlier) count(prepared ? 'prepared class rows reused' : 'hidden class rows reused');
          if (earlier && hit.natureUnion) reusedRowEvents += (localCached || pureCached).events;
          const from = bucket || pureBucket ? readingEvents() : 0;
          const row = earlier ? checkRow(() => withHidden(hit.alts[i], () => dryRow(hit, patches, new Map())))
            : withHidden(hit.alts[i], () => dryRow(hit, patches, posts[i]));
          if (localEarlier && (localEarlier.length !== row.length || localEarlier.some((v, k) => row[k] !== v))) {
            throw new Error(`VERIFY_ROWS: hidden class row changed for ${what}`);
          }
          if (pureEarlier && (pureEarlier.length !== row.length || pureEarlier.some((v, k) => row[k] !== v))) {
            throw new Error(`VERIFY_ROWS: pure hidden class row changed for ${what}`);
          }
          if (!hiddenTaint) {
            const evCost = earlier ? (localCached || pureCached).events : readingEvents() - from;
            if (!localEarlier) storeRow(bucket, localKey, row, evCost);
            if (!pureEarlier && pureBucket) storeRow(pureBucket, pKey, row, evCost);
          }
          // EV rows never use either alternative cache above. Keep
          // their original amounts before merging the assignments.
          if (hit.natureAxis?.equipment) for (const { amounts, index } of hit.natureAxis.equipment) {
            const id = hit.alts[i][index][1];
            if (!amounts.has(id)) amounts.set(id, new Map());
            const values = amounts.get(id);
            if (!values.has(stat)) values.set(stat, new Set());
            for (const amount of row) values.get(stat).add(amount);
          }
          for (let j = 0; j < row.length; j++) out.push(row[j]);
        }
      } finally {
        hiddenSafe--;
      }
      return queueVerifyAlts(out, patches);
    };

    // An open nature needs the stat axes even when each actual stat row must
    // run under hidden alternatives or be checked against them.
    if (!hit.backSets && hit.readers.every(r => r.bys.length === 1) && (hit.natureUnion || !referenceRows)) {
      const hitSig = !ev && !referenceRows && !prepared && !hit.onReal ? memo(`hsig|${ord}`, () => internHitSig(buildHitSig(source, target, hit))) : null;
      // A prepared row depends on the replayed assignment and raw stat
      // patches. Share it across hidden pools and natures within
      // the same input log. Each pool still runs the preparation and
      // takes the union of its own rows.
      const assignment = alt => alt.map(([slot, id]) => [slot.rec.id, slot.kind, id]);
      const localShared = !ev && !readTraining && !hit.alts && prepared && hit.natureUnion && !checkingHidden &&
        !hiddenTaint && !hit.onReal && alternativeRows(rawCache, JSON.stringify([
          ord, S.id, T.id, move.id, crit, null, assignment(prepared.assign), prepared.startKey || '',
        ]));
      const canPureShared = !ev && !readTraining && !hit.alts && prepared && rawCache !== pureCache && !checkingHidden &&
        !hiddenTaint && !hit.onReal;
      const shared = Boolean(localShared || canPureShared);
      let pureShared;
      const getPureShared = () => {
        if (pureShared !== undefined) return pureShared;
        pureShared = canPureShared
          ? alternativeRows(pureCache, `prep|${patchShape}|${internHitSig(buildHitSig(source, target, hit), pureCache)}`)
          : null;
        return pureShared;
      };
      const alternativeRow = (patches, run) => {
        if ((!localShared?.rows && !canPureShared) || hiddenTaint || checkingHidden) return run(false);
        const localKey = localShared?.rows ? JSON.stringify(patches.map(p => [p.stats, p.maxhp, p.hp])) : null;
        const localCached = localShared?.rows?.get(localKey);
        const localEarlier = localCached?.row;
        if (localEarlier && !VERIFY_ROWS) {
          count('prepared class rows reused');
          reusedRowEvents += localCached.events;
          return localEarlier;
        }
        const ps = canPureShared ? getPureShared() : null;
        const pKey = ps?.rows ? patchKey(patches) : null;
        const pureCached = ps?.rows?.get(pKey);
        const pureEarlier = pureCached?.row;
        if (pureEarlier && !VERIFY_ROWS) {
          count('prepared class rows reused');
          if (hit.natureUnion) reusedRowEvents += pureCached.events;
          if (!localEarlier && !hiddenTaint && localShared?.rows) storeRow(localShared, localKey, pureEarlier, pureCached.events);
          return pureEarlier;
        }
        const earlier = localEarlier || pureEarlier;
        if (earlier) count('prepared class rows reused');
        if (earlier && hit.natureUnion) reusedRowEvents += (localCached || pureCached).events;
        const from = readingEvents();
        const row = earlier ? checkRow(() => run(true)) : run(false);
        if (localEarlier && (localEarlier.length !== row.length || localEarlier.some((v, i) => row[i] !== v))) {
          throw new Error(`VERIFY_ROWS: hidden class row changed for ${what}`);
        }
        if (pureEarlier && (pureEarlier.length !== row.length || pureEarlier.some((v, i) => row[i] !== v))) {
          throw new Error(`VERIFY_ROWS: pure prepared class row changed for ${what}`);
        }
        if (!hiddenTaint) {
          const evCost = earlier ? (localCached || pureCached).events : readingEvents() - from;
          if (!localEarlier && localShared?.rows) storeRow(localShared, localKey, row, evCost);
          if (!pureEarlier && ps?.rows) storeRow(ps, pKey, row, evCost);
        }
        return row;
      };
      const refCache = ev || referenceRows || prepared ? new Map() : null;
      const cacheSim = (key, make) => {
        if (refCache) {
          if (!refCache.has(key)) refCache.set(key, make());
          return refCache.get(key);
        }
        return !hit.onReal ? simMemo(`${hitSig}|${key}`, make) : memo(`row|${ord}|${key}`, make);
      };

      const readerDeps = hit.readers.map(r => ({ ...r, by: r.bys[0], dep: damageDep(r.who === 'source' ? S : T, r.key) }));
      const aReaders = readerDeps.filter(r => r.by === 'a');
      const dReaders = readerDeps.filter(r => r.by === 'd');
      const xReaders = readerDeps.filter(r => r.by.startsWith('x')).map(r => ({ ...r, col: 2 + Number(r.by.slice(1)) }));

      const watchHp = (p, onRead) => {
        const undoHp = [];
        for (const prop of ['hp', 'maxhp', 'baseMaxhp']) {
          const u = watchProp(p, prop, () => { if (calculating && !livenessDepth) onRead(); });
          if (u) undoHp.push(u);
        }
        return () => { for (const u of undoHp.reverse()) u(); };
      };

      const pureEventModifier = (origRun, eventid, tArg, sArg, eff, rest) => {
        let relayRead = false;
        const spy = {
          [Symbol.toPrimitive]() { relayRead = true; return 100; },
          valueOf() { relayRead = true; return 100; },
          toString() { relayRead = true; return '100'; },
        };
        let capturedMod = 1;
        const depth = battle.eventDepth + 1;
        const origChain = battle.chainModify;
        const undoChain = override(battle, 'chainModify', function (...cArgs) {
          const res = origChain.apply(this, cArgs);
          if (this.eventDepth === depth && this.event?.id === eventid) capturedMod = this.event.modifier;
          return res;
        });
        try {
          restoreItems(hit.items);
          const out = origRun.call(battle, eventid, tArg, sArg, eff, spy, ...rest);
          if (relayRead || out !== spy || !sameSnap(hit.items)) return null;
          let mod0 = 1;
          const undoChain0 = override(battle, 'chainModify', function (...cArgs) {
            const res = origChain.apply(this, cArgs);
            if (this.eventDepth === depth && this.event?.id === eventid) mod0 = this.event.modifier;
            return res;
          });
          let out0;
          try {
            restoreItems(hit.items);
            out0 = origRun.call(battle, eventid, tArg, sArg, eff, 0, ...rest);
          } finally {
            undoChain0();
          }
          restoreItems(hit.items);
          if (out0 !== 0 || mod0 !== capturedMod) return null;
          return capturedMod;
        } finally {
          undoChain();
        }
      };

      const moveMutSig = m => serState(m);

      const probeSourceSig = (sM, sH, xVec, xSig) => guarded(() => {
        const sp = { pokemon: source, maxhp: sM, hp: sH, stats: {} };
        const tp = { pokemon: target, stats: {} };
        for (let i = 0; i < xReaders.length; i++) (xReaders[i].who === 'source' ? sp : tp).stats[xReaders[i].key] = xVec[i];
        const undoPatch = patchAll([sp, tp]);
        let stage = 'pre';
        let bad = false;
        let gotBp = false;
        let bpVal = null;
        let atkPure = true;
        let atkMod = 1;
        let enteredMod = false;
        let inPurityProbe = false;
        const origRun = battle.runEvent;
        const undoRun = override(battle, 'runEvent', function (eventid, tArg, sArg, eff, relayVar, ...rest) {
          if (!calculating || inPurityProbe) return origRun.call(this, eventid, tArg, sArg, eff, relayVar, ...rest);
          const prev = stage;
          if (eventid === 'BasePower' && prev === 'pre') stage = 'bp';
          else if ((eventid === 'ModifyAtk' || eventid === 'ModifySpA') && prev === 'between') stage = 'atk';
          else if ((eventid === 'ModifyDef' || eventid === 'ModifySpD') && prev === 'between') stage = 'def';
          else if (stage !== 'mod' && stage !== 'bp' && stage !== 'atk' && stage !== 'def') stage = 'other';
          try {
            if ((eventid === 'ModifyAtk' || eventid === 'ModifySpA') && prev === 'between' && hit.sHasAtk) {
              inPurityProbe = true;
              let pureMod;
              try { pureMod = pureEventModifier(origRun, eventid, tArg, sArg, eff, rest); } finally { inPurityProbe = false; }
              if (pureMod === null) atkPure = false;
              else atkMod = pureMod;
            }
            const out = origRun.call(this, eventid, tArg, sArg, eff, relayVar, ...rest);
            if (eventid === 'BasePower' && prev === 'pre') { gotBp = true; bpVal = out; }
            return out;
          } finally {
            stage = eventid === 'BasePower' && prev === 'pre' ? 'between' : prev;
          }
        });
        const undoActMod = override(actions, 'modifyDamage', () => { enteredMod = true; return 0; });
        const undoHp = watchHp(source, () => {
          if (stage !== 'bp' && stage !== 'atk') bad = true;
          if (stage === 'atk' && !hit.sHasAtk) bad = true;
        });
        try {
          restoreItems(hit.items);
          let sameMove = true;
          withRoll(0, () => onMove(hit, m => {
            const beforeMove = moveMutSig(m);
            const un = wrapBp(m, () => stage, v => { stage = v; });
            calculating++;
            try { hit.getDamage.call(actions, source, target, m, true); } finally { calculating--; un(); }
            sameMove = moveMutSig(m) === beforeMove;
          }), hit.draws);
          if (bad || !sameMove || !sameSnap(hit.items) || !enteredMod || !gotBp || (hit.sHasAtk && !atkPure)) {
            return `raw:${sM}:${sH}:${xSig}`;
          }
          return hit.sHasAtk ? `s:${bpVal}:${atkMod}:${xSig}` : `s:${bpVal}:${xSig}`;
        } finally {
          undoHp();
          undoActMod();
          undoRun();
          undoPatch();
          restoreItems(hit.items);
        }
      });

      const probeTargetModSig = (M, h) => guarded(() => {
        const undoPatch = patchAll([{ pokemon: target, maxhp: M, hp: h }]);
        let modPure = true;
        let modVal = 1;
        let seenModEvent = false;
        let inModEvent = false;
        let inPurityProbe = false;
        const origRun = battle.runEvent;
        const undoRun = override(battle, 'runEvent', function (eventid, tArg, sArg, eff, relayVar, ...rest) {
          if (!calculating || inPurityProbe || eventid !== 'ModifyDamage') {
            return origRun.call(this, eventid, tArg, sArg, eff, relayVar, ...rest);
          }
          seenModEvent = true;
          const prevInMod = inModEvent;
          inModEvent = true;
          try {
            inPurityProbe = true;
            let pureMod;
            try { pureMod = pureEventModifier(origRun, eventid, tArg, sArg, eff, rest); } finally { inPurityProbe = false; }
            if (pureMod === null) modPure = false;
            else modVal = pureMod;
            return origRun.call(this, eventid, tArg, sArg, eff, relayVar, ...rest);
          } finally {
            inModEvent = prevInMod;
          }
        });
        const undoHp = watchHp(target, () => { if (!inModEvent) modPure = false; });
        const origActMod = actions.modifyDamage;
        try {
          restoreItems(hit.items);
          let typeMod = 0;
          let moveExtra = '';
          withRoll(0, () => onMove(hit, m => {
            const beforeMove = moveMutSig(m);
            target.getMoveHitData(m).crit = hit.crit;
            calculating++;
            try { origActMod.call(actions, 100, source, target, m, true); } finally { calculating--; }
            typeMod = target.getMoveHitData(m).typeMod ?? 0;
            const afterMove = moveMutSig(m);
            if (afterMove !== beforeMove) moveExtra = `:${afterMove}`;
          }), hit.draws);
          return seenModEvent && modPure && sameSnap(hit.items) ? `tm:${typeMod}:${modVal}${moveExtra}` : `raw:${M}:${h}`;
        } finally {
          undoHp();
          undoRun();
          undoPatch();
          restoreItems(hit.items);
        }
      });

      const probeTargetBpSig = (M, h) => guarded(() => {
        const undoPatch = patchAll([{ pokemon: target, maxhp: M, hp: h }]);
        let stage = 'pre';
        let bad = false;
        let gotBp = false;
        let bpVal = null;
        let enteredMod = false;
        const origRun = battle.runEvent;
        const undoRun = override(battle, 'runEvent', function (eventid, ...rest) {
          if (!calculating) return origRun.call(this, eventid, ...rest);
          const prev = stage;
          if (eventid === 'BasePower' && prev === 'pre') stage = 'bp';
          else if (stage !== 'bp') stage = 'other';
          try {
            const out = origRun.call(this, eventid, ...rest);
            if (eventid === 'BasePower' && prev === 'pre') { gotBp = true; bpVal = out; }
            return out;
          } finally {
            stage = eventid === 'BasePower' && prev === 'pre' ? 'between' : prev;
          }
        });
        const undoActMod = override(actions, 'modifyDamage', () => { enteredMod = true; return 0; });
        const undoHp = watchHp(target, () => { if (stage !== 'bp') bad = true; });
        try {
          restoreItems(hit.items);
          let sameMove = true;
          withRoll(0, () => onMove(hit, m => {
            const beforeMove = moveMutSig(m);
            const un = wrapBp(m, () => stage, v => { stage = v; });
            calculating++;
            try { hit.getDamage.call(actions, source, target, m, true); } finally { calculating--; un(); }
            sameMove = moveMutSig(m) === beforeMove;
          }), hit.draws);
          return !bad && sameMove && sameSnap(hit.items) && enteredMod && gotBp ? `tbp:${bpVal}` : `raw:${M}:${h}`;
        } finally {
          undoHp();
          undoActMod();
          undoRun();
          undoPatch();
          restoreItems(hit.items);
        }
      });

      // Class rows still have a Stat Point coordinate. For a nature union,
      // each coordinate can use several actual stats, each simulated once.
      function axisClasses(values, readers) {
        const groups = [];
        const bySig = new Map();
        const idxOf = new Int32Array(SPAN).fill(-1);
        const open = hit.natureUnion ? readers.findIndex(r => r.dep.variants) : -1;
        const actual = hit.natureUnion ? new Set() : null;
        for (const v of values) {
          let group;
          if (open < 0) {
            const vec = readers.map(r => r.dep.at(v));
            const sig = vec.join(',');
            actual?.add(sig);
            group = { sig, vec };
          } else {
            const variants = [...readers[open].dep.variants(v)].sort((a, b) => a - b).map(stat => {
              const vec = readers.map((r, i) => i === open ? stat : r.dep.at(v));
              const sig = vec.join(',');
              actual.add(sig);
              return { sig, vec };
            });
            group = { sig: variants.map(x => x.sig).join('/'), variants };
          }
          let idx = bySig.get(group.sig);
          if (idx === undefined) { idx = groups.length; bySig.set(group.sig, idx); groups.push(group); }
          idxOf[v] = idx;
        }
        return { groups, idxOf, variants: actual?.size };
      }
      const { groups: uAs, idxOf: aIdxOf, variants: aVariants } = axisClasses(hit.aVals, aReaders);
      const { groups: uDs, idxOf: dIdxOf, variants: dVariants } = axisClasses(dVals, dReaders);
      if (hit.natureUnion && aVariants * dVariants * hit.sStates.length * (hit.alts?.length || prepared?.assignments || 1) > 8192) {
        hit.supported = false;
        deferNature();
        count('damage readings over the nature row budget');
        return hit;
      }

      const uSs = [];
      const sMap = new Map();
      const sIdxOf = new Int32Array(hit.sStates.length);
      for (let si = 0; si < hit.sStates.length; si++) {
        const s = hit.sStates[si];
        const xVec = xReaders.map(r => r.dep.at(s ? s[r.col] : ownValue(r.dep)));
        const xSig = xVec.join(',');
        const sig = hit.sKeys ? hit.sKeys[si]
          : !hit.sourceHp || !s || s[0] === null ? xSig
            : hit.sPurePre && s[1] >= 1 ? cacheSim(`ssig|${s[0]}:${s[1]}|${xSig}`, () => probeSourceSig(s[0], s[1], xVec, xSig))
              : `raw:${s[0]}:${s[1]}:${xSig}`;
        let idx = sMap.get(sig);
        if (idx === undefined) { idx = uSs.length; sMap.set(sig, idx); uSs.push({ sig, s, xVec }); }
        sIdxOf[si] = idx;
      }

      const uTs = [];
      const tMap = new Map();
      const tIdxMap = hit.targetHp ? new Map() : null;
      if (!hit.targetHp) {
        uTs.push({ sig: '-', t: null });
      } else {
        for (const t of targetStates) {
          const M = maxHp(T, t[0]);
          const h = t[1];
          const sig = hit.tOnlyMod && h >= 1 ? cacheSim(`tmod|${M}:${h}`, () => probeTargetModSig(M, h))
            : hit.tPureBp && h >= 1 ? cacheSim(`tbp|${M}:${h}`, () => probeTargetBpSig(M, h))
              : `raw:${M}:${h}`;
          let idx = tMap.get(sig);
          if (idx === undefined) { idx = uTs.length; tMap.set(sig, idx); uTs.push({ sig, t, M, h }); }
          tIdxMap.set(t[0] * HP_BITS + h, idx);
        }
      }

      const nTC = uTs.length;
      const nSC = uSs.length;
      const nAC = uAs.length;
      const nDC = uDs.length;
      // What a row is handed: the class's stats and the HP state standing for it.
      const rowPatches = (uT, uS, uA, uD) => {
        const sp = { pokemon: source, stats: {} };
        const tp = { pokemon: target, stats: {} };
        for (let i = 0; i < aReaders.length; i++) (aReaders[i].who === 'source' ? sp : tp).stats[aReaders[i].key] = uA.vec[i];
        for (let i = 0; i < dReaders.length; i++) (dReaders[i].who === 'source' ? sp : tp).stats[dReaders[i].key] = uD.vec[i];
        for (let i = 0; i < xReaders.length; i++) (xReaders[i].who === 'source' ? sp : tp).stats[xReaders[i].key] = uS.xVec[i];
        if (uT.t) { tp.maxhp = uT.M; tp.hp = uT.h; }
        if (uS.s && uS.s[0] !== null) { sp.maxhp = uS.s[0]; sp.hp = uS.s[1]; }
        return [sp, tp];
      };
      const classRows = new Array(nTC * nSC * nAC * nDC);
      const canSharePost = !referenceRows && hit.sPurePre && !hit.modReadsSourceOrStat;
      const pureSourcePost = canSharePost && !xReaders.length && uSs.every(u => !u.sig.startsWith('raw:'));
      // The rows of one target and source state differ only in the stats they
      // are handed, which past the base damage nothing reads (`pairShares`).
      const pairPost = canSharePost || (!referenceRows && hit.pairShares);
      const slots = nTC * nSC * nAC * nDC;
      count('class row slots', slots);
      // Keep the actual stat behind each amount when one side is known.
      // Source HP states share support, so forgetting which gave an amount
      // can only widen it. Prepared branches combine after their Damage events.
      if (hit.natureUnion && projectNature && readerDeps.length === 1) {
        const { dep, by } = readerDeps[0];
        const attack = by === 'a' && T.kn.known && dep.owner === S && FLAT.includes(dep.stat);
        const defence = by === 'd' && S.kn.known && dep.owner === T && dep.stat === hit.def;
        if (dep.variants && (attack || defence) && (projectNature === true || projectNature === dep.owner.id)) {
          hit.natureAxis = { dep, attack, assignments: prepared?.assignments ?? 1, byAmount: uDs.map(() => new Map()) };
          if (ev && !prepared && natureHits.holdDamage && hit.alts?.length <= PREPARED_LIMIT) {
            // An unasked id shares the inert row. An equivalent item
            // could instead have shared an active row, so skip that slot.
            hit.natureAxis.equipment = hit.alts[0].flatMap(([slot], index) => {
              if (slot.rec !== dep.owner || hit.alts.every(a => a[index][1] === hit.alts[0][index][1])) return [];
              if (slot.kind === 'ability' ? !originalAbility(dep.owner, slot) :
                  changedItems.has(dep.owner.pokemon) || slot.ids.some(id => itemEquiv.has(id))) return [];
              return [{ slot, index, amounts: new Map() }];
            });
          }
        }
      }
      const unionRow = (uA, uD, read, byAmount) => {
        const amounts = new Set();
        for (const a of uA.variants || [uA]) {
          for (const d of uD.variants || [uD]) {
            for (const damage of read(a, d)) {
              amounts.add(damage);
              if (byAmount) {
                if (!byAmount.has(damage)) byAmount.set(damage, new Set());
                byAmount.get(damage).add((hit.natureAxis.attack ? a : d).vec[0]);
              }
            }
          }
        }
        return [...amounts];
      };
      let natureRowVisits = 0;
      count(`modifiers memoised ${pureSourcePost ? 'across source states' : pairPost ? 'per HP class pair' : 'per row'} (slots)`, slots);
      if (hit.targetHp) {
        const how = hit.tOnlyMod ? 'by modifier' : hit.tPureBp ? 'by base power' : 'declined: HP read elsewhere';
        count(`target HP states, merging ${how}`, targetStates.length);
        count(`target HP classes, merging ${how}`, nTC);
      }
      if (hit.sourceHp && !hit.sKeys) {
        const how = hit.sPurePre ? 'by base power and attack' : 'declined: HP read elsewhere';
        count(`source HP states, merging ${how}`, hit.sStates.length);
        count(`source HP classes, merging ${how}`, nSC);
      }
      bigHit(unmark(what).what, slots, [nTC, nSC, nAC, nDC]);
      const canStageMemo = !referenceRows && hit.pairShares && !hit.onReal
        && !hit.clone.damageCallback && !hit.clone.ohko && !hit.clone.damage;
      let activeSnap = null;
      const getActiveSnap = () => {
        if (!activeSnap) {
          const hitMons = new Set(hit.items.map(([p]) => p));
          const others = [];
          for (const side of battle.sides) for (const p of side.active) if (p && !hitMons.has(p)) others.push(p);
          activeSnap = [...hit.items, ...snapItems(others)];
        }
        return activeSnap;
      };
      const baseEventDepth = battle.eventDepth;
      const probePureStageMod = (origRun, eventid, tArg, sArg, eff, rest) => guarded(() => {
        const snap = getActiveSnap();
        const effCopy = eff && isMoveObj(eff) ? cloneMove(eff) : eff;
        if (effCopy && eff?.moveHitData) {
          effCopy.moveHitData = Object.fromEntries(Object.entries(eff.moveHitData).map(([k, v]) => [k, { ...v }]));
        }
        const moveBefore = effCopy && isMoveObj(effCopy) ? moveMutSig(effCopy) : null;
        const logBefore = battle.log.length;
        const hintsBefore = battle.hints.size;
        let drew = false;
        const origRand = battle.random;
        const origChance = battle.randomChance;
        const undoRand = override(battle, 'random', function (...a) { drew = true; return origRand.apply(this, a); });
        const undoChance = override(battle, 'randomChance', function (...a) { drew = true; return origChance.apply(this, a); });
        let relayRead = false;
        const spy = {
          [Symbol.toPrimitive]() { relayRead = true; return 100; },
          valueOf() { relayRead = true; return 100; },
          toString() { relayRead = true; return '100'; },
        };
        let capturedMod = 1;
        const depth = battle.eventDepth + 1;
        const origChain = battle.chainModify;
        const undoChain = override(battle, 'chainModify', function (...cArgs) {
          const res = origChain.apply(this, cArgs);
          if (this.eventDepth === depth && this.event?.id === eventid) capturedMod = this.event.modifier;
          return res;
        });
        try {
          restoreItems(snap);
          const out = origRun.call(battle, eventid, tArg, sArg, effCopy, spy, ...rest);
          if (drew || relayRead || out !== spy
            || battle.log.length !== logBefore || battle.hints.size !== hintsBefore
            || !sameSnap(snap)
            || (moveBefore !== null && moveMutSig(effCopy) !== moveBefore)) {
            return null;
          }
          let mod0 = 1;
          const undoChain0 = override(battle, 'chainModify', function (...cArgs) {
            const res = origChain.apply(this, cArgs);
            if (this.eventDepth === depth && this.event?.id === eventid) mod0 = this.event.modifier;
            return res;
          });
          let out0;
          try {
            restoreItems(snap);
            out0 = origRun.call(battle, eventid, tArg, sArg, effCopy, 0, ...rest);
          } finally {
            undoChain0();
          }
          if (drew || out0 !== 0 || mod0 !== capturedMod
            || battle.log.length !== logBefore || battle.hints.size !== hintsBefore
            || !sameSnap(snap)
            || (moveBefore !== null && moveMutSig(effCopy) !== moveBefore)) {
            return null;
          }
          return capturedMod;
        } catch {
          return null;
        } finally {
          undoChain();
          undoChance();
          undoRand();
        }
      });
      const applyMod = (relayVar, mod) => (typeof relayVar === 'number' && relayVar === Math.abs(Math.floor(relayVar))
        ? battle.modify(relayVar, mod) : relayVar);
      const prevRowRun = rowRun;
      rowRun = { restore: null, depth: state.dry + 1 };
      try {
      for (let ti = 0; ti < nTC; ti++) {
        const uT = uTs[ti];
        const sharedPost = pureSourcePost ? cacheSim(`post|${uT.sig}`, () => new Map()) : null;
        for (let si = 0; si < nSC; si++) {
          const uS = uSs[si];
          const post = sharedPost || (pairPost ? cacheSim(`post|${uT.sig}|${uS.sig}`, () => new Map()) : null);
          let stageMemo = null;
          let undoStageRun = null;
          const ensureStageMemo = () => {
            if (!canStageMemo || stageMemo) return stageMemo;
            const snap = getActiveSnap();
            stageMemo = {
              active: true,
              inModify: false,
              inProbe: false,
              curMove: null,
              uA: null,
              uD: null,
              uncached: 0,
              lastClean: false,
              itemsDiffer: !sameSnap(hit.items),
              moveMutated: false,
              scratchMove: cloneMove(hit.clone),
              constVals: new Map(),
              impure: new Set(),
              pureMods: new Map(),
            };
            // These extra stats were already grouped by the simulator's
            // BasePower result. Within a group only the attack and defence
            // vary, and neither was read by the power callback. Ask it on
            // the first row and reuse only a pure, deterministic answer.
            // A fresh move in VERIFY_ROWS always runs the original callback.
            const copy = stageMemo.scratchMove;
            const power = copy.basePowerCallback;
            if (hit.bpOnly && hit.bpNoAD && !hiddenSlots.length && !prepared && typeof power === 'function') {
              stageMemo.probePower = true;
              let value;
              copy.basePowerCallback = function (s, t, move) {
                if (this !== battle || s !== source || t !== target || move !== copy || arguments.length !== 3) {
                  stageMemo.uncached++;
                  stageMemo.scratchMove = null;
                  return power.apply(this, arguments);
                }
                if (value !== undefined) return value;
                stageMemo.uncached++;
                const before = snapshot(battle).taken;
                const signature = moveMutSig(copy);
                let drew = false;
                const undo = [battle, battle.prng].map(obj => {
                  const orig = obj.random;
                  return override(obj, 'random', function (...args) { drew = true; return orig.apply(this, args); });
                });
                let result;
                try { result = power.call(this, s, t, move); } finally {
                  for (const restore of undo) restore();
                }
                if (!drew && Number.isFinite(result) && signature === moveMutSig(copy)
                    && !snapshotDiff(before, snapshot(battle).taken)) {
                  value = result;
                  count('base power callbacks shared within one stat class');
                } else {
                  stageMemo.scratchMove = null;
                }
                return result;
              };
            }
            const origRun = battle.runEvent;
            const runCheckedConst = (ck, evKey, tArg, sArg, eff, relayVar, rest) => {
              const logBefore = battle.log.length;
              const hintsBefore = battle.hints.size;
              const moveBefore = stageMemo.curMove ? moveMutSig(stageMemo.curMove) : null;
              let drew = false;
              const origRand = battle.random;
              const origChance = battle.randomChance;
              const undoRand = override(battle, 'random', function (...a) { drew = true; return origRand.apply(this, a); });
              const undoChance = override(battle, 'randomChance', function (...a) { drew = true; return origChance.apply(this, a); });
              stageMemo.inProbe = true;
              let out;
              try {
                out = origRun.call(battle, evKey, tArg, sArg, eff, relayVar, ...rest);
              } finally {
                stageMemo.inProbe = false;
                undoChance();
                undoRand();
              }
              const moved = moveBefore !== null && moveMutSig(stageMemo.curMove) !== moveBefore;
              if (moved) { stageMemo.moveMutated = true; stageMemo.scratchMove = null; }
              if (!drew && !moved
                && battle.log.length === logBefore && battle.hints.size === hintsBefore
                && sameSnap(snap)) {
                stageMemo.constVals.set(ck, out);
              } else {
                stageMemo.impure.add(evKey);
              }
              return out;
            };
            undoStageRun = override(battle, 'runEvent', function (eventid, tArg, sArg, eff, relayVar, ...rest) {
              if (!calculating || inGuardedAgain || !stageMemo.active || stageMemo.inProbe || battle.eventDepth !== baseEventDepth) {
                return origRun.call(this, eventid, tArg, sArg, eff, relayVar, ...rest);
              }
              const m = stageMemo.curMove;
              if (eventid === 'Type' && hit.preNoAD && hit.modNoAD && !stageMemo.moveMutated
                && (tArg === source || tArg === target) && sArg === null && eff === null
                && Array.isArray(relayVar) && !stageMemo.impure.has(eventid)) {
                const ck = `ty|${tArg === source ? 's' : 't'}|${relayVar.join(',')}`;
                const had = stageMemo.constVals.get(ck);
                if (had !== undefined) return had.slice();
                stageMemo.uncached++;
                const out = runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
                if (Array.isArray(out) && stageMemo.constVals.has(ck)) stageMemo.constVals.set(ck, out.slice());
                return out;
              }
              if (!stageMemo.inModify) {
                if (eventid === 'ModifyBoost' && hit.preNoAD && (tArg === source || tArg === target)
                  && sArg === null && eff === null && relayVar && typeof relayVar === 'object' && !stageMemo.impure.has(eventid)) {
                  const ks = Object.keys(relayVar);
                  if (ks.length === 1) {
                    const stName = ks[0];
                    const ck = `mb|${tArg === source ? 's' : 't'}|${stName}|${relayVar[stName]}`;
                    if (stageMemo.constVals.has(ck)) return { [stName]: stageMemo.constVals.get(ck) };
                    stageMemo.uncached++;
                    const out = runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
                    if (stageMemo.constVals.has(ck)) {
                      if (out && typeof out === 'object' && Object.keys(out).length === 1 && stName in out) {
                        stageMemo.constVals.set(ck, out[stName]);
                      } else {
                        stageMemo.constVals.delete(ck);
                        stageMemo.impure.add(eventid);
                      }
                    }
                    return out;
                  }
                }
                if (eventid === 'NegateImmunity' && hit.preNoAD && tArg === target && typeof sArg === 'string' && !stageMemo.impure.has(eventid)) {
                  const ck = `ni|${sArg}`;
                  if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
                  stageMemo.uncached++;
                  return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
                }
                if (eventid === 'ModifyCritRatio' && hit.preNoAD && tArg === source && sArg === target && eff === m && !stageMemo.impure.has(eventid)) {
                  const ck = `cr|${relayVar}`;
                  if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
                  stageMemo.uncached++;
                  return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
                }
                if (eventid === 'CriticalHit' && hit.preNoAD && tArg === target && sArg === null && eff === m && !stageMemo.impure.has(eventid)) {
                  const ck = `ch|${relayVar}`;
                  if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
                  stageMemo.uncached++;
                  return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
                }
                if (eventid === 'BasePower' && hit.bpNoAD && tArg === source && sArg === target && eff === m && !stageMemo.impure.has(eventid)) {
                  const ck = `bp|${relayVar}`;
                  if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
                  stageMemo.uncached++;
                  return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
                }
                if ((eventid === 'ModifyAtk' || eventid === 'ModifySpA') && hit.atkNoD && tArg === source && sArg === target && eff === m && !stageMemo.impure.has(eventid)) {
                  if (hit.atkNoA && !stageMemo.pureMods.has(eventid)) {
                    stageMemo.uncached++;
                    stageMemo.inProbe = true;
                    let mod;
                    try { mod = probePureStageMod(origRun, eventid, tArg, sArg, eff, rest); } finally { stageMemo.inProbe = false; }
                    stageMemo.pureMods.set(eventid, mod);
                  }
                  const mod = stageMemo.pureMods.get(eventid);
                  if (mod !== undefined && mod !== null) return applyMod(relayVar, mod);
                  const ck = `${eventid}|${stageMemo.uA.sig}|${relayVar}`;
                  if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
                  stageMemo.uncached++;
                  return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
                }
                if ((eventid === 'ModifyDef' || eventid === 'ModifySpD') && hit.defNoA && tArg === target && sArg === source && eff === m && !stageMemo.impure.has(eventid)) {
                  if (hit.defNoD && !stageMemo.pureMods.has(eventid)) {
                    stageMemo.uncached++;
                    stageMemo.inProbe = true;
                    let mod;
                    try { mod = probePureStageMod(origRun, eventid, tArg, sArg, eff, rest); } finally { stageMemo.inProbe = false; }
                    stageMemo.pureMods.set(eventid, mod);
                  }
                  const mod = stageMemo.pureMods.get(eventid);
                  if (mod !== undefined && mod !== null) return applyMod(relayVar, mod);
                  const ck = `${eventid}|${stageMemo.uD.sig}|${relayVar}`;
                  if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
                  stageMemo.uncached++;
                  return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
                }
              } else if (hit.modNoAD && !stageMemo.moveMutated) {
                if (eventid === 'WeatherModifyDamage' && tArg === source && sArg === target && eff === m && !stageMemo.impure.has(eventid)) {
                  if (!stageMemo.pureMods.has(eventid)) {
                    stageMemo.uncached++;
                    stageMemo.inProbe = true;
                    let mod;
                    try { mod = probePureStageMod(origRun, eventid, tArg, sArg, eff, rest); } finally { stageMemo.inProbe = false; }
                    stageMemo.pureMods.set(eventid, mod);
                  }
                  const mod = stageMemo.pureMods.get(eventid);
                  if (mod !== undefined && mod !== null) return applyMod(relayVar, mod);
                }
                if (eventid === 'ModifySTAB' && tArg === source && sArg === target && eff === m && !stageMemo.impure.has(eventid)) {
                  const ck = `st|${m?.type || ''}|${relayVar}`;
                  if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
                  stageMemo.uncached++;
                  return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
                }
                if (eventid === 'Effectiveness' && tArg === target && typeof sArg === 'string' && eff === m && !stageMemo.impure.has(eventid)) {
                  const ck = `ef|${sArg}|${m?.type || ''}|${relayVar}`;
                  if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
                  stageMemo.uncached++;
                  return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
                }
                if (eventid === 'ModifyDamage' && tArg === source && sArg === target && eff === m && !stageMemo.impure.has(eventid)) {
                  const tm = target.getMoveHitData(m)?.typeMod ?? 0;
                  const mk = `md|${tm}|${m?.type || ''}`;
                  if (!stageMemo.pureMods.has(mk)) {
                    stageMemo.uncached++;
                    stageMemo.inProbe = true;
                    let mod;
                    try { mod = probePureStageMod(origRun, eventid, tArg, sArg, eff, rest); } finally { stageMemo.inProbe = false; }
                    stageMemo.pureMods.set(mk, mod);
                  }
                  const mod = stageMemo.pureMods.get(mk);
                  if (mod !== undefined && mod !== null) return applyMod(relayVar, mod);
                }
              }
              stageMemo.uncached++;
              return origRun.call(this, eventid, tArg, sArg, eff, relayVar, ...rest);
            });
            return stageMemo;
          };
          const altPosts = hit.alts?.map(() => new Map());
          const cachedRow = (uA, uD) => cacheSim(`r|${uT.sig}|${uS.sig}|${uA.sig}|${uD.sig}`, () => {
            count('class rows computed');
            if (hit.natureUnion) count('nature damage class rows computed');
            const patches = rowPatches(uT, uS, uA, uD);
            if (hit.alts) return readAltRow(patches, altPosts, hit.natureAxis?.attack ? uA.vec[0] : uD.vec[0]);
            const read = fresh => {
              if (fresh) return dryRow(hit, patches, new Map());
              const sm = ensureStageMemo();
              if (sm) { sm.uA = uA; sm.uD = uD; }
              const out = dryRow(hit, patches, post || new Map(), sm);
              if (VERIFY_ROWS && (post || sm)) {
                if (sm) { sm.active = false; sm.lastClean = false; }
                let full;
                try { full = checkRow(() => dryRow(hit, patches, new Map())); } finally { if (sm) sm.active = true; }
                if (full.length !== out.length || full.some((v, i) => v !== out[i])) {
                  throw new Error(`a memoised damage row differs from the full one: ${what}, ${out.join(',')} against ${full.join(',')}`);
                }
              }
              return out;
            };
            const out = shared ? alternativeRow(patches, read) : read(false);
            if (vhRows) vhRows.set(patchKey(patches), out);
            return out;
          });
          const rowFor = checkHiddenRows && !hit.alts
            ? (uA, uD) => queueVerifyAlts(cachedRow(uA, uD), rowPatches(uT, uS, uA, uD))
            : cachedRow;
          try {
            for (let ai = 0; ai < nAC; ai++) {
              const uA = uAs[ai];
              for (let di = 0; di < nDC; di++) {
                const uD = uDs[di];
                const idx = ((ti * nSC + si) * nAC + ai) * nDC + di;
                if (!hit.natureUnion) {
                  classRows[idx] = rowFor(uA, uD);
                  continue;
                }
                natureRowVisits += (uA.variants?.length || 1) * (uD.variants?.length || 1);
                classRows[idx] = unionRow(uA, uD, rowFor, hit.natureAxis?.byAmount[di]);
              }
            }
          } finally {
            undoStageRun?.();
          }
        }
      }
      } finally {
        rowRun = prevRowRun;
      }
      flushVerifyAlts();
      count('nature damage class row visits', natureRowVisits);
      const tIdxOf = hit.targetHp ? (hp, h) => (tIdxMap.get(hp * HP_BITS + h) ?? -1) : () => 0;
      // The check of the merged HP states: each state a class stands for, run
      // in full at its first and last stats, against the class's row.
      if (VERIFY_ROWS && slots && (nTC < targetStates.length || nSC < hit.sStates.length)) {
        const tList = hit.targetHp ? targetStates.map(t => ({ t, M: maxHp(T, t[0]), h: t[1] })) : [{ t: null }];
        for (const tState of tList) {
          const ti = hit.targetHp ? tIdxOf(tState.t[0], tState.h) : 0;
          for (let sx = 0; sx < hit.sStates.length; sx++) {
            const si = sIdxOf[sx];
            if (uTs[ti].t === tState.t && uSs[si].s === hit.sStates[sx]) continue;
            const s = hit.sStates[sx];
            const uS = { s, xVec: xReaders.map(r => r.dep.at(s ? s[r.col] : ownValue(r.dep))) };
            for (const [ai, di] of [[0, 0], [nAC - 1, nDC - 1]]) {
              const read = (a, d) => dryRow(hit, rowPatches(tState, uS, a, d), new Map());
              const full = checkRow(() => hit.natureUnion ? unionRow(uAs[ai], uDs[di], read) : read(uAs[ai], uDs[di]));
              const merged = classRows[((ti * nSC + si) * nAC + ai) * nDC + di];
              if (full.length !== merged.length || full.some((v, i) => v !== merged[i])) {
                throw new Error(`a merged HP state's damage row differs from its own: ${what}, ${merged.join(',')} against ${full.join(',')}`);
              }
            }
          }
        }
      }
      hit.classInfo = { nTC, nSC, nAC, nDC, tIdxOf, sIdxOf, aIdxOf, dIdxOf, classRows };
      if (vhRows) {
        hit.vhMeta = {
          shape: JSON.stringify([hit.off, hit.def, hit.extras, hit.targetHp, hit.sourceHp, hit.tOnlyMod, hit.tPureBp, hit.sPurePre,
            hit.readers.map(r => [r.who, r.key, r.bys])]),
          tStates: hit.targetHp ? targetStates.map(t => `${t[0]}:${t[1]}`) : null,
          sStates: hit.sourceHp ? hit.sStates.map(s => (s ? `${s[0]}:${s[1]}` : '-')) : null,
          dims: `${nTC}|${nSC}|${nAC}|${nDC}`,
        };
      }
      hit.rowAt = (a, d, hp, h, si) => {
        const ti = tIdxOf(hp, h);
        const ai = aIdxOf[a];
        const di = dIdxOf[d];
        if (ti < 0 || ai < 0 || di < 0) return null;
        return classRows[((ti * nSC + sIdxOf[si]) * nAC + ai) * nDC + di] || null;
      };
      return hit;
    }

    const rows = new Map();
    const posts = new Map();
    const readerDeps = hit.readers.map(r => depOf(byPokemon.get(r.who === 'source' ? source : target), r.key));
    const readerVars = readerDeps.map(depVars);
    const rowTracker = hit.backSets ? { props: new Set(), unsafe: false } : null;
    const prevRowRunU = rowRun;
    rowRun = { restore: null, depth: state.dry + 1 };
    try {
    for (const t of targetStates) {
      for (const [si, s] of hit.sStates.entries()) {
        const sKey = hit.sKeys ? hit.sKeys[si] : (s && s[0] !== null ? `${s[0]}:${s[1]}` : '-');
        const hpKey = `${t ? t.join(':') : '-'}|${sKey}`;
        let postEntry = posts.get(hpKey);
        if (!postEntry) {
          postEntry = { post: new Map(), backPosts: hit.backSets ? hit.backSets.map(() => new Map()) : null, altPosts: hit.alts ? hit.alts.map(() => new Map()) : null };
          posts.set(hpKey, postEntry);
        }
        const { post, backPosts, altPosts } = postEntry;
        for (const a of hit.aVals) {
          for (const d of dVals) {
            const statVals = hit.readers.map((r, i) => {
              const dep = readerDeps[i];
              const ds = readerVars[i];
              const val = (by, j) => {
                if (by === 'a') return a;
                if (by === 'd') return d;
                return s ? s[2 + Number(by.slice(1))] : ownValue(ds[j]);
              };
              return r.bys.length === 2 ? dep.at(val(r.bys[0], 0), val(r.bys[1], 1)) : dep.at(val(r.bys[0], 0));
            });
            const row = memo(`row|${ord}|${statVals.join(':')}|${hpKey}`, () => {
              const sp = { pokemon: source, stats: {} };
              const tp = { pokemon: target, stats: {} };
              for (let i = 0; i < hit.readers.length; i++) {
                const r = hit.readers[i];
                (r.who === 'source' ? sp : tp).stats[r.key] = statVals[i];
              }
              if (t) { tp.maxhp = maxHp(T, t[0]); tp.hp = t[1]; }
              if (s && s[0] !== null) { sp.maxhp = s[0]; sp.hp = s[1]; }
              const patches = [sp, tp];
              if (hit.alts) return readAltRow(patches, altPosts);
              if (!hit.backSets) return queueVerifyAlts(dryRow(hit, patches, post), patches);
              const out = [];
              for (let bi = 0; bi < hit.backSets.length; bi++) {
                const watched = watchBackSet(hit.backSets[bi], hit.backKnown[bi], hit.backClosed, rowTracker);
                out.push(...dryRow(hit, [...patches, { pokemon: backPokemon, set: watched }], backPosts[bi]));
              }
              for (const set of hit.backSets) verifyAltsNow(out, [...patches, { pokemon: backPokemon, set }]);
              return out;
            });
            if (rowTracker && (rowTracker.unsafe || [...rowTracker.props].some(p => !hit.backProps.includes(p)))) {
              hit.supported = false;
              hit.back = true;
              note(what, 'its power was read off a Pokemon in the back of the party, whose place there the replay does not show, so it was not used');
              return hit;
            }
            if (vhRows) vhRows.set(`${statVals.join(':')}|${hpKey}`, row);
            rows.set(rowKey(a, d, t && t[0], t && t[1], si), row);
          }
        }
      }
    }
    } finally {
      rowRun = prevRowRunU;
    }
    flushVerifyAlts();
    hit.classInfo = null;
    if (vhRows) {
      hit.vhMeta = {
        shape: JSON.stringify([hit.off, hit.def, hit.extras, hit.targetHp, hit.sourceHp, hit.tOnlyMod, hit.tPureBp, hit.sPurePre,
          hit.readers.map(r => [r.who, r.key, r.bys])]),
        tStates: hit.targetHp ? targetStates.map(t => `${t[0]}:${t[1]}`) : null,
        sStates: hit.sourceHp ? hit.sStates.map(s => (s ? `${s[0]}:${s[1]}` : '-')) : null,
        dims: 'raw',
      };
    }
    hit.rowAt = (a, d, hp, h, si) => rows.get(rowKey(a, d, hp, h, si)) || null;
    return hit;
  }

  // ------------------------------------------------------ HP transitions

  /** Group a chain by what a transition depends on: HP stat, one defence, current HP. */
  function groupsOf(rec, dim) {
    const out = new Map();
    if (rec.chain instanceof KeyChain && rec.chain.groups) {
      const groups = rec.chain.groups;
      const dimArr = dim ? KEY_DIM[dim] : null;
      for (let i = 0; i < groups.length; i++) {
        const grp = groups[i];
        const hp = grp.hp;
        const hs = grp.val;
        if (!dim) {
          const base = (hp * SPAN) * HP_BITS;
          for (let j = 0; j < hs.length; j++) {
            const h = hs[j];
            const g = base + h;
            if (!out.has(g)) out.set(g, [hp, 0, h]);
          }
        } else if (grp[dim] >= 0) {
          const d = grp[dim];
          const base = (hp * SPAN + d) * HP_BITS;
          for (let j = 0; j < hs.length; j++) {
            const h = hs[j];
            const g = base + h;
            if (!out.has(g)) out.set(g, [hp, d, h]);
          }
        } else {
          let lo = 0;
          let hi = 0;
          const ks = grp.keys;
          for (let j = 0; j < ks.length; j++) {
            const d = dimArr[ks[j]];
            if (d < 32) lo |= (1 << d);
            else hi = 1;
          }
          for (let d = 0; d < SPAN; d++) {
            if (d < 32 ? !(lo & (1 << d)) : !hi) continue;
            const base = (hp * SPAN + d) * HP_BITS;
            for (let j = 0; j < hs.length; j++) {
              const h = hs[j];
              const g = base + h;
              if (!out.has(g)) out.set(g, [hp, d, h]);
            }
          }
        }
      }
      return out;
    }
    for (const [k, hs] of rec.chain) {
      const hp = KEY_HP[k];
      const d = dim ? KEY_DIM[dim][k] : 0;
      for (const h of hs) {
        const g = (hp * SPAN + d) * HP_BITS + h;
        if (!out.has(g)) out.set(g, [hp, d, h]);
      }
    }
    return out;
  }

  /** Lines as the observing channel shows them: the public half of another side's `|split|`. */
  const shownLines = raw => channelView(raw, channel).map(e => e.line);

  /**
   * The simulator's own `Damage` event for one candidate - Focus Sash, Sturdy,
   * Endure - as the value it hands on and the lines it printed, as the
   * observing channel shows them.
   */
  function damageEvent(hit, ctx, T, M, h, x, granted = false) {
    // A hit's table asks this once per stat value, attacker state and roll,
    // mostly with an amount asked before: those answers are kept on the hit
    // itself, under a number, in front of the cache shared between passes.
    const n = Number.isInteger(x) && x >= 0 && x < 2 ** 20 ? ((M * HP_BITS + h) * 2 ** 21) + x * 2 + (granted ? 1 : 0) : null;
    const local = hit.events || (hit.events = new Map());
    if (n !== null) {
      const had = local.get(n);
      if (had !== undefined) return had;
    }
    // At a fixed HP the simulator looks up the same event handlers for
    // every amount. With no handler (including the move's own), only the
    // amount is passed through the event. Reuse Showdown's answer for
    // that amount from this hit, after checking the new HP too.
    // A prepared branch installs one equipment assignment around
    // this whole hit. Check the handlers at each HP under it too.
    const simple = rowRun && !ctx.watchEvent && (!hiddenSlots.length || !!ctx.preparedNoEvent) && !hit.alts && n !== null;
    let shared = null;
    if (simple && ctx.effect && ctx.effect.onDamage === undefined && byPokemon.has(ctx.source)) {
      const checks = hit.damageChecks ||= new Map();
      const key = M * HP_BITS + h;
      let bare = checks.get(key);
      if (bare === undefined) {
        bare = guarded(() => {
          const undo = patchAll([{ pokemon: T.pokemon, maxhp: M, hp: h }]);
          try {
            restoreItems(ctx.items);
            return !battle.findEventHandlers(T.pokemon, 'Damage', ctx.source).length;
          } finally {
            undo();
          }
        });
        checks.set(key, bare);
      }
      if (bare) shared = hit.bareDamage ||= new Map();
    }
    // With no recorded dice both runs draw the same dry faces.
    const twin = simple && !ctx.dice?.length ? local.get(n + (granted ? -1 : 1)) : null;
    const reuse = twin || shared?.get(x);
    const value = reuse || damageEventShared(hit, ctx, T, M, h, x, granted);
    if (reuse) {
      count('Damage events shared without handlers or different dice');
      if (VERIFY_ROWS) {
        const fresh = checkRow(() => damageEventShared(hit, ctx, T, M, h, x, granted));
        if (!sameAnswer(value, fresh)) throw new Error(`VERIFY_ROWS: shared Damage answer differed on hit ${hit.ord}`);
      }
    } else if (shared && !value.lines.length) shared.set(x, value);
    if (n !== null) local.set(n, value);
    return value;
  }

  function runDamage(ctx, T, M, h, x, granted, track = null) {
    return guarded(() => {
      const undo = patchAll([{ pokemon: T.pokemon, maxhp: M, hp: h }]);
      const from = battle.log.length;
      try {
        restoreItems(ctx.items);
        const run = () => {
          if (track) track.active = true;
          try { return battle.runEvent('Damage', T.pokemon, ctx.source, ctx.effect, x, true); }
          finally { if (track) track.active = false; }
        };
        const value = withRoll(0, () => ctx.watchEvent ? ctx.watchEvent(run) : run(), granted ? null : ctx.dice);
        return { value, lines: shownLines(battle.log.slice(from)) };
      } finally {
        undo();
      }
    });
  }

  function damageEventShared(hit, ctx, T, M, h, x, granted, alt = null) {
    const run = track => runDamage(ctx, T, M, h, x, granted, track);
    const read = track => alt === null ? run(track) : withHidden(hit.alts[alt], () => run(track));
    return memo(`dmgev|${hit.ord}|${M}|${h}|${x}|${granted}${alt === null ? '' : `|a${alt}`}`, () => {
      const track = ctx.eventInputs;
      if (!track || !Number.isInteger(x) || h <= 0 || hiddenTaint || checkingHidden) return read(null);
      const key = `${alt}|${x}|${granted}`;
      const old = track.shared.get(key);
      if (old) {
        count('Damage events independent of HP');
        if (!ev) sharedDamageEvents += old.cost;
        if (VERIFY_ROWS && !sameAnswer(checkRow(() => read(track)), old.out)) {
          throw new Error('VERIFY_ROWS changed a Damage event shared across HP');
        }
        return old.out;
      }
      track.read = false;
      const start = readingEvents();
      const out = read(track);
      if (!track.read && !hiddenTaint && track.shared.size < 8192) {
        track.shared.set(key, { out, cost: readingEvents() - start });
      }
      return out;
    });
  }

  /**
   * What a real `Damage` event printed, where the replay shows exactly that:
   * every line of it is verified, and so is the line after it, the hit's own
   * HP line - or that line is the cutoff, and the replay prints the same
   * Pokemon's HP line in its place; or the event's own survival announcement
   * is the cutoff, with no die thrown inside it, and the replay prints that
   * HP line in its place instead. Null otherwise: a replay that shows an
   * announcement where the scaffold printed its HP line printed more.
   */
  function provenLines(seen, dice) {
    if (!seen) return null;
    let i = view.findIndex(e => e.at >= seen.from);
    if (i < 0) return null;
    let j = i;
    while (j < view.length && view[j].at < seen.to) j++;
    const next = view[j];
    const mine = next && hpLine(next.line);
    if (!mine || mine.kind !== '-damage') return null;
    if (j > i && view[j - 1].at === prefix.cutoffAt && !dice?.length && survivor(view[j - 1].line) === `${mine.side}:${mine.name}`) {
      const want = hpLine(prefix.observedLine);
      return want && want.side === mine.side && want.slot === mine.slot && want.name === mine.name && want.kind === mine.kind
        ? view.slice(i, j - 1).map(e => e.line) : null;
    }
    for (let k = i; k < j; k++) if (view[k].at >= prefix.cutoffAt) return null;
    if (next.at > prefix.cutoffAt) return null;
    if (next.at === prefix.cutoffAt) {
      const want = hpLine(prefix.observedLine);
      if (!want || want.side !== mine.side || want.name !== mine.name || want.kind !== mine.kind) return null;
    }
    return seen.lines;
  }

  // Showdown computes all the raw amounts before applying any of
  // them. A roll or a hidden stat on a different target must have
  // no way to change the state this target reads. Check every
  // listener and also require the simulator state to be unchanged.
  function batchDamage(original, source, target, move) {
    const readOnly = fn => {
      if (typeof fn !== 'function') return true;
      const meta = getFnMeta(fn);
      return meta.pureRatio || (meta.isolatedModifier ??= isolatedModifier(String(fn)));
    };
    const find = battle.findEventHandlers;
    const undo = override(battle, 'findEventHandlers', function (...args) {
      const handlers = find.apply(this, args);
      if (handlers.some(h => !readOnly(h.callback))) throw UNRESOLVED_DRY;
      return handlers;
    });
    const single = battle.singleEvent;
    const stop = override(battle, 'singleEvent', function (...args) {
      if (!readOnly(args[7] ?? args[1]?.['on' + args[0]])) throw UNRESOLVED_DRY;
      return single.apply(this, args);
    });
    try {
      const before = snapshot(battle).taken;
      const raw = original.getDamage.call(actions, source, target, move);
      before.length = battle.log.length;
      if (snapshotDiff(before, snapshot(battle).taken)) throw UNRESOLVED_DRY;
      return raw;
    } finally { stop(); undo(); }
  }

  // Replay the move up to spreadDamage. A previous HP change in this move
  // would need its own candidate state. Read only the first batch.
  // For simultaneous hits on known recipients, rewind under each
  // assignment separately for each target. Require the same ordered
  // targets, no Damage listeners and no drain between the HP changes.
  function preparedReplay(original, ctx, readBranch, afterMiss) {
    const prep = original.preparation;
    const batch = ev && original.stored && original.fixedCrit && prefix.verifiedAll && prep?.batch;
    if (!prep?.start || (!batch && prep.hits !== 1) || prep.spreads !== 1 || ctx.startAt > prefix.cutoffAt) return null;
    const source = original.source;
    const target = original.target;
    const end = {}, miss = {};
    const realLines = shownLines(battle.log.slice(prep.logAt, ctx.startAt));
    if (batch && (original.move.smartTarget || original.move.multihit || original.move.drain ||
        realLines.some(l => l.startsWith('|-miss|')))) return null;
    const expectedDice = prep.dice().filter(d => d.i < ctx.drawAt);
    // Locate the first damage die by its recorded index, even if a
    // preparation draw and a damage draw happen to have the same size.
    const damageAt = original.alignChance && Number.isInteger(original.draws[0]?.i) ?
      expectedDice.findIndex(d => d.i === original.draws[0].i) : -1;
    const run = (assign, read, assignments, start, test, verifyTarget = null) => guarded(() => {
      // The rewind cuts the log and hint set. Give it its own copies so the
      // suspended real move still has the lines and hints it already wrote.
      const log = battle.log;
      const hints = battle.hints;
      const active = battle.activeMove;
      const activeCopy = active && cloneMove(active);
      battle.log = log.slice(0, prep.logAt);
      battle.hints = new Set(hints);
      prep.start();
      const origItems = assign.filter(([sl]) => sl.kind === 'item' && sl.rec.pokemon === source).map(([sl]) => ownReadItem(sl.rec.pokemon));
      // This equality check belongs to the rewind. A bundled worker
      // cannot tell that from a simulator lookup by the stack filename.
      const undo = assign.map(([slot, id]) => {
        const p = slot.rec.pokemon;
        const held = slot.kind === 'item' ? ownReadItem(p) : ownReadAbility(p);
        return held === id ? () => {} : swapHidden(slot, id, false);
      });
      // Never borrow a fresh-volatile counter from the provisional team's own item.
      for (const vid of [...origItems, start?.effect?.id]) {
        if (vid && source.volatiles[vid] && battle.dex.items.get(vid).condition) delete source.volatiles[vid];
      }
      let draw = 0;
      let rolling = true;
      let branch;
      let result;
      const random = battle.prng.random;
      undo.push(override(battle.prng, 'random', function (from, to) {
        if (!rolling) return random.call(this, from, to);
        if (batch && reading === 'preparation') throw UNRESOLVED_DRY;
        const die = expectedDice[draw++];
        if (!die || die.from !== (from ?? -1) || die.to !== (to ?? -1)) throw UNRESOLVED_DRY;
        return die.value;
      }));
      // Battle.faint discards the old HP that Pokemon.faint returns.
      // A move may queue its own user's faint before calculating damage.
      // Once queued, zero is the same under every starting spread.
      let queuing = false;
      // dbf583035 to d0e3531e8 cleared the user's status here.
      // With a status the queued user need not have today's state.
      if (training && original.move.selfdestruct && !source.status) {
        const faint = battle.faint;
        undo.push(override(battle, 'faint', function (p, from, move) {
          if (reading !== 'preparation' || p !== source || from !== source || move !== battle.activeMove) {
            return faint.apply(this, arguments);
          }
          queuing = true;
          try {
            if (faint.apply(this, arguments) !== undefined || !p.faintQueued || p.hp !== 0) throw UNRESOLVED_DRY;
          } finally { queuing = false; }
        }));
      }
      // A prefix that reads a stat may have been prepared differently for
      // another spread even with the same equipment. Its snapshot is usable
      // only where preparation did not read an unmodelled candidate value.
      let reading = 'preparation';
      // A single chance before damage may decide whether the move
      // lands. Trust the hit only after replaying the other outcome
      // under this assignment and seeing a miss with no further draw.
      // An assignment may introduce the only chance before getDamage.
      // Keep the original damage dice in place across both trials.
      let chances = 0, afterChance, shift = 0;
      if (batch) {
        // A non-smart target missed here would print a miss. The
        // observed batch has none. Accept only the simulator's direct
        // accuracy questions, never an intervening callback's draw.
        const chance = battle.prng.randomChance;
        const accurate = function (n, d) {
          if (!rolling || reading !== 'preparation') return chance.call(this, n, d);
          if (!battle.activeMove || battle.activeMove.smartTarget ||
              !readBy(accurate, actions.hitStepAccuracy, 3)) throw UNRESOLVED_DRY;
          return true;
        };
        undo.push(override(battle.prng, 'randomChance', accurate));
      }
      const missed = () => draw === afterChance &&
        battle.log.slice(prep.logAt).some(l => l.startsWith('|-miss|'));
      if (test) {
        const chance = battle.prng.randomChance;
        undo.push(override(battle.prng, 'randomChance', function (n, d) {
          if (rolling && reading === 'preparation' && damageAt === 0) {
            if (shift || draw || !(n > 0 && n < d)) throw UNRESOLVED_DRY;
            shift = 1;
            afterChance = draw;
            test.check = true;
            return !test.flip;
          }
          const at = draw, result = chance.call(this, n, d);
          if (!rolling || reading !== 'preparation') return result;
          if (at !== chances++ || draw !== at + 1 || !expectedDice[at]?.chance) throw UNRESOLVED_DRY;
          if (n >= d || n <= 0) return result;
          if (afterChance !== undefined) throw UNRESOLVED_DRY;
          afterChance = draw;
          if (test.flip) return !result;
          test.check = true;
          return result;
        }));
      }
      for (const p of prep.pokemon) {
        const rec = byPokemon.get(p);
        for (const method of rec?.kn.known ? [] : ['calculateStat', 'getStat']) {
          const fn = p[method];
          undo.push(override(p, method, function (...args) {
            if (reading === 'preparation' || reading === 'Damage' || (calculating && p !== source && p !== target)) throw UNRESOLVED_DRY;
            return fn.apply(this, args);
          }));
        }
        if ((training || ev) && rec && !rec.kn.known) {
          const reject = () => { if (!ownReads && reading === 'preparation') throw UNRESOLVED_DRY; };
          watchTrainingFields(rec, (obj, key) => {
            const restore = watchProp(obj, key, key === 'moveSlots' && p === source ? () => {
              if (ownReads || reading !== 'preparation') return;
              // useMoveInner charges extra PP and ignores the result.
              // Later reads of a slot must still abort the question.
              const frames = new Error().stack?.split('\n');
              if (!frames?.[3]?.includes('Pokemon.getMoveData') || !frames[4]?.includes('Pokemon.deductPP') ||
                  !frames[5]?.includes('BattleActions.useMoveInner')) reject();
            } : reject);
            if (restore) undo.push(restore);
          }, reject, reject);
        }
        if (rec?.kn.known && rec.exact) continue;
        for (const key of ['hp', 'maxhp', 'baseMaxhp']) {
          const desc = Object.getOwnPropertyDescriptor(p, key);
          if (!desc || !('value' in desc)) continue;
          let value = desc.value;
          Object.defineProperty(p, key, {
            configurable: true, enumerable: desc.enumerable,
            get() {
              if (queuing && p === source && key === 'hp') return value;
              if (!ownReads && !livenessDepth && (reading || (calculating && p !== source && p !== target))
                && !(reading === 'Damage' && p === target)) {
                // This read is the core hit loop's test for a living target,
                // or a volatile check that its holder or linked source still stands.
                const frames = new Error().stack?.split('\n');
                // An item used on the opposite accuracy outcome can
                // trigger a boost. The first HP test in Battle.boost
                // asks if the user stands. Leave all its callbacks
                // watched, and still require a miss with no extra die.
                if (afterMiss && reading === 'preparation' && key === 'hp' &&
                    p === source && p.isActive && value > 0 && missed() &&
                    frames?.[2]?.includes('Battle.boost') && frames[3]?.includes('BattleActions.hitStepAccuracy')) {
                  afterMiss();
                  return value;
                }
                const living = (frames?.[3]?.includes('Array.every') && frames[4]?.includes('hitStepMoveHitLoop'))
                  || frames?.[2]?.includes('Pokemon.addVolatile')
                  || ((training || (original.stored && original.T?.kn.known && p === source && value > 0 && p.isActive))
                    && frames?.[2]?.includes('Pokemon.removeVolatile'))
                  // useItem's one HP read asks only whether the user stands.
                  || (p === source && value > 0 && p.isActive && frames?.[2]?.includes('Pokemon.useItem'))
                  // The opposite chance missed. Its return from the move
                  // inspects HP after the miss, outside the hit we read.
                  || (p === source && missed() && frames?.[2]?.includes('BattleActions.useMoveInner'));
                if (reading !== 'preparation' || key !== 'hp' || !living) throw UNRESOLVED_DRY;
              }
              return value;
            },
            set(v) {
              if (reading === 'preparation' && !ownReads && v !== value &&
                  !(queuing && p === source && key === 'hp' && v === 0)) throw UNRESOLVED_DRY;
              value = v;
            },
          });
          undo.push(() => Object.defineProperty(p, key, { ...desc, value }));
        }
      }
      let index = 0;
      const getDamage = actions.getDamage;
      undo.push(override(actions, 'getDamage', function (s, t, move, suppress) {
        if (!rolling) return getDamage.call(this, s, t, move, suppress);
        const sample = batch ? batch[index++] : original;
        if (!sample || s !== source || t !== sample.target || move.id !== original.clone.id) throw UNRESOLVED_DRY;
        if (batch) {
          if (move.smartTarget || !move.spreadHit || move.multihit || move.noFaint || move.drain ||
              move.damageCallback || move.basePowerCallback || s.terastallized === 'Stellar') throw UNRESOLVED_DRY;
          if (index === 1) draw = expectedDice.findIndex(d => d.i === sample.draws[0].i);
        } else if (branch) throw UNRESOLVED_DRY;
        reading = null;
        const clone = cloneMove(move);
        const items = snapItems([s, t]);
        const hpBefore = new Map([[s, s.hp], [t, t.hp]]);
        // A hidden choice of face before the calculation must not
        // supply an unobserved variable to a stored-stat proof.
        if (test && (test.expectMiss || draw !== chances)) throw UNRESOLVED_DRY;
        // Conversely, this assignment may have reached the same hit
        // without the original preparation's one chance. Skip only
        // that recorded draw, never any of the damage dice.
        if (test && !draw && damageAt === 1 && expectedDice[0].chance) {
          shift = -1;
          draw++;
        }
        const from = draw;
        // A different critical-hit probability can change the range of
        // this draw. Use the same observed result as the stored-stat
        // rows. A lone constant false listener has no code to run
        // and cannot turn a non-critical result into a critical one.
        if (original.fixedCrit) {
          if (suppress || move.willCrit !== undefined || expectedDice[draw]?.i !== sample.draws[0].i) throw UNRESOLVED_DRY;
          const handlers = battle.findEventHandlers(t, 'CriticalHit', null);
          if (handlers.length) {
            if (sample.crit || handlers.length !== 1 || handlers[0].callback !== false) throw UNRESOLVED_DRY;
            count('EV non-critical preparations under a constant listener');
          }
          move.willCrit = sample.crit;
          draw++;
        }
        const raw = batch ? batchDamage(original, s, t, move) : original.getDamage.call(this, s, t, move, suppress);
        const crit = !!t.getMoveHitData(move).crit;
        const draws = expectedDice.slice(from, draw);
        if (typeof raw !== 'number' || crit !== sample.crit
          || draws.filter(d => d.chance).length > 1
          || draws.some(d => d.chance ? d.chanceNum !== 1 : d.from !== ROLLS || d.to !== -1)) throw UNRESOLVED_DRY;
        if (batch) delete move.willCrit;
        if (t === target) branch = { clone, items, hpBefore, raw, crit, draws, move };
        return raw;
      }));
      const spreadDamage = battle.spreadDamage;
      undo.push(override(battle, 'spreadDamage', function (amounts, targets, s, effect, ...rest) {
        if (!rolling) return spreadDamage.call(this, amounts, targets, s, effect, ...rest);
        const present = targets?.filter(Boolean);
        if (!branch || s !== source || present?.length !== (batch ? batch.length : 1) || !present.includes(target)
          || amounts[targets.indexOf(target)] !== branch.raw || draw !== expectedDice.length
          || (!assign.length && !sameLines(shownLines(battle.log.slice(prep.logAt)), realLines))) throw UNRESOLVED_DRY;
        if (batch && (index !== batch.length || target.hp !== ctx.before || effect.onDamage !== undefined ||
            batch.some((h, i) => present[i] !== h.target ||
              battle.findEventHandlers(h.target, 'Damage', source).length))) throw UNRESOLVED_DRY;
        rolling = false;
        const handlers = battle.findEventHandlers(target, 'Damage', source);
        const hasEvent = !!handlers.length || effect.onDamage !== undefined;
        const compareHealth = effect.onDamage === undefined && handlers.length > 0 &&
          handlers.every(h => typeof h.callback === 'function' && getFnMeta(h.callback).comparesHealth);
        const watchEvent = run => {
          reading = 'Damage';
          try { return run(); } finally { reading = null; }
        };
        result = readBranch({ branch, effect, assign, read, assignments, hasEvent, compareHealth, watchEvent, start, verifyTarget, reversed: test?.flip, shift });
        throw end;
      }));
      try {
        count('hidden move preparation replays');
        if (start) {
          // This is the exact item we chose, not a lookup of a
          // handler on the holder. Still record what it calls.
          singleEvent.call(battle, start.event, start.effect, source.itemState, source);
          if (!source.volatiles[start.effect.id] || draw || battle.log.length !== prep.logAt) throw UNRESOLVED_DRY;
          if (start.repeats) {
            const cond = battle.dex.conditions.get(start.effect.id);
            const vol = source.volatiles[start.effect.id];
            const prevResult = source.moveLastTurnResult;
            const prevMove = battle.dex.getActiveMove(original.clone.id);
            source.moveLastTurnResult = true;
            try {
              for (let r = 0; r < start.repeats; r++) {
                singleEvent.call(battle, 'TryMove', cond, vol, source, target, prevMove);
              }
            } finally {
              source.moveLastTurnResult = prevResult;
            }
            if (draw || battle.log.length !== prep.logAt) throw UNRESOLVED_DRY;
          }
        }
        prep.run();
        if (missed()) return miss;
        // A completed preparation that makes no draw and never even
        // enters getDamage can prove this assignment printed an
        // immunity instead of the observed first hit. Keep watching
        // unknown inputs through the end of useMove. A mere absence
        // of damage or a different choice of dice proves nothing.
        if (original.readImmunity && !shift && !draw && !start && reading === 'preparation' && !branch &&
            battle.log.slice(prep.logAt).some(l => l === '|-immune|' + target)) {
          count('EV prepared immunities');
          return readBranch({ assign, immune: true });
        }
        throw UNRESOLVED_DRY;
      } catch (error) {
        if (error !== end) throw error;
        return result;
      } finally {
        for (const u of undo.reverse()) u();
        battle.log = log;
        battle.hints = hints;
        if (active && activeCopy) restoreMove(active, activeCopy);
      }
    }, prep.pokemon);
    return (assign, read, assignments, start = null, verifyTarget = null) => {
      const test = !batch && (training || original.stored) ? {} : null;
      const result = run(assign, read, assignments, start, test, verifyTarget);
      if (!test?.check) return result;
      // Changing equipment may make the original draw miss. Accept
      // either orientation only after the simulator has supplied
      // exactly one observed hit and one completed miss.
      const other = run(assign, read, assignments, start, { flip: true, expectMiss: result !== miss }, verifyTarget);
      if ((result === miss) === (other === miss)) throw UNRESOLVED_DRY;
      if (result !== miss) return result;
      count('EV prepared hits after a missed draw');
      return other;
    };
  }

  const PREPARED_LIMIT = 8, PREPARED_ASSIGNMENTS = 32;
  function preparedDamage(assignments, run) {
    // A prepared assignment can introduce a chance absent from
    // the replay's dice. Ask the simulator about both outcomes of
    // a single yes/no question. Decline any other draws.
    let asked = false, answer = false;
    const noDice = override(battle.prng, 'random', () => { throw UNRESOLVED_DRY; });
    const undo = override(battle.prng, 'randomChance', () => {
      // Keep both answers inside the same preparation budget. A
      // wider group can still be read after splitting its items.
      if (asked || 2 * assignments > PREPARED_LIMIT) throw UNRESOLVED_DRY;
      asked = true;
      return answer;
    });
    try {
      const first = run();
      if (!asked) return [first];
      asked = false;
      answer = true;
      count('prepared Damage events read with both chance outcomes');
      return [first, run()];
    } finally {
      undo();
      noDice();
    }
  }

  // Attribute only the original species' own ability. A copied
  // ability has no slot in this species map, even with the same name.
  function originalAbility(owner, candidate) {
    const p = owner.pokemon;
    if (moved(p) || p.species !== battle.dex.species.get(p.set.species)) return false;
    const original = hiddenSlots.find(s => s.kind === 'ability' && s.rec === owner);
    const slot = original?.bySpecies.get(p.species);
    return slot === candidate && slot.ids.length === original.ids.length;
  }

  function abilityIndex(owner, prep) {
    return prep.slots.findIndex(slot => slot.kind === 'ability' && slot.rec === owner && originalAbility(owner, slot));
  }

  function keepAbilities(owner, ids, fits) {
    // A single supporting assignment suffices, including an inert
    // default shared by several abilities. An unasked id stays open.
    const supported = id => (fits.get(id) ?? fits.get(''))?.size;
    if (supported(toID(owner.pokemon.set.ability))) {
      for (const id of ids) if (supported(id) === 0) (owner.refusedAbilities ||= new Set()).add(id);
    }
  }

  const statRoom = { defence: 350_000, attack: 200_000 };
  function preparedMoveChange(T, original, ctx) {
    const { preparation: prep, source, target } = original;
    const shown = provenLines(ctx.lines, ctx.dice);
    const sameStat = (a, b) => a === b || (a && b && a.attack === b.attack && a.dep.owner === b.dep.owner
      && a.dep.stat === b.dep.stat && a.dep.forme === b.dep.forme);
    const replay = preparedReplay(original, ctx, ({ branch, effect, assign, read, assignments, hasEvent, watchEvent, start, verifyTarget }) => {
      const items = snapItems([target]);
      const altCtx = { ...ctx, effect, items, shown, preparedNoEvent: !hasEvent };
      const startKey = start ? `${start.event}:${start.repeats || 0}` : '';
      const prepared = { assign, startKey, ord: `${original.ord}:prep:${assign.map(([, id]) => id).join('|')}${startKey ? `:${startKey}` : ''}`, assignments };
      let prepEvents = null;
      if (hasEvent) {
        const events = new Map();
        prepEvents = events;
        altCtx.watchEvent = watchEvent;
        altCtx.preparedEvent = (M, h, x) => {
          const key = `${M}|${h}|${x}`;
          if (!events.has(key)) {
            if (events.size >= 8192) throw UNRESOLVED_DRY;
            events.set(key, memo(`prepdmgev|${prepared.ord}|${key}`,
              () => preparedDamage(assignments, () => runDamage(altCtx, T, M, h, x, false))));
          }
          return events.get(key);
        };
      }
      if (!read) {
        // Handler discovery includes the post-calculation state, even for
        // an assignment the scaffold did not hold on the field.
        return true;
      }
      if (!hasEvent && shown?.length) throw UNRESOLVED_DRY;
      const hit = analyseHit(source, target, branch.move, branch.clone, branch.crit, branch.raw,
        branch.items, original.getDamage, branch.draws, branch.hpBefore, false, prepared);
      if (!hit.supported || hit.backSets) throw UNRESOLVED_DRY;
      if (verifyTarget) {
        const tHit = verifyTarget.hit;
        const branchSame = (effect?.id || '') === verifyTarget.effectId && branch.raw === verifyTarget.raw
          && branch.crit === verifyTarget.crit && hasEvent === verifyTarget.hasEvent;
        const shapeSame = branchSame && hit.vhMeta && tHit.vhMeta && hit.vhRows && tHit.vhRows
          && hit.vhMeta.shape === tHit.vhMeta.shape && hit.vhMeta.dims === tHit.vhMeta.dims
          && hit.natureUnion === tHit.natureUnion && hit.sStatesSig === tHit.sStatesSig
          && hit.aVals.length === tHit.aVals.length && hit.aVals.every((v, k) => v === tHit.aVals[k])
          && sameStat(hit.natureAxis, tHit.natureAxis)
          && hit.vhRows.size === tHit.vhRows.size;
        let rowsSame = shapeSame;
        if (rowsSame) {
          for (const [k, expRow] of tHit.vhRows) {
            const gotRow = hit.vhRows.get(k);
            if (!gotRow || gotRow.length !== expRow.length || gotRow.some((v, m) => v !== expRow[m])) {
              rowsSame = false;
              break;
            }
          }
        }
        let eventsSame = rowsSame;
        if (eventsSame && hasEvent && verifyTarget.prepEvents) {
          for (const [evKey, expEv] of verifyTarget.prepEvents) {
            const [M, h, x] = evKey.split('|').map(Number);
            const gotEv = altCtx.preparedEvent(M, h, x);
            if (!sameAnswer(gotEv, expEv)) { eventsSame = false; break; }
          }
        }
        if (eventsSame) return { hit, verifiedSame: true };
      }
      const change = moveChange(T, hit, branch.raw, altCtx);
      return { hit, change, effectId: effect?.id || '', raw: branch.raw, crit: branch.crit, hasEvent, prepEvents };
    });
    if (!replay && !(ev && prep?.batch)) return null;
    hiddenSafe++;
    try {
      const side = ev && original.S && !!original.S.kn.known !== !!T.kn.known
        ? (T.kn.known ? 'attack' : 'defence') : null;
      const runPreparedStat = () => {
        if (!side || !statRoom[side] || natureHits.covered?.has(ctx.startAt)) return null;
        // A wide or unresolved preparation cannot displace the ordinary reading
        // of a later hit. Abandon an incomplete table at its separate cap.
        const start = proofEvents(), until = natureHits.until;
        natureHits.until = start + statRoom[side];
        try {
          return preparedStatChange(T, original, ctx);
        } finally {
          const cost = proofEvents() - start;
          statRoom[side] = Math.max(0, statRoom[side] - cost);
          natureHits.until = until + cost;
          count('EV pooled preparation events', cost);
        }
      };
      // A simultaneous hit needs the stored-stat path, with its own
      // probe budget and a complete union across hidden assignments.
      if (!replay) return runPreparedStat();
      const mode = { source, moveStreak: prep.moveStreak ?? 5 };
      const alternatives = memoAlts(`prepalts|${original.ord}`, prep.slots,
        () => hiddenAlternatives(null, prep.slots, assign => {
          replay(assign, false, 1);
          for (const [slot, id] of assign) {
            const start = freshVolatile(slot, id, mode);
            if (start?.event) replay(assign, false, 1, { ...start, repeats: 0 });
          }
        }, mode), PREPARED_LIMIT);
      // An unresolved critical ratio can stop the first pass. The
      // stored-stat reader can fix the observed outcome and replay
      // preparation again from scratch under every relevant assignment.
      if (alternatives === false || alternatives?.length > PREPARED_ASSIGNMENTS) return side === 'attack' ? runPreparedStat() : null;
      if (alternatives?.length > PREPARED_LIMIT) return runPreparedStat();
      const assignments = alternatives || [[]];
      const runs = [];
      const baseBranchIndex = [];
      for (const assign of assignments) {
        baseBranchIndex.push(runs.length);
        runs.push([assign, null]);
        for (const [slot, id] of assign) {
          const start = freshVolatile(slot, id, mode);
          if (!start?.event) continue;
          for (let r = 0; r <= (start.maxRepeats || 0); r++) {
            runs.push([assign, { ...start, repeats: r }]);
          }
        }
      }
      if (runs.length > 16) return runPreparedStat();
      const prevPrepRun = rowRun;
      rowRun = { restore: null, depth: state.dry + 1, extra: prep.pokemon };
      let branches;
      try {
        branches = runs.map(([assign, start]) => replay(assign, true, runs.length, start));
      } catch (error) {
        rowRun = prevPrepRun;
        if (error !== UNRESOLVED_DRY) throw error;
        return runPreparedStat();
      }
      try {
      if (verifyHidden()) {
        // With nothing found bearing on it, the one replay stands for no
        // item or ability on every slot: check each alternative against it.
        // Verification must not spend or trip the proof budget.
        const sameExpected = (a, b) => a === b || (a && b
          && a.dim === b.dim
          && sameAnswer(a.via, b.via)
          && sameAnswer(a.sourceStates, b.sourceStates)
          && sameAnswer(a.sourceMembers, b.sourceMembers)
          && sameAnswer(a.table, b.table)
          && sameAnswer(a.lethal, b.lethal)
          && sameStat(a.natureAxis, b.natureAxis)
          && sameAnswer(a.natureAxis?.support, b.natureAxis?.support));
        const Srec = byPokemon.get(source);
        const canCachePrep = !ev && !readTraining && !original.stored && !checkingHidden && !hiddenTaint && Srec;
        const verifiedPrep = canCachePrep ? (rawCache.__verifiedPrepPatches ||= new Map()) : null;
        const shownSig = shown ? shown.join('\n') : (shown === null ? 'null' : '');
        const prepBaseKey = verifiedPrep
          ? JSON.stringify([original.ord, Srec.id, T.id, original.clone.id, original.crit, ctx.startAt, ctx.drawAt, ctx.before, ctx.effect?.id || '', shownSig])
          : null;
        const canonRefKey = ref => ref.map(([s, v]) => `${s.rec.id}:${s.kind}:${v}`).sort().join('|');
        checkingHidden++;
        try {
          const checked = alternatives || [prep.slots.map(slot => [slot, ''])];
          for (const [i, assign] of checked.entries()) {
            const expectedBranch = branches[baseBranchIndex[i]];
            const expected = expectedBranch.change;
            const eHit = expectedBranch.hit;
            const assignKey = prepBaseKey ? `${prepBaseKey}|${canonRefKey(assign)}` : null;
            const hasCoverageData = Boolean(eHit?.vhMeta && eHit?.vhRows?.size);
            for (const [j, [slot, id]] of assign.entries()) {
              if (id !== '') continue;
              for (const alternative of slot.ids) {
                if (!alternative || assignments.some(a => a.some(([s, value]) => s === slot && value === alternative))) continue;
                if (hasItemClause && slot.kind === 'item'
                  && assign.some(([s2, value]) => s2 !== slot && s2.kind === 'item' && s2.rec.side === slot.rec.side && value === alternative)) continue;
                const reference = assign.slice();
                reference[j] = [slot, alternative];
                const pKey = assignKey ? `${assignKey}|${canonRefKey(reference)}` : null;
                let pEntry = pKey ? verifiedPrep.get(pKey) : null;
                if (pEntry && hasCoverageData
                  && pEntry.effectId === expectedBranch.effectId
                  && pEntry.raw === expectedBranch.raw
                  && pEntry.crit === expectedBranch.crit
                  && pEntry.hasEvent === expectedBranch.hasEvent
                  && pEntry.shape === eHit.vhMeta.shape) {
                  let covered = true;
                  for (const k of eHit.vhRows.keys()) if (!pEntry.patches.has(k)) { covered = false; break; }
                  if (covered && expectedBranch.hasEvent && expectedBranch.prepEvents) {
                    for (const ek of expectedBranch.prepEvents.keys()) if (!pEntry.events.has(ek)) { covered = false; break; }
                  }
                  if (covered && eHit.vhMeta.tStates) {
                    for (const ts of eHit.vhMeta.tStates) if (!pEntry.tStates.has(ts)) { covered = false; break; }
                  }
                  if (covered && eHit.vhMeta.sStates) {
                    for (const ss of eHit.vhMeta.sStates) if (!pEntry.sStates.has(ss)) { covered = false; break; }
                  }
                  if (covered) continue;
                }
                let res;
                try {
                  res = verifyAlternatives(() => replay(reference, true, runs.length, null, expectedBranch));
                } catch (error) {
                  if (error !== UNRESOLVED_DRY) throw error;
                }
                if (!res?.verifiedSame && !sameExpected(res?.change, expected)) {
                  throw new Error(`${original.clone.name}: ${slot.rec.id}'s hidden ${slot.kind} ${alternative} changes the rows of its move preparation`);
                }
                if (pKey && hasCoverageData && !hiddenTaint && res?.verifiedSame) {
                  if (!pEntry || pEntry.effectId !== expectedBranch.effectId || pEntry.raw !== expectedBranch.raw
                    || pEntry.crit !== expectedBranch.crit || pEntry.hasEvent !== expectedBranch.hasEvent
                    || pEntry.shape !== eHit.vhMeta.shape) {
                    if (verifiedPrep.size >= 8192) evictOldest(verifiedPrep);
                    pEntry = {
                      effectId: expectedBranch.effectId,
                      raw: expectedBranch.raw,
                      crit: expectedBranch.crit,
                      hasEvent: expectedBranch.hasEvent,
                      shape: eHit.vhMeta.shape,
                      patches: new Set(),
                      events: new Set(),
                      tStates: new Set(),
                      sStates: new Set(),
                    };
                    verifiedPrep.set(pKey, pEntry);
                  }
                  for (const k of eHit.vhRows.keys()) pEntry.patches.add(k);
                  if (expectedBranch.hasEvent && expectedBranch.prepEvents) {
                    for (const ek of expectedBranch.prepEvents.keys()) pEntry.events.add(ek);
                  }
                  if (eHit.vhMeta.tStates) for (const ts of eHit.vhMeta.tStates) pEntry.tStates.add(ts);
                  if (eHit.vhMeta.sStates) for (const ss of eHit.vhMeta.sStates) pEntry.sStates.add(ss);
                }
              }
            }
          }
        } finally {
          checkingHidden--;
        }
      }
      } finally {
        rowRun = prevPrepRun;
      }
      const changes = branches.map(b => b.change);
      const first = changes[0];
      const sameAxes = changes.every(c => c.dim === first.dim && sameAnswer(c.via, first.via)
        && sameAnswer(c.sourceStates, first.sourceStates) && sameAnswer(c.sourceMembers, first.sourceMembers)
        && sameAnswer(c.extras, first.extras));
      let table;
      let lethal;
      if (sameAxes && changes.length === 1) {
        table = first.table;
        lethal = first.lethal;
      } else if (sameAxes) {
        table = new Map();
        lethal = new Map();
        const nChanges = changes.length;
        const rowBuf = new Array(nChanges);
        const lethBuf = new Array(nChanges);
        const tupleCache = new Map();
        for (const g of first.table.keys()) {
          let allSame = true;
          let firstRow = null;
          let firstLeth = null;
          let allZeroLeth = true;
          let node = tupleCache;
          for (let ci = 0; ci < nChanges; ci++) {
            const c = changes[ci];
            const row = c.table.get(g) || null;
            const leth = row ? c.lethal.get(g) : null;
            const isZeroLeth = Boolean(leth && leth.buffer === zeroBuf.buffer);
            rowBuf[ci] = row;
            lethBuf[ci] = leth;
            if (row) {
              if (!firstRow) { firstRow = row; firstLeth = leth; }
              else if (row !== firstRow || (leth !== firstLeth && !(isZeroLeth && firstLeth.buffer === zeroBuf.buffer))) allSame = false;
              if (!isZeroLeth) allZeroLeth = false;
            } else if (firstRow) {
              allSame = false;
            }
            let next = node.get(row);
            if (!next) node.set(row, next = new Map());
            node = next;
            const lKey = isZeroLeth ? zeroBuf : leth;
            let nextL = node.get(lKey);
            if (!nextL) node.set(lKey, nextL = new Map());
            node = nextL;
          }
          const cached = node.get(0);
          if (cached) {
            table.set(g, cached[0]);
            lethal.set(g, cached[1]);
            continue;
          }
          let outRow, outLeth;
          if (allSame && firstRow) {
            outRow = firstRow;
            outLeth = firstLeth;
          } else if (allZeroLeth) {
            const seen = new Set();
            for (let ci = 0; ci < nChanges; ci++) {
              const row = rowBuf[ci];
              if (!row) continue;
              for (let i = 0; i < row.length; i++) seen.add(row[i]);
            }
            const n = seen.size;
            outRow = new Int32Array(n);
            let idx = 0;
            for (const p of seen) outRow[idx++] = p;
            outLeth = zeroBytes(n);
          } else {
            const pairs = new Map();
            for (let ci = 0; ci < nChanges; ci++) {
              const row = rowBuf[ci];
              if (!row) continue;
              const leth = lethBuf[ci];
              for (let i = 0; i < row.length; i++) {
                const p = row[i];
                pairs.set(p, (pairs.get(p) || 0) | leth[i]);
              }
            }
            const n = pairs.size;
            outRow = new Int32Array(n);
            outLeth = new Uint8Array(n);
            let idx = 0;
            for (const [p, l] of pairs) { outRow[idx] = p; outLeth[idx++] = l; }
          }
          node.set(0, [outRow, outLeth]);
          table.set(g, outRow);
          lethal.set(g, outLeth);
        }
      } else {
        if (T.chain.size > 4096) return null;
        table = new Map();
        lethal = new Map();
        for (const [k, hs] of T.chain) for (const h of hs) {
          if (++unionHpVer >= 0xffffffff) { unionHpStamp.fill(0); unionHpVer = 1; }
          let n = 0;
          for (let ci = 0; ci < changes.length; ci++) {
            const c = changes[ci];
            const cg = keyGroup(c, k) * HP_BITS + h;
            const row = c.table.get(cg);
            if (!row) continue;
            const leth = c.lethal.get(cg);
            for (let i = 0; i < row.length; i++) {
              const p = row[i] % HP_BITS;
              if (unionHpStamp[p] !== unionHpVer) {
                unionHpStamp[p] = unionHpVer;
                unionHpLethal[p] = leth[i];
                unionHpList[n++] = p;
              } else {
                unionHpLethal[p] |= leth[i];
              }
            }
          }
          const g = k * HP_BITS + h;
          const outRow = unionHpList.slice(0, n);
          const outLeth = new Uint8Array(n);
          for (let i = 0; i < n; i++) outLeth[i] = unionHpLethal[outRow[i]];
          table.set(g, outRow);
          lethal.set(g, outLeth);
        }
      }
      // Never inherit just the first branch's stat proof. Each branch
      // already paired its amounts with its own Damage event. Leave the
      // rows separate so any branch can support the displayed HP.
      const axis = first.natureAxis;
      let natureAxis = null;
      if (sameAxes && axis && changes.every(c => sameStat(axis, c.natureAxis))) {
        // A completed assignment supports exactly the attack values
        // whose Damage outcomes fit the known target's HP. Only read
        // original slots on the same attacker as the stored stat.
        const slots = [];
        const record = ev && !natureHits.covered?.has(ctx.startAt) && natureHits.holdDamage;
        if (ev && axis.attack && T.kn.known && T.exact && runs.length > 1 && axis.dep.owner === original.S &&
            changes.every(c => c.natureAxis.support.size)) {
          const ability = abilityIndex(original.S, prep);
          if (ability >= 0) slots.push(ability);
          if (record && !changedItems.has(original.S.pokemon)) {
            const item = prep.slots.findIndex(slot => slot.rec === original.S && slot.kind === 'item');
            if (item >= 0) slots.push(item);
          }
        }
        const support = changes.flatMap((c, i) => !slots.length ? [...c.natureAxis.support] :
          Array.from(c.natureAxis.support, ([g, row]) => [g, row, runs[i][0]]));
        natureAxis = { ...axis, support, slots, record };
      }
      count('hits read under alternate move preparations');
      original.supported = true;
      original.natureUnion = branches.some(b => b.hit.natureUnion);
      return {
        ...first, table, lethal, natureAxis, rolls: null, rollAt: null, realRoll: null, unpinned: true, uncertain: true, backUncertain: true,
        ...(sameAxes ? {} : { byKey: true, dim: null, via: null, sourceStates: null, sourceMembers: null, extras: [], off: null }),
        move: ctx.effect,
      };
    } finally {
      hiddenSafe--;
    }
  }

  /**
   * A hit on `T`, as every (attacking stat, attacker HP state) it could have
   * come through. The two are packed into one `via`: `a + SPAN * state`.
   *
   * Where the replay shows what the hit's `Damage` event printed, a candidate
   * whose own `Damage` event, run in the same position on the same dice,
   * prints something else - a Focus Sash, Sturdy or Endure announcing itself
   * where the replay shows none, or none where it shows one - could not have
   * printed the replay, and is dropped.
   */
  function moveChange(T, hit, dealt, ctx) {
    const clamp = x => (typeof x === 'number' && x !== 0 ? Math.max(1, x) : x);
    const modified = clamp(hit.real) !== clamp(dealt);
    const table = new Map();
    const rolls = new Map();
    let shown = ctx.shown !== undefined ? ctx.shown : provenLines(ctx.lines, ctx.dice);
    if (shown && ctx.shown === undefined && typeof ctx.before === 'number'
      && !sameLines(damageEvent(hit, ctx, T, T.pokemon.maxhp, ctx.before, clamp(hit.real)).lines, ctx.lines.lines)) {
      note(hit.what || `${named(hit.S)}'s ${hit.clone.name} hit ${named(T)}`,
        'its Damage event run again at its own Stat Points did not print what the real one did, so what it printed was not read');
      shown = null;
    }
    // Which pairs a display that says the Pokemon survived a lethal hit allows:
    // lethal before the `Damage` event, and left standing by it with every
    // chance in it granted - each die at the bottom of its range, where
    // `randomChance` succeeds - since the line proves a Focus Band's came up
    // whatever this replay's die did. Such a pair is left on 1 HP.
    const lethal = new Map();
    // Route each amount through the same Damage event as its HP row.
    // On a wide incoming HP chain omit this projection as a whole.
    const groups = groupsOf(T, hit.def);
    const axis = hit.natureAxis;
    const support = axis && groups.size <= 2048
      && axis.assignments * groups.size * Math.max(...axis.byAmount.map(row => row.size)) <= 131072
      ? new Map() : null;
    if (axis && !support) count('nature projections over the HP row budget');
    const recordLeft = (g, left, stats, amount) => {
      if (left === null) return;
      if (!support.has(g)) support.set(g, []);
      support.get(g).push([left, stats, amount]);
    };
    let sourceStates = hit.sStates;
    let sourceMembers = hit.sMembers;
    let nS = sourceStates.length;
    // In a lookahead conditional on the played party each bench slot
    // already has its own member. With no other candidate, the check
    // that two slots can be filled by distinct members adds nothing.
    // The ordinary trace can then suggest rolls for this party. A
    // strict reading always checks the masks over all eligible parties.
    const hasBackMasks = !!(hit.backGroupMasks && (!fixedParty || hit.backUncertain) &&
      hit.backGroupMasks.every(m => m > 0));
    const backMasks = hasBackMasks ? new Map() : null;
    // A hidden assignment can install a Damage handler. Across one
    // hit, amount, assignment and set of dice, share a positive-HP
    // answer only when the handler read none of patchAll's varying
    // fields. Include the EV on the set, and watch every nested event.
    const stop = [];
    if (hiddenSlots.length && !ctx.preparedEvent && !ctx.watchEvent && !checkingHidden && !T.kn.known) {
      const track = { shared: new Map(), active: false, read: false };
      const p = T.pokemon;
      const fields = [[p, 'hp'], [p, 'maxhp'], [p, 'baseMaxhp']];
      if (typeof p.set?.evs?.hp === 'number') fields.push([p.set.evs, 'hp']);
      for (const [obj, k] of fields) {
        const undo = watchProp(obj, k,
          () => { if (track.active && !livenessDepth) track.read = true; },
          () => { if (track.active) track.read = true; });
        if (undo) stop.push(undo);
      }
      if (stop.length === fields.length) ctx = { ...ctx, eventInputs: track };
    }
    const prevRowRun = rowRun;
    rowRun = { restore: null, depth: state.dry + 1 };
    try {
    if (hit.classInfo && !hasBackMasks && !hit.alts && !ctx.preparedEvent) {
      const { nSC, nAC, nDC, tIdxOf, sIdxOf, aIdxOf, dIdxOf, classRows } = hit.classInfo;
      // The simulator has already merged source HPs with identical rows
      // for every stat pair and target state. Carry one row per class
      // through the HP walk. Gates, joint projections and exact paths
      // still use the actual (maximum HP, current HP) of each member.
      // The hit itself retains the original indexing for other consumers.
      const bySource = hit.sourceHp && nSC < nS && !hit.extras?.length && !sourceMembers &&
        !hit.natureUnion && !hiddenSlots.length && !(VERIFY_TRACE && !recordTrace);
      if (bySource) {
        sourceMembers = Array.from({ length: nSC }, () => []);
        for (let i = 0; i < nS; i++) sourceMembers[sIdxOf[i]].push(sourceStates[i]);
        sourceStates = sourceMembers.map(members => members[0]);
        count('source HP rows shared', nS - nSC);
        nS = nSC;
      }
      const mcPrefix = `mc|${channel}|${hit.ord}${passKey}|${dealt}|${shown ? shown.join('\u0000') : '-'}|${hit.aVals.join(',')}|${bySource ? 'class:' : ''}${hit.sStatesSig}`;
      const store = hit.natureUnion ? null : transitionCache(cache);
      let prior = store?.byHit.get(mcPrefix);
      const keep = (g, entry) => {
        if (hiddenTaint || store.remaining <= 0) return;
        if (!prior) store.byHit.set(mcPrefix, prior = new Map());
        prior.set(g, entry);
        store.remaining -= 1024 + entry.pairs.length * 16;
      };
      let cap = 64;
      let pairs = new Int32Array(cap);
      let rs = new Uint8Array(cap);
      let fatal = new Uint8Array(cap);
      const rOff = hit.backShifted ? ROLLS : 0;
      const realRoll = hit.realRoll;
      const decStart = new Int32Array(nAC * nSC);
      const decLen = new Int32Array(nAC * nSC);
      const decHasFatal = new Uint8Array(nAC * nSC);
      let decCap = 256;
      let decLefts = new Int32Array(decCap);
      let decFatals = new Uint8Array(decCap);
      let decFirstRs = new Uint8Array(decCap);
      let natureOutcomesDecoded = 0;
      let natureHpEntries = 0;
      // Same target and defence classes, same current HP: these rows
      // differ only when they ask Damage about a particular maximum.
      const byClass = new Map();
      // Within a target/defence class the simulator rows are the same.
      // If every outcome followed the ordinary integer path below (no
      // Damage event), all that changes above the largest amount is the
      // starting HP. Keep the order, tags, chosen faces and duplicates of
      // that path. Never extrapolate across its lethal boundary.
      const translations = !modified ? new Map() : null;
      for (const [g, [hp, d, h]] of groups) {
        const hitCached = prior?.get(g);
        if (hitCached) {
          table.set(g, hitCached.pairs);
          rolls.set(g, hitCached.rs);
          lethal.set(g, hitCached.fatal);
          continue;
        }
        const M = maxHp(T, hp);
        const tIdx = tIdxOf(hp, h);
        const dIdx = dIdxOf[d];
        const key = tIdx >= 0 && dIdx >= 0 ? (tIdx * nDC + dIdx) * HP_BITS + h : null;
        const same = byClass.get(key);
        if (same && !VERIFY_ROWS) {
          table.set(g, same.pairs);
          rolls.set(g, same.rs);
          lethal.set(g, same.fatal);
          if (same.support) support.set(g, same.support);
          if (hit.natureUnion) natureHpEntries += same.pairs.length;
          natureOutcomesDecoded += same.decoded;
          count('damage class tables shared across max HP');
          continue;
        }
        const decodedBefore = natureOutcomesDecoded;
        let ranEvent = false;
        const group = tIdx * nDC + dIdx;
        const source = tIdx >= 0 && dIdx >= 0 && translations?.get(group);
        let translated = null;
        let translatedSupport = null;
        if (source && h > source.max && (!support || (source.support && h > source.supportMax))) {
          const delta = h - source.h;
          if (!delta) translated = source.entry;
          else {
            const { pairs: from, rs, fatal } = source.entry;
            const shifted = new Int32Array(from.length);
            for (let j = 0; j < from.length; j++) shifted[j] = from[j] + delta;
            translated = { pairs: shifted, rs, fatal };
          }
          if (support) translatedSupport = delta ? source.support.map(([left, stats, amount]) => [left + delta, stats, amount]) : source.support;
          count('damage tables shifted within a class');
          if (!VERIFY_ROWS) {
            if (hit.natureUnion) {
              natureHpEntries += translated.pairs.length;
              natureOutcomesDecoded += source.decoded;
            } else {
              keep(g, translated);
            }
            if (support) support.set(g, translatedSupport);
            table.set(g, translated.pairs);
            rolls.set(g, translated.rs);
            lethal.set(g, translated.fatal);
            continue;
          }
        }
        let max = -1;
        let supportMax = -1;
        let n = 0;
        let anyFatal = false;
        if (tIdx >= 0 && dIdx >= 0) {
          let outcomes = null;
          const outcome = (value) => {
            if (!outcomes) outcomes = new Map();
            let o = outcomes.get(value);
            if (o) return o;
            let x = clamp(value);
            let left = h;
            o = null;
            if (typeof x === 'number' && (modified || x >= h)) ranEvent = true;
            if (typeof x === 'number' && x > 0) {
              if (modified || x >= h) {
                const ev = damageEvent(hit, ctx, T, M, h, x);
                if (shown && !sameLines(ev.lines, shown)) o = { left: null, fatal: 0 };
                x = clamp(ev.value);
              }
              if (!o && typeof x === 'number' && x > 0) left = Math.max(0, h - Math.trunc(x));
            }
            if (!o) {
              const raw = clamp(value);
              o = { left, fatal: typeof raw === 'number' && raw >= h && h - Math.trunc(clamp(damageEvent(hit, ctx, T, M, h, raw, true).value)) >= 1 ? 1 : 0 };
            }
            outcomes.set(value, o);
            return o;
          };
          if (support) {
            for (const [amount, stats] of axis.byAmount[dIdx]) {
              if (!modified && typeof amount === 'number' && amount >= 0 && amount < h && (amount | 0) === amount) {
                if (amount > supportMax) supportMax = amount;
                recordLeft(g, h - amount, stats, amount);
              } else {
                supportMax = Infinity;
                recordLeft(g, outcome(amount).left, stats, amount);
              }
            }
          }
          decStart.fill(-1);
          let decUsed = 0;
          const tBase = tIdx * nSC;
          for (let ai = 0; ai < hit.aVals.length; ai++) {
            const a = hit.aVals[ai];
            const aIdx = aIdxOf[a];
            if (aIdx < 0) continue;
            for (let si = 0; si < nS; si++) {
              const sIdx = bySource ? si : sIdxOf[si];
              const ci = aIdx * nSC + sIdx;
              let off = decStart[ci];
              if (off === -1) {
                const row = classRows[((tBase + sIdx) * nAC + aIdx) * nDC + dIdx];
                if (!row || !row.length) {
                  decStart[ci] = -2;
                  continue;
                }
                if (hit.natureUnion) natureOutcomesDecoded += row.length;
                if (decUsed + row.length > decCap) {
                  while (decUsed + row.length > decCap) decCap *= 2;
                  const grow = (arr, Type) => { const out = new Type(decCap); out.set(arr); return out; };
                  decLefts = grow(decLefts, Int32Array);
                  decFatals = grow(decFatals, Uint8Array);
                  decFirstRs = grow(decFirstRs, Uint8Array);
                }
                off = decUsed;
                let hasF = 0;
                if (++mStamp >= 0xffffffff) { mcStamp.fill(0); mStamp = 1; }
                for (let r = 0; r < row.length; r++) {
                  const val = row[r];
                  let oLeft;
                  let oFatal;
                  if (!modified && typeof val === 'number' && val >= 0 && val < h && (val | 0) === val) {
                    oLeft = h - val;
                    oFatal = 0;
                    if (val > max) max = val;
                  } else {
                    max = Infinity;
                    const o = outcome(val);
                    if (o.left === null) continue;
                    oLeft = o.left;
                    oFatal = o.fatal;
                  }
                  const key = (oLeft << 1) | oFatal;
                  if (mcStamp[key] === mStamp) {
                    if (r + rOff === realRoll) decFirstRs[mcSlot[key]] = realRoll;
                    continue;
                  }
                  mcStamp[key] = mStamp;
                  mcSlot[key] = decUsed;
                  decLefts[decUsed] = oLeft;
                  decFatals[decUsed] = oFatal;
                  if (oFatal) hasF = 1;
                  decFirstRs[decUsed] = r + rOff;
                  decUsed++;
                }
                const len = decUsed - off;
                if (len === 0) {
                  decStart[ci] = -2;
                  continue;
                }
                decStart[ci] = off;
                decLen[ci] = len;
                decHasFatal[ci] = hasF;
              } else if (off === -2) {
                continue;
              }
              const len = decLen[ci];
              const v = (a + SPAN * si) * HP_BITS;
              if (n + len > cap) {
                while (n + len > cap) cap *= 2;
                const grow = (arr, Type) => { const out = new Type(cap); out.set(arr); return out; };
                pairs = grow(pairs, Int32Array);
                rs = grow(rs, Uint8Array);
                fatal = grow(fatal, Uint8Array);
              }
              if (decHasFatal[ci]) {
                if (!anyFatal) {
                  fatal.fill(0, 0, n);
                  anyFatal = true;
                }
                for (let u = 0; u < len; u++) {
                  pairs[n] = v + decLefts[off + u];
                  rs[n] = decFirstRs[off + u];
                  fatal[n] = decFatals[off + u];
                  n++;
                }
              } else if (anyFatal) {
                for (let u = 0; u < len; u++) {
                  pairs[n] = v + decLefts[off + u];
                  rs[n] = decFirstRs[off + u];
                  fatal[n] = 0;
                  n++;
                }
              } else {
                for (let u = 0; u < len; u++) {
                  pairs[n] = v + decLefts[off + u];
                  rs[n] = decFirstRs[off + u];
                  n++;
                }
              }
            }
          }
        }
        const entry = { pairs: pairs.slice(0, n), rs: rs.slice(0, n), fatal: anyFatal ? fatal.slice(0, n) : zeroBytes(n) };
        if (same && VERIFY_ROWS && (ranEvent || same.pairs.length !== n ||
            !['pairs', 'rs', 'fatal'].every(k => sameGrid(same[k], entry[k])) ||
            same.support?.length !== support?.get(g)?.length ||
            same.support?.some(([left, stats], i) => left !== support.get(g)[i][0] || stats !== support.get(g)[i][1]))) {
          throw new Error('VERIFY_ROWS: shared damage class changed with maximum HP');
        }
        if (!ranEvent && key !== null) byClass.set(key, {
          ...entry, decoded: natureOutcomesDecoded - decodedBefore, support: support?.get(g),
        });
        if (translated && (!sameRow(entry.pairs, translated.pairs) || !sameRow(entry.rs, translated.rs) || !sameRow(entry.fatal, translated.fatal)
          || (translatedSupport && (translatedSupport.length !== support?.get(g)?.length
            || translatedSupport.some(([left, stats], idx) => left !== support.get(g)[idx][0] || stats !== support.get(g)[idx][1]))))) {
          throw new Error(`a shifted damage table differs from the original on hit ${hit.ord}`);
        }
        if (translations && !source && !ranEvent && n && Number.isFinite(max) && (!support || Number.isFinite(supportMax))) {
          translations.set(group, {
            h, max, entry, decoded: natureOutcomesDecoded - decodedBefore,
            supportMax, support: support?.get(g) || null,
          });
        }
        if (hit.natureUnion) natureHpEntries += n;
        else keep(g, entry);
        table.set(g, entry.pairs);
        rolls.set(g, entry.rs);
        lethal.set(g, entry.fatal);
      }
      count('nature damage outcomes decoded', natureOutcomesDecoded);
      count('nature damage HP table entries', natureHpEntries);
    } else {
      // Without the target's HP in the calculation, a row depends on the
      // defence value alone: looked up once per value, not once per HP.
      const rowsByD = new Map();
      const rowsOf = (d, hp, h) => {
        if (hit.targetHp) return hit.aVals.flatMap(a => hit.sStates.map((_, si) => hit.rowAt(a, d, hp, h, si)));
        let list = rowsByD.get(d);
        if (!list) {
          list = hit.aVals.flatMap(a => hit.sStates.map((_, si) => hit.rowAt(a, d, null, null, si)));
          rowsByD.set(d, list);
        }
        return list;
      };
      let cap = 64;
      let pairs = new Int32Array(cap);
      let rs = new Uint8Array(cap);
      let fatal = new Uint8Array(cap);
      let bms = hasBackMasks ? new Int32Array(cap) : null;
      let natureOutcomesDecoded = 0;
      let natureHpEntries = 0;
      const simpleDamage = !ctx.preparedEvent && !modified;
      const rOff = hit.backShifted || hit.alts ? ROLLS : 0;
      const realRoll = hit.realRoll;
      const backGroupMasks = hit.backGroupMasks;
      // Without the target's HP in the rows, a group's table reads its max HP
      // only through a Damage event. Groups that ran none and share a defence
      // value and current HP have the same table.
      const byDefenceAndHp = hit.targetHp || ctx.preparedEvent ? null : new Map();
      const translationsByD = !hit.targetHp && simpleDamage ? new Map() : null;
      // All defences in a group ask exactly the same event about the
      // same amount. Keep the whole answer, including every alternative.
      const eventRows = hit.alts && !checkingHidden && !ctx.preparedEvent ? new Map() : null;
      let answers = 0;
      // A row whose every roll is a whole, non-negative damage leaves the same
      // distinct amounts at any HP above its largest: each amount's first roll
      // and its Back masks, read once per row rather than once per group.
      const plainRows = simpleDamage ? new Map() : null;
      const plainOf = (row) => {
        let plain = plainRows.get(row);
        if (plain !== undefined) return plain;
        plain = null;
        let max = -1;
        let ok = true;
        for (let r = 0; r < row.length; r++) {
          const val = row[r];
          if (typeof val !== 'number' || val < 0 || (val | 0) !== val) { ok = false; break; }
          if (val > max) max = val;
        }
        if (ok) {
          const slotOf = new Map();
          const vals = [];
          const firsts = [];
          const masks = [];
          for (let r = 0; r < row.length; r++) {
            const val = row[r];
            const rr = r + rOff;
            const bMask = backGroupMasks ? backGroupMasks[r >>> 4] : 0;
            const slot = slotOf.get(val);
            if (slot !== undefined) {
              masks[slot] |= bMask;
              if (rr === realRoll) firsts[slot] = rr;
              continue;
            }
            slotOf.set(val, vals.length);
            vals.push(val);
            firsts.push(rr < 255 ? rr : 255);
            masks.push(bMask);
          }
          plain = { max, vals: Int32Array.from(vals), firsts: Uint8Array.from(firsts), masks: Int32Array.from(masks) };
        }
        plainRows.set(row, plain);
        return plain;
      };
      for (const [g, [hp, d, h]] of groups) {
        const same = byDefenceAndHp?.get(d * HP_BITS + h);
        if (same) {
          if (support && same.support) support.set(g, same.support);
          // The table and its parallel masks are never mutated after
          // publication. Share the decoded row across these groups too.
          table.set(g, same.pairs);
          rolls.set(g, same.rs);
          lethal.set(g, same.fatal);
          if (backMasks) backMasks.set(g, same.bms);
          natureOutcomesDecoded += same.decoded;
          if (hit.natureUnion) natureHpEntries += same.pairs.length;
          count('damage tables shared across max HP');
          continue;
        }
        const srcD = translationsByD?.get(d);
        let translatedD = null;
        let translatedDSupport = null;
        if (srcD && h > srcD.max && (!support || (srcD.support && h > srcD.supportMax))) {
          const delta = h - srcD.h;
          if (!delta) translatedD = srcD.entry;
          else {
            const { pairs: from, rs, fatal, bms } = srcD.entry;
            const shifted = new Int32Array(from.length);
            for (let j = 0; j < from.length; j++) shifted[j] = from[j] + delta;
            translatedD = { pairs: shifted, rs, fatal, bms };
          }
          if (support) translatedDSupport = delta ? srcD.support.map(([left, stats, amount]) => [left + delta, stats, amount]) : srcD.support;
          count('damage tables shifted within a defence');
          if (!VERIFY_ROWS) {
            if (support) support.set(g, translatedDSupport);
            table.set(g, translatedD.pairs);
            rolls.set(g, translatedD.rs);
            lethal.set(g, translatedD.fatal);
            if (backMasks) backMasks.set(g, translatedD.bms);
            natureOutcomesDecoded += srcD.decoded;
            if (hit.natureUnion) natureHpEntries += translatedD.pairs.length;
            continue;
          }
        }
        const decodedBefore = natureOutcomesDecoded;
        let ranEvent = false;
        let maxD = -1;
        let supportMaxD = -1;
        const M = maxHp(T, hp);
        const rows = rowsOf(d, hp, h);
        let outcomes = null;
        // A hit read under hidden items and abilities runs its Damage event
        // under each of them too, and keeps every outcome one of them allows.
        const evsOf = (x, granted) => {
          ranEvent = true;
          if (ctx.preparedEvent) return ctx.preparedEvent(M, h, x, granted);
          if (!hit.alts) return [damageEvent(hit, ctx, T, M, h, x, granted)];
          const key = eventRows && Number.isInteger(x) && x >= 0 && x < 2 ** 20
            ? (M * HP_BITS + h) * 2 ** 21 + x * 2 + Number(granted) : null;
          const cached = key === null ? null : eventRows.get(key);
          if (cached && !VERIFY_ROWS) return cached;
          hiddenSafe++;
          try {
            const result = hit.alts.map((_, ai) => damageEventShared(hit, ctx, T, M, h, x, granted, ai));
            if (cached && VERIFY_ROWS && result.some((ev, i) => ev !== cached[i])) {
              throw new Error('VERIFY_ROWS: different equipment outcomes for the same Damage event');
            }
            if (!cached && key !== null && !hiddenTaint && answers < 131072) {
              eventRows.set(key, result);
              answers += result.length;
            }
            return result;
          } finally {
            hiddenSafe--;
          }
        };
        const outcome = (value) => {
          if (!outcomes) outcomes = new Map();
          let os = outcomes.get(value);
          if (os) return os;
          const raw = clamp(value);
          const isFatal = typeof raw === 'number' && raw >= h
            && evsOf(raw, true).some(ev => h - Math.trunc(clamp(ev.value)) >= 1) ? 1 : 0;
          const lefts = new Set();
          if (typeof raw === 'number' && raw > 0 && (ctx.preparedEvent || modified || raw >= h)) {
            for (const ev of evsOf(raw, false)) {
              if (shown && !sameLines(ev.lines, shown)) continue;
              const x = clamp(ev.value);
              lefts.add(typeof x === 'number' && x > 0 ? Math.max(0, h - Math.trunc(x)) : h);
            }
          } else {
            lefts.add(typeof raw === 'number' && raw > 0 ? Math.max(0, h - Math.trunc(raw)) : h);
          }
          os = [...lefts].map(left => ({ left, fatal: isFatal }));
          outcomes.set(value, os);
          return os;
        };
        if (support) {
          for (const [amount, stats] of axis.byAmount[hit.classInfo.dIdxOf[d]]) {
            if (simpleDamage && typeof amount === 'number' && amount >= 0 && amount < h && (amount | 0) === amount) {
              if (amount > supportMaxD) supportMaxD = amount;
              recordLeft(g, h - amount, stats, amount);
            } else {
              supportMaxD = Infinity;
              for (const o of outcome(amount)) recordLeft(g, o.left, stats, amount);
            }
          }
        }
        let n = 0;
        let anyFatal = false;
        for (let ai = 0; ai < hit.aVals.length; ai++) {
          const a = hit.aVals[ai];
          for (let si = 0; si < nS; si++) {
            const row = rows[ai * nS + si];
            if (!row) continue;
            if (hit.natureUnion) natureOutcomesDecoded += row.length;
            const v = (a + SPAN * si) * HP_BITS;
            const plain = simpleDamage ? plainOf(row) : null;
            if (plain && plain.max < h) {
              if (plain.max > maxD) maxD = plain.max;
              const { vals, firsts, masks } = plain;
              const len = vals.length;
              while (n + len > cap) {
                cap *= 2;
                const grow = (arr, Type) => { const out = new Type(cap); out.set(arr); return out; };
                pairs = grow(pairs, Int32Array);
                rs = grow(rs, Uint8Array);
                fatal = grow(fatal, Uint8Array);
                if (bms) bms = grow(bms, Int32Array);
              }
              for (let u = 0; u < len; u++) {
                pairs[n] = v + h - vals[u];
                rs[n] = firsts[u];
                if (anyFatal) fatal[n] = 0;
                if (bms) bms[n] = masks[u];
                n++;
              }
              continue;
            }
            if (++mStamp >= 0xffffffff) { mcStamp.fill(0); mStamp = 1; }
            for (let r = 0; r < row.length; r++) {
              const val = row[r];
              const rr = r + rOff;
              if (simpleDamage && typeof val === 'number' && val >= 0 && val < h && (val | 0) === val) {
                if (val > maxD) maxD = val;
                const oLeft = h - val;
                const key = oLeft << 1;
                const bMask = bms ? backGroupMasks[r >>> 4] : 0;
                if (mcStamp[key] === mStamp) {
                  const slot = mcSlot[key];
                  if (bms) bms[slot] |= bMask;
                  if (rr === realRoll) rs[slot] = rr;
                  continue;
                }
                if (n === cap) {
                  cap *= 2;
                  const grow = (arr, Type) => { const out = new Type(cap); out.set(arr); return out; };
                  pairs = grow(pairs, Int32Array);
                  rs = grow(rs, Uint8Array);
                  fatal = grow(fatal, Uint8Array);
                  if (bms) bms = grow(bms, Int32Array);
                }
                mcStamp[key] = mStamp;
                mcSlot[key] = n;
                pairs[n] = v + oLeft;
                rs[n] = rr < 255 ? rr : 255;
                if (anyFatal) fatal[n] = 0;
                if (bms) bms[n] = bMask;
                n++;
              } else {
                maxD = Infinity;
                const os = outcome(val);
                const bMask = bms ? backGroupMasks[r >>> 4] : 0;
                for (let oi = 0; oi < os.length; oi++) {
                  const o = os[oi];
                  const key = (o.left << 1) | o.fatal;
                  if (mcStamp[key] === mStamp) {
                    const slot = mcSlot[key];
                    if (bms) bms[slot] |= bMask;
                    if (rr === realRoll) rs[slot] = rr;
                    continue;
                  }
                  if (n === cap) {
                    cap *= 2;
                    const grow = (arr, Type) => { const out = new Type(cap); out.set(arr); return out; };
                    pairs = grow(pairs, Int32Array);
                    rs = grow(rs, Uint8Array);
                    fatal = grow(fatal, Uint8Array);
                    if (bms) bms = grow(bms, Int32Array);
                  }
                  if (o.fatal && !anyFatal) {
                    fatal.fill(0, 0, n);
                    anyFatal = true;
                  }
                  mcStamp[key] = mStamp;
                  mcSlot[key] = n;
                  pairs[n] = v + o.left;
                  rs[n] = rr < 255 ? rr : 255;
                  if (anyFatal) fatal[n] = o.fatal;
                  if (bms) bms[n] = bMask;
                  n++;
                }
              }
            }
          }
        }
        const entryD = {
          pairs: pairs.slice(0, n),
          rs: rs.slice(0, n),
          fatal: anyFatal ? fatal.slice(0, n) : zeroBytes(n),
          bms: backMasks ? bms.slice(0, n) : null,
        };
        if (translatedD && (!sameRow(entryD.pairs, translatedD.pairs) || !sameRow(entryD.rs, translatedD.rs) || !sameRow(entryD.fatal, translatedD.fatal)
          || (backMasks && !sameRow(entryD.bms, translatedD.bms))
          || (translatedDSupport && (translatedDSupport.length !== support?.get(g)?.length
            || translatedDSupport.some(([left, stats], idx) => left !== support.get(g)[idx][0] || stats !== support.get(g)[idx][1]))))) {
          throw new Error(`a shifted defence damage table differs from the original on hit ${hit.ord}`);
        }
        table.set(g, entryD.pairs);
        rolls.set(g, entryD.rs);
        lethal.set(g, entryD.fatal);
        if (backMasks) backMasks.set(g, entryD.bms);
        if (hit.natureUnion) natureHpEntries += n;
        if (translationsByD && !srcD && !ranEvent && n && Number.isFinite(maxD) && (!support || Number.isFinite(supportMaxD))) {
          translationsByD.set(d, {
            h, max: maxD, entry: entryD, decoded: natureOutcomesDecoded - decodedBefore,
            supportMax: supportMaxD, support: support?.get(g) || null,
          });
        }
        if (byDefenceAndHp && !ranEvent) {
          byDefenceAndHp.set(d * HP_BITS + h, {
            pairs: entryD.pairs, rs: entryD.rs, fatal: entryD.fatal, bms: entryD.bms, decoded: natureOutcomesDecoded - decodedBefore,
            support: support?.get(g),
          });
        }
      }
      count('nature damage outcomes decoded', natureOutcomesDecoded);
      count('nature damage HP table entries', natureHpEntries);
    }
    } finally {
      rowRun = prevRowRun;
      for (const undo of stop) undo();
    }
    const via = !hit.off || hit.A.kn.known ? null
      : hit.offDim ? { rec: hit.A, dim: hit.off } : { rec: hit.A, stat: hit.off };
    const S = hit.S;
    return {
      dim: hit.def,
      natureAxis: support && { dep: axis.dep, attack: axis.attack, support,
        equipment: axis.equipment && !natureHits.covered?.has(ctx.startAt) && axis.equipment },
      table,
      rolls,
      lethal,
      backMasks,
      backSlot: hit.backSlot || null,
      rollAt: hit.natureUnion ? null : hit.rollAt,
      realRoll: hit.natureUnion ? null : (hit.realRoll ?? null),
      unpinned: !!hit.natureUnion,
      via,
      dealtBy: S,
      sourceStates: (hit.sourceHp || hit.extras?.length) && sourceStates[0] !== null ? sourceStates : null,
      sourceMembers: sourceMembers || null,
      extras: hit.extras || [],
      uncertain: !!hit.backUncertain,
      backUncertain: !!hit.backUncertain,
      move: ctx.effect,
      // Recoil and drain read the user's own attacking stat off the same hit;
      // one that belongs to the target or to a key dimension says nothing there.
      off: hit.A === S && !hit.offDim ? hit.off : null,
      what: hit.what || `${named(hit.S)}'s ${hit.clone.name} hit ${named(T)}`,
    };
  }

  /**
   * The HP `run` leaves one candidate on, with the battle handed back
   * untouched - the Pokemon too when it is off the field, as one a revive
   * brings back is.
   */
  function dryHp(T, M, h, run, read = (_out, hp) => hp) {
    return guarded(() => {
      const undo = patchAll([{ pokemon: T.pokemon, maxhp: M, hp: h }]);
      const queued = T.pokemon.faintQueued;
      // A candidate on `h` HP is standing, whatever the real Pokemon did: one
      // already queued to faint would skip `faint()`, which is what sets HP to 0.
      T.pokemon.faintQueued = false;
      try {
        const out = run();
        return read(out, T.pokemon.hp);
      } finally {
        T.pokemon.faintQueued = queued;
        undo();
      }
    }, [T.pokemon]);
  }

  // An effect may have called Pokemon.heal directly. Passing the dry
  // amount through Battle.heal in that case adds an event the original
  // call never went through. It can refuse even the witnessed heal.
  function replayHeal(T, amount, ctx) {
    if (ctx.direct) T.pokemon.heal(amount, ctx.source, ctx.effect);
    else battle.heal(amount, T.pokemon, ctx.source, ctx.effect);
  }

  function amountChange(T, kind, amounts, ctx, what) {
    const ord = changeOrdinal;
    const table = new Map();
    for (const [g, [hp, , h]] of groupsOf(T, null)) {
      const M = maxHp(T, hp);
      const out = new Set();
      for (const amount of amounts(M)) {
        out.add(memo(`amt|${ord}|${M}|${h}|${amount}`, () => dryHp(T, M, h, () => {
          if (ctx.items) restoreItems(ctx.items);
          withRoll(0, () => {
            if (kind === 'heal') replayHeal(T, amount, ctx);
            else if (ctx.direct) battle.directDamage(amount, T.pokemon, ctx.source, ctx.effect);
            else battle.spreadDamage([amount], [T.pokemon], ctx.source, ctx.effect);
          }, ctx.dice);
        })));
      }
      table.set(g, Int32Array.from(out));
    }
    return { dim: null, table, via: null, what };
  }

  /** An HP change the simulator computes from the Pokemon's own max HP: `run` once per candidate. */
  function runChange(T, tag, run, what) {
    const ord = changeOrdinal;
    const table = new Map();
    for (const [g, [hp, , h]] of groupsOf(T, null)) {
      const M = maxHp(T, hp);
      table.set(g, Int32Array.of(memo(`${tag}|${ord}|${M}|${h}`, () => dryHp(T, M, h, run))));
    }
    return { dim: null, table, via: null, what };
  }

  /**
   * One dry run of `run` with the Pokemon on max HP `M` and HP `h`, and
   * `patch` on another Pokemon: the HP it leaves the Pokemon on, what the code
   * handed the Pokemon's own `damage`, `heal` and `sethp`, and every stat read
   * before the last of those - a stat read after it cannot have moved it.
   */
  function traced(T, M, h, run, patch = null) {
    return dryHp(T, M, h, () => {
      const back = patch ? patchAll([patch]) : null;
      try { return traceHp(T, run); } finally { back?.(); }
    }, out => out);
  }

  function traceHp(T, run) {
    const p = T.pokemon;
    const handed = [];
    const reads = [];
    let upTo = 0;
    const undo = [];
    const watched = new Set([p]);
    for (const side of battle.sides) for (const q of side.active) if (q) watched.add(q);
    for (const q of watched) {
      const calc = q.calculateStat;
      const get = q.getStat;
      undo.push(override(q, 'calculateStat', function (stat, ...rest) { reads.push([q, toID(stat)]); return calc.call(this, stat, ...rest); }));
      undo.push(override(q, 'getStat', function (stat, ...rest) { reads.push([q, toID(stat)]); return get.call(this, stat, ...rest); }));
    }
    for (const name of ['damage', 'heal', 'sethp']) {
      const own = p[name];
      undo.push(override(p, name, function (d, ...rest) {
        handed.push(`${name}:${d}`);
        try { return own.call(this, d, ...rest); } finally { upTo = reads.length; }
      }));
    }
    try {
      run();
      return { hp: p.hp, handed: handed.join(' '), reads: reads.slice(0, upTo) };
    } finally {
      for (const u of undo.reverse()) u();
    }
  }

  // A move's effects run again on this Pokemon alone when it is one of
  // their targets, and not at all when it is neither a target nor the user.
  function frameRun(p, frame) {
    if (frame.kind !== 'effects') return () => frame.rerun();
    const [, targets, source] = frame.args;
    if (targets.includes(p)) return () => frame.rerun({ only: p });
    return source === p ? () => frame.rerun() : null;
  }

  /**
   * Whether the code that made the HP change being read hands the Pokemon the
   * fraction `k` of its max HP as it is. An amount that comes out whole at the
   * scaffold's own max HP does not say, so the code is run again one HP higher.
   * That asks how the code rounds and nothing about what is hidden: a change
   * that was a fraction at once is read without asking either.
   */
  function handsFraction(T, before, k) {
    const p = T.pokemon;
    if (typeof before !== 'number') return false;
    const stack = frames.slice();
    const M = p.maxhp;
    const after = p.hp;
    return natureMemo(`fra|${changeOrdinal}${passKey}`, () => {
      // What the code hands the battle, before the battle rounds it.
      let amounts;
      const undo = [];
      const watch = (name, of) => {
        const own = battle[name];
        undo.push(override(battle, name, function (...args) {
          const amount = of(...args);
          if (amount !== undefined) amounts.push(amount);
          return own.apply(this, args);
        }));
      };
      watch('heal', (d, target) => ((target || battle.event?.target) === p ? d : undefined));
      watch('directDamage', (d, target) => ((target || battle.event?.target) === p ? d : undefined));
      watch('spreadDamage', (ds, targets) => (targets?.includes(p) ? ds[targets.indexOf(p)] : undefined));
      hiddenSafe++;
      try {
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].kind === 'action' && i < stack.length - 1) break;
          const run = frameRun(p, stack[i]);
          amounts = [];
          if (!run || traced(T, M, before, run).hp !== after || amounts.length !== 1) continue;
          amounts = [];
          traced(T, M + 1, before, run);
          return amounts.length === 1 && !Number.isInteger(amounts[0]) && Math.abs(amounts[0] - (M + 1) * k) < 1e-9;
        }
      } catch (error) {
        if (error === UNRESOLVED_DRY) throw error;
      } finally {
        hiddenSafe--;
        for (const u of undo.reverse()) u();
      }
      return false;
    });
  }

  /**
   * An HP change some code of the simulator's made - a handler an event
   * applied, an effect's own handler, a move's effects, a queued action - run
   * again for every max HP and HP the Pokemon could be on, so the amount the
   * code works out and rounds is the simulator's whatever rounding it uses.
   * The code running when the change was made (`frames`) is tried innermost
   * first, and the first whose run, at the scaffold's own max HP and the HP
   * the Pokemon was on `before`, lands where the real change did is the one
   * asked; an action is asked only when nothing runs inside it. It is used
   * only where nothing else a spread decides moves it: no stat that stands on
   * a spread is read, and no other Pokemon whose HP is shown as a percentage
   * changes it when its HP does. Returns `{ change, moves }` - `moves` says
   * whether what the code handed the Pokemon moves with its own max HP or HP,
   * so that the code worked the amount out from them there and then rather
   * than carrying one worked out earlier - or `{ reason }` it was not used.
   */
  function framesChange(T, before, what) {
    const p = T.pokemon;
    if (typeof before !== 'number') return { reason: 'the HP it was on before is not known' };
    const stack = frames.slice();
    const runOf = frame => frameRun(p, frame);
    const ord = changeOrdinal;
    const asked = natureMemo(`frm|${ord}${passKey}`, () => {
      const M = p.maxhp;
      const after = p.hp;
      if (after === before) return { reason: 'it moved no HP' };
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].kind === 'action' && i < stack.length - 1) break;
        const run = runOf(stack[i]);
        if (!run) continue;
        let own;
        try {
          own = traced(T, M, before, run);
        } catch (error) {
          if (error === UNRESOLVED_DRY) throw error;
          continue;
        }
        if (own.hp !== after) continue;
        for (const [q, s] of own.reads) {
          const r = byPokemon.get(q);
          const dep = r && depOf(r, s);
          if (!dep || dep.owner || dep.deps) return { reason: 'the code that moved it read a stat that stands on a spread' };
        }
        for (const side of battle.sides) {
          for (const q of side.active) {
            const r = q && q !== p ? byPokemon.get(q) : null;
            if (!r || r.exact || !q.hp) continue;
            const probes = [...new Set([q.maxhp, q.maxhp - 1, Math.ceil(q.maxhp / 2), Math.floor(q.maxhp / 2), Math.floor(q.maxhp / 3), Math.floor(q.maxhp / 4), 1])]
              .filter(h => h >= 1).map(h => ({ pokemon: q, hp: h }));
            probes.push({ pokemon: q, maxhp: q.maxhp + 1 });
            for (const patch of probes) {
              if (traced(T, M, before, run, patch).hp !== after) return { reason: `${label(r)}'s HP moved what the code that moved it did` };
            }
          }
        }
        const others = [[M + 1, before], [2 * M, before]];
        if (before > 1) others.push([M, before - 1]);
        else if (before < M) others.push([M, before + 1]);
        const moves = others.some(([Mx, hx]) => traced(T, Mx, hx, run).handed !== own.handed);
        return { at: i, moves };
      }
      return { reason: 'no code running then landed where the real change did when it was run again' };
    });
    if (asked.reason) return asked;
    return { change: runChange(T, 'frm', runOf(stack[asked.at]), what), moves: asked.moves };
  }

  /** Whether every HP `a` leaves a candidate on is one `b` leaves it on too. */
  const within = (a, b) => [...a.table].every(([g, hs]) => {
    const others = b.table.get(g);
    return !!others && hs.every(h => others.includes(h));
  });

  /** Every HP either change leaves a candidate on. */
  const union = (a, b) => {
    const table = new Map();
    for (const [g, hs] of a.table) table.set(g, Int32Array.from(new Set([...hs, ...(b.table.get(g) || [])])));
    for (const [g, hs] of b.table) if (!table.has(g)) table.set(g, hs);
    return { dim: null, table, via: null, what: a.what };
  };

  /**
   * An HP change whose amount is another Pokemon's stat: `amounts` maps each
   * surviving value of that stat to the amount the simulator computed from it,
   * and the display keeps only the values that print what the log shows.
   */
  function statAmountChange(T, kind, amounts, via, ctx, what) {
    if (via?.rec) lendHp(T, via.rec);
    const ord = changeOrdinal;
    const table = new Map();
    for (const [g, [hp, , h]] of groupsOf(T, null)) {
      const M = maxHp(T, hp);
      const pairs = [];
      for (const [a, amount] of amounts) {
        const h2 = memo(`stat|${ord}|${M}|${h}|${amount}`, () => dryHp(T, M, h, () => {
          if (kind === 'heal') replayHeal(T, amount, ctx);
          else battle.spreadDamage([amount], [T.pokemon], ctx.source, ctx.effect);
        }));
        pairs.push(a * HP_BITS + h2);
      }
      table.set(g, Int32Array.from(pairs));
    }
    return { dim: null, table, via, what };
  }

  const lendVictim = (S, V) => {
    lendHp(S, V);
    if (!V.pokemon.hp) {
      for (const id of V.damagedBy) {
        if (id !== S.id) S.hpLent.add(id);
        if (id !== V.id) V.hpLent.add(id);
      }
    }
  };

  /**
   * Recoil or drain after a hit on a Pokemon shown only as a percentage. The
   * damage dealt is hidden, but every candidate attacking stat left a set of
   * amounts it could have dealt, and the simulator turns each into the HP the
   * attacker's own line has to show. `run(d)` is that simulator call.
   */
  function dealtChange(S, last, what, tag, run) {
    last.change.feedsDealt = true;
    const A = last.change.dealtBy || S;
    lendVictim(S, last.victim);
    if (A !== S) lendHp(S, A);
    const ord = changeOrdinal;
    const known = A.kn.known || !last.off;
    const table = new Map();
    const dealtOf = new Map();
    for (const [g, [hp, , h]] of groupsOf(S, null)) {
      const M = maxHp(S, hp);
      const pairs = [];
      const amounts = [];
      for (const [a, dealt] of last.byA) {
        if (!known && !A.flat[last.off][a]) continue;
        for (const d of dealt) {
          if (last.change.dealtOk && !last.change.dealtOk.has(a * HP_BITS + d)) continue;
          const h2 = memo(`${tag}|${ord}|${M}|${h}|${d}`, () => dryHp(S, M, h, () => run(d)));
          pairs.push(a * HP_BITS + h2);
          amounts.push(d);
        }
      }
      table.set(g, Int32Array.from(pairs));
      dealtOf.set(g, Int32Array.from(amounts));
    }
    if (tag === 'relay') noTrace('relayed amount');
    return { dim: null, table, dealtOf, victim: last.change, hurt: last.victim, via: known ? null : { rec: A, stat: last.off }, fallbackBand: tag === 'drn' || tag === 'lsd' ? 'up' : 'down', what };
  }

  /**
   * An amount the simulator works out from everything one use of a move
   * dealt, over every hit and every target - recoil from the total, Shell
   * Bell's eighth of it - read off the line of the Pokemon it lands on, its
   * user. `run(t)` is the simulator handing the user that amount for a total
   * of `t`, asked for every HP the user could be on, and its line keeps the
   * totals that print it.
   *
   * A hit on a Pokemon shown exactly dealt what the log says. What the hits on
   * Pokemon shown as a percentage dealt comes one of two ways. When one such
   * Pokemon took them all and nothing else moved its HP from the first of them
   * on, they dealt the HP it was on before the first less the HP it is on now,
   * key by key: the totals go per value of its HP Stat Points, the user's line
   * narrows them, and of the HP it is on now it keeps only what some HP it was
   * on before completes to a total the line allows. Otherwise each hit dealt
   * one of the amounts its own display allowed, and those add up; where every
   * hit read the user's own hidden attacking stat, the totals go per value of
   * that stat, and the line narrows it. Either way each hit then keeps the
   * amounts some amounts of the others complete to a total the line allows
   * (`after`).
   *
   * Null where a hit was not read, or where the hits the scaffold landed do
   * not add up to `total`, the amount the simulator really used: then a hit
   * is missing, and the line says nothing usable.
   */
  function totalChange(S, total, what, tag, run) {
    const log = S.moveHits;
    if (!log || log.move !== battle.activeMove || !log.all.length) return null;
    if (log.all.reduce((t, x) => t + (x.dealt || 0), 0) !== total) {
      note(what, 'the hits read do not add up to what the move dealt, so it was not used');
      return null;
    }
    let rest = 0;
    const lasts = [];
    for (const x of log.all) {
      lendVictim(S, x.victim);
      if (x.victim.exact) { rest += x.dealt || 0; continue; }
      const l = (S.dealtHits || []).find(d => d.change === x.change);
      if (!l?.byA.size) return null;
      lasts.push(l);
    }
    for (const l of lasts) l.change.feedsDealt = true;
    const off = lasts[0]?.off;
    const perA = !S.kn.known && !!off && lasts.every(l => l.off === off);
    const sameVictim = lasts.length && lasts.every(l => l.victim === lasts[0].victim) ? lasts[0].victim : null;
    const V = !perA ? sameVictim : null;
    const span = V ? lostSince(V, lasts.map(l => l.change)) : null;
    const perASpan = perA && sameVictim && lasts.length > 1 ? lostSince(sameVictim, lasts.map(l => l.change)) : null;
    if (perASpan) noTrace('observed total');
    const tooMany = () => {
      note(what, 'its hits could add up to too many totals, so it was not used');
      return null;
    };
    const support = damageTotals(S, lasts, {
      rest, perA, off, V: sameVictim, before: span || perASpan,
      narrowDealt: (victim, change, ok) => narrowDealt(victim, change, ok, { what, turn: battle.turn }),
    });
    if (!support) return tooMany();
    const { byA, allowedTags, narrowPassed, index, totals } = support;
    if (!byA.size) return null;
    const ord = changeOrdinal;
    const table = new Map();
    for (const [g, [hp, , h]] of groupsOf(S, null)) {
      const M = maxHp(S, hp);
      const pairs = [];
      for (const [a, sums] of byA) {
        for (const t of sums) {
          const h2 = memo(`${tag}|${ord}|${M}|${h}|${t}`, () => dryHp(S, M, h, () => run(t)));
          pairs.push((a + SPAN * index.get(t)) * HP_BITS + h2);
        }
      }
      table.set(g, Int32Array.from(pairs));
    }
    const after = (passed) => { narrowPassed(passed, true); };
    const narrowFromPassed = passed => narrowPassed(passed, false);
    const via = span ? { rec: V, dim: 'hp' } : perA ? { rec: S, stat: off } : null;
    // For an exact path: the total each entry stands for, and the hits that
    // add up to it besides `rest`, so the recoil the path takes is the one
    // the amounts its own hits dealt give.
    return {
      dim: null, table, via, after, narrowFromPassed, allowedTags, spanVictim: span ? V : null, what, totals, hits: lasts.map(l => l.change), rest, perA,
      _traceTotal: {
        hits: lasts.map(l => l.change),
        hurtRecs: lasts.map(l => l.victim),
        spanVictim: span ? V : null,
        spanFirstChange: span ? lasts[0].change : null,
        rest,
        perA,
        totals,
        index,
        off,
        fallbackBand: tag === 'bell' ? 'up' : 'down',
      },
    };
  }

  /**
   * Drain: the simulator heals the attacker inside `spreadDamage`, from the
   * damage the victim really took. So the victim is handed exactly `d` - HP one
   * above it, max HP above that so no Focus Sash can fire - and the attacker's
   * HP is read afterwards.
   */
  const feedDrain = (user, V, move, d) => {
    const undo = patchAll([{ pokemon: V, maxhp: Math.max(V.maxhp, d + 2), hp: d + 1 }]);
    try {
      return battle.spreadDamage([d], [V], user, move)[0];
    } finally {
      undo();
    }
  };
  const drainChange = (S, last, what) => dealtChange(S, last, what, 'drn',
    d => feedDrain(S.pokemon, last.victim.pokemon, last.move, d));

  /**
   * What a Substitute a hit broke took: all it had left. Fresh, that is what
   * it was made with (`sub[STORED].hp`): a fixed amount, or one per HP Stat
   * Point of its maker. After earlier hits it held, one of the remainders
   * they left it at each of its holder's keys (`remByKey`), read per HP Stat
   * Point of the holder. `via` is null for a fixed amount, `byHp` then
   * keyed 0. Only use this as evidence when the battle's own amount
   * matched at its own Stat Points.
   */
  function subTaken(call) {
    const { hold, target, rems } = call.sub;
    const byHp = new Map();
    const add = (v, d) => {
      let set = byHp.get(v);
      if (!set) byHp.set(v, set = new Set());
      set.add(d);
    };
    let via = null;
    let own = 0;
    if (rems) {
      const V = byPokemon.get(target);
      if (!V) return null;
      for (const k of (V.chain ? V.chain.keys() : V.knKeys)) for (const r of rems.get(k) || []) add(KEY_HP[k], r);
      via = { rec: V, dim: 'hp' };
      own = investments(V.pokemon.set).hp;
    } else if (!hold.owner) {
      add(0, hold.start);
    } else {
      const O = hold.owner;
      for (const v of new Set([...(O.chain ? O.chain.keys() : O.knKeys)].map(k => KEY_HP[k]))) add(v, hold.at(v));
      via = { rec: O, dim: 'hp' };
      own = investments(O.pokemon.set).hp;
    }
    return { via, byHp, matched: !!byHp.get(own)?.has(call.total) };
  }

  // The condition's TryPrimaryHit and an ordinary hit can ask for
  // different heals from the very same amount of damage. Replay the
  // condition up to its call to heal, feeding it the amount already
  // established by the hit rows. Recoil has already happened.
  function subDrainAmount(call, taken) {
    const { target, source, effect, sub, broke } = call.sub;
    if (typeof effect?.onTryPrimaryHit !== 'function') return null;
    return guarded(() => {
      const stop = {};
      let amount = null;
      const undo = [
        override(actions, 'getDamage', () => taken),
        override(actions, 'applyRecoilDamage', () => {}),
        override(battle, 'heal', (value, to, from, cause) => {
          if (to === source && from === target && cause === 'drain') amount = value;
          throw stop;
        }),
      ];
      try {
        target.volatiles.substitute = { ...sub, hp: broke ? taken : taken + 1 };
        effect.onTryPrimaryHit.call(battle, target, source, cloneMove(call.move));
      } catch (error) {
        if (error !== stop) throw error;
      } finally {
        for (const restore of undo) restore();
      }
      return amount;
    });
  }

  function subDrainChange(T, call, raw, before, what, dir) {
    const amounts = new Map();
    const unread = {};
    const share = (d) => {
      if (!amounts.has(d)) amounts.set(d, subDrainAmount(call, d));
      const amount = amounts.get(d);
      if (!Number.isFinite(amount)) throw unread;
      battle.heal(amount, T.pokemon, call.sub.target, 'drain');
    };
    try {
      const was = typeof before === 'number' ? before : T.pokemon.hp - raw;
      if (dryHp(T, T.pokemon.maxhp, was, () => share(call.total)) !== T.pokemon.hp
          || amounts.get(call.total) !== raw) throw unread;
      return subShareChange(T, call, what, dir, { tag: 'subdrn', share });
    } catch (error) {
      if (error !== unread) throw error;
      note(what, 'the heal worked out from what the Substitute took did not match the one the battle gave, so it was not used');
      return null;
    }
  }

  /**
   * Recoil after hitting a fresh Substitute (`call.sub`). When the Substitute
   * broke, it took `hold` (`sub[STORED].hp`), whatever the hit's stats or roll:
   * a fixed amount when its maker's max HP is, the user's own when the user
   * made it, and otherwise one amount per HP Stat Point of its maker. When it
   * held, it took the hit's own unclamped damage below `hold`.
   */
  function subRecoilChange(T, call, what, dir) {
    return subShareChange(T, call, what, dir, { tag: 'subrcl', share: d => actions.applyRecoilDamage(d, call.move, T.pokemon) });
  }

  /**
   * A share of what a Substitute took coming back to the attacker - recoil,
   * drain - run by `share(d)` for each amount `d` it could have taken.
   */
  function subShareChange(T, call, what, dir, { tag, share }) {
    noTrace('shared substitute');
    const { hold, hit, broke, target } = call.sub;
    const V = byPokemon.get(target);
    if (V) lendVictim(T, V);
    if (hold.owner && hold.owner !== T) lendHp(T, hold.owner);
    const ord = changeOrdinal;
    const recoilHp = (M, h, d) => memo(`${tag}|${ord}|${M}|${h}|${d}`, () => dryHp(T, M, h, () => share(d)));
    if (broke && call.sub.rems) {
      // A Substitute that held earlier hits took what they left it.
      const taken = subTaken(call);
      if (!taken?.matched) {
        note(what, 'what the Substitute had left at its own Stat Points did not match what it took, so it was not used');
        if (!exact || hiddenSlots.length || hit?.rollAt == null || !taken?.byHp.size) return null;
        // A newly pinned spread can leave a different remainder from
        // the one in the scaffold. Keep the whole HP band for evidence.
        // Only the dice picker asks what each remainder would print.
        const amounts = new Set([...taken.byHp.values()].flatMap(ds => [...ds]));
        const rows = new Map();
        for (const [g, [hp, , h]] of groupsOf(T, null)) {
          const M = maxHp(T, hp);
          const row = new Map();
          for (const d of amounts) row.set(d, recoilHp(M, h, d));
          rows.set(g, row);
        }
        return { ...band(dir, what), shareOf: { rollAt: hit.rollAt, allows: (g, x, d) => rows.get(g)?.get(d) === x } };
      }
      const table = new Map();
      // Several remainders can print the same heal. The ordinary pass
      // needs only their union. The path that suggests dice must keep
      // the amount the earlier hits actually left for this one to take.
      const amounts = exact && hit?.rollAt != null ? new Map() : null;
      for (const [g, [hp, , h]] of groupsOf(T, null)) {
        const M = maxHp(T, hp);
        const pairs = new Set();
        const byAmount = amounts && new Map();
        for (const [v, ds] of taken.byHp) for (const d of ds) {
          const pair = v * HP_BITS + recoilHp(M, h, d);
          pairs.add(pair);
          if (byAmount) {
            if (!byAmount.has(d)) byAmount.set(d, new Set());
            byAmount.get(d).add(pair);
          }
        }
        if (amounts) amounts.set(g, byAmount);
        table.set(g, Int32Array.from(pairs));
      }
      const shareOf = amounts && { rollAt: hit.rollAt, allows: (g, pair, d) => amounts.get(g)?.get(d)?.has(pair) };
      return { dim: null, table, via: taken.via, shareOf, unpinned: true, what: `${what} from what ${named(V)}'s Substitute had left` };
    }
    if (broke) {
      if (call.total !== hold.start) {
        note(what, 'what the Substitute took at its own Stat Points did not match what it held, so it was not used');
        return null;
      }
      const O = hold.owner;
      const unpinned = !hit;
      if (!O) return { ...runChange(T, tag, () => share(hold.start), what), unpinned };
      if (O === T) {
        const table = new Map();
        for (const [g, [hp, , h]] of groupsOf(T, null)) table.set(g, Int32Array.of(recoilHp(maxHp(T, hp), h, hold.at(hp))));
        return { dim: null, table, via: null, unpinned, what };
      }
      const hps = [...new Set([...(O.chain ? O.chain.keys() : O.knKeys)].map(k => KEY_HP[k]))];
      const table = new Map();
      for (const [g, [hp, , h]] of groupsOf(T, null)) {
        const M = maxHp(T, hp);
        const pairs = [];
        for (const v of hps) pairs.push(v * HP_BITS + recoilHp(M, h, hold.at(v)));
        table.set(g, Int32Array.from(pairs));
      }
      return { dim: null, table, via: { rec: O, dim: 'hp' }, unpinned, what: `${what} from ${named(O)}'s Substitute` };
    }
    if (!hit) {
      note(what, 'the hit the Substitute took was not read, so what came back off it was not used');
      return null;
    }
    if (!V || call.total !== Math.max(1, hit.real)) {
      if (V) note(what, 'the damage the Substitute took did not match what the hit rolled, so what came back off it was not used');
      return null;
    }
    const O = hold.owner && hold.owner !== V ? hold.owner : null;
    const oVals = O ? [...new Set([...(O.chain ? O.chain.keys() : O.knKeys)].map(k => KEY_HP[k]))] : null;
    if (O && !oVals.length) return { dim: null, table: new Map(), via: { rec: O, dim: 'hp' }, unpinned: true, what };
    const off = hit.A === T && !hit.offDim ? hit.off : null;
    const perA = !T.kn.known && !!off;
    const perD = !perA && !V.kn.known && !!hit.def;
    const via = perA ? { rec: T, stat: off } : perD ? { rec: V, dim: hit.def } : null;
    const bySi = Array.from({ length: hit.sStates.length }, () => new Map());
    const amounts = [];
    const index = new Map();
    for (const [, [hpV, dV, hV]] of groupsOf(V, hit.def)) {
      const maxHold = O ? Math.max(...oVals.map(v => hold.at(v))) : (hold.owner ? hold.at(hpV) : hold.start);
      for (const a of hit.aVals) {
        if (perA && !T.flat[off][a]) continue;
        const v = perA ? a : perD ? dV : 0;
        for (let si = 0; si < hit.sStates.length; si++) {
          const row = hit.rowAt(a, dV, hit.targetHp ? hpV : null, hit.targetHp ? hV : null, si);
          if (!row) continue;
          for (const value of row) {
            const x = typeof value === 'number' ? Math.max(1, value) : null;
            if (x === null || x <= 0 || x >= maxHold) continue;
            if (!index.has(x)) { index.set(x, amounts.length); amounts.push(x); }
            let set = bySi[si].get(v);
            if (!set) { set = new Set(); bySi[si].set(v, set); }
            set.add(x);
          }
        }
      }
    }
    const table = new Map();
    const matchSi = hit.sourceHp && hit.sStates[0]?.[0] !== null;
    for (const [g, [hp, , h]] of groupsOf(T, null)) {
      const M = maxHp(T, hp);
      const sis = [];
      for (let si = 0; si < hit.sStates.length; si++) {
        if (!matchSi || (hit.sStates[si][0] === M && hit.sStates[si][1] === h)) sis.push(si);
      }
      const pairs = [];
      const seen = new Set();
      for (const si of sis) {
        for (const [v, xs] of bySi[si]) {
          for (const x of xs) {
            const key = v * HP_BITS + index.get(x);
            if (seen.has(key)) continue;
            seen.add(key);
            pairs.push((v + SPAN * index.get(x)) * HP_BITS + recoilHp(M, h, x));
          }
        }
      }
      table.set(g, Int32Array.from(pairs));
    }
    const holder = hold.owner && hold.owner !== T ? hold.owner : null;
    const after = holder ? (passed) => {
      if (!passed.size) return;
      let minX = Infinity;
      for (const tag of passed) minX = Math.min(minX, amounts[Math.floor(tag / SPAN)]);
      const before = record && holder !== via?.rec ? measure(holder) : null;
      const ok = new Uint8Array(SPAN);
      for (let v = 0; v < SPAN; v++) if (hold.at(v) > minX) ok[v] = 1;
      narrowVia({ rec: holder, dim: 'hp' }, ok);
      const cut = before ? cutOf(holder, before) : null;
      if (cut) events.push({ turn: battle.turn, what, cuts: [cut] });
    } : undefined;
    const shareOf = exact && hit.rollAt != null
      ? { rollAt: hit.rollAt, allows: (g, pair, d) => amounts[Math.floor(pair / (SPAN * HP_BITS))] === d }
      : null;
    return { dim: null, table, via, after, shareOf, unpinned: true, what };
  }

  const band = (dir, what) => ({ band: dir, what });

  /** The HP amounts an effect's handlers write as plain numbers, read off their source. */
  const fixed = new Map();
  function fixedAmounts(effect) {
    if (!effect) return new Set();
    if (!fixed.has(effect)) {
      const out = new Set();
      for (const value of Object.values(effect)) {
        if (typeof value !== 'function') continue;
        for (const m of String(value).matchAll(/\b(?:heal|damage|directDamage)\((\d+)\)/g)) out.add(Number(m[1]));
      }
      fixed.set(effect, out);
    }
    return fixed.get(effect);
  }

  const foeAttacks = p => p.attackedBy.filter(a => a.thisTurn && typeof a.damageValue === 'number' && !p.isAlly(a.source));

  /**
   * A hit that hands back damage its user took: Counter and Mirror Coat twice
   * the last such hit, Metal Burst and Comeuppance half as much again. When the
   * user's HP is shown exactly, what it took is the replay's own, the same for
   * every spread. When it is shown as a percentage, the simulator says which
   * foe hit on it this turn its callback reads, and the target's line - exact
   * or a percentage - keeps the amounts that hit could have dealt (`asDealt`),
   * narrowing both Pokemon and the attacking stat behind the hit.
   */
  function carriedChange(T, hit, ctx) {
    const U = hit.S;
    const what = `${named(U)}'s ${hit.clone.name} hit ${named(T)}`;
    // What it dealt each candidate - all of the amount, or the HP it had
    // left - is kept, as a hit's is, for what reads it next: Innards Out.
    if (U.exact && typeof ctx.raw === 'number') {
      return Object.assign(amountChange(T, 'damage', () => [ctx.raw], ctx, what), { dealtBy: U, move: ctx.effect, off: null });
    }
    const attacks = foeAttacks(U.pokemon);
    const ord = changeOrdinal;
    const at = attacks.length ? memo(`ctrsrc|${ord}`, () => guarded(() => {
      const cb = () => hit.clone.damageCallback.call(battle, U.pokemon, T.pokemon);
      const real = cb();
      const moving = [];
      for (let i = 0; i < attacks.length; i++) {
        const d0 = attacks[i].damage;
        if (guarded(() => asDealt(U.pokemon, i, d0, cb)) !== real) return -1;
        if (guarded(() => asDealt(U.pokemon, i, d0 + 2, cb)) !== real) moving.push(i);
      }
      return moving.length === 1 ? moving[0] : -1;
    })) : -1;
    const sourceChange = at >= 0 ? attackOf.get(attacks[at]) : null;
    const last = sourceChange?.dealtEntry;
    if (last?.byA.size && last.victim === U && last.hitsOn === 1 && last.turn === battle.turn) {
      return Object.assign(dealtChange(T, last, what, 'ctr', d => asDealt(U.pokemon, at, d, () => {
        if (ctx.items) restoreItems(ctx.items);
        withRoll(0, () => {
          const amount = hit.clone.damageCallback.call(battle, U.pokemon, T.pokemon);
          battle.spreadDamage([amount], [T.pokemon], U.pokemon, ctx.effect);
        }, ctx.dice);
      })), { dealtBy: U, move: ctx.effect, off: null });
    }
    note(what, 'its damage was carried over from an earlier hit, so it was not used');
    return band('down', what);
  }

  /**
   * Run `run` as if the `at`th foe hit `p` took this turn had dealt `d`: the
   * simulator's record of it (`attackedBy`) is rewritten, and every volatile
   * that keeps its own record is replayed across the turn's foe hits through
   * its own `Start` and `DamagingHit` handlers - Counter's and Mirror Coat's.
   * Run inside a dry run, which hands all of it back.
   */
  function asDealt(p, at, d, run) {
    const attacks = foeAttacks(p);
    const entry = attacks[at];
    if (!entry) return run();
    entry.damage = d;
    for (const [id, st] of Object.entries(p.volatiles)) {
      const c = battle.dex.conditions.getByID(id);
      if (!c?.onDamagingHit) continue;
      if (c.onStart) battle.singleEvent('Start', c, st, p);
      for (const a of attacks) {
        battle.singleEvent('DamagingHit', c, st, p, a.source, battle.dex.moves.get(a.move), a.damage);
      }
    }
    return run();
  }

  /**
   * `oozed` is the heal a Liquid Ooze damage replaced: the same amount, read
   * the same way, through the simulator's own Liquid Ooze. `dice` are what the
   * real `Damage` event threw; `wisher` is the maker of the effect a heal
   * came from, `{ pokemon, stored }`, with the tag of the heal it stored;
   * `before` is the HP the Pokemon was on before the change.
   */
  function effectChange(T, kind, raw, effect, other, direct = false, oozed = null, dice = null, wisher = null, before = null) {
    const asEffect = x => (typeof x === 'string' ? battle.dex.conditions.getByID(x) : x);
    const shown = asEffect(effect);
    const e = oozed ? asEffect(oozed) : shown;
    const id = e?.id || '';
    const healed = kind === 'heal' || !!oozed;
    const ctx = { source: other || null, effect: shown, direct, dice };
    const what = `${shown?.name || id || kind} on ${named(T)}`;
    const dir = kind === 'heal' ? 'up' : 'down';
    if (typeof raw !== 'number' || !(raw > 0)) return band(dir, what);

    // A move's cost to its own user, rounded from the user's max HP - Struggle's
    // quarter, Mind Blown's, Chloroblast's and Steel Beam's half - is the
    // simulator's own `applyRecoilDamage`, run for each candidate.
    const active = battle.activeMove;
    if (kind === 'damage' && active && T.pokemon === battle.activePokemon
      && ((active.struggleRecoil && id === 'strugglerecoil') || (active.mindBlownRecoil && id === active.id)
        || (active.chloroblastRecoil && id === 'recoil'))) {
      return runChange(T, 'cost', () => actions.applyRecoilDamage(0, active, T.pokemon), `${active.name}'s cost to ${named(T)}`);
    }
    // Only the stored value probed per candidate links the maker's
    // maximum to this heal. An amount computed on receipt can coincide
    // with it on the replay witness even when the maker is irrelevant.
    const W = id === 'wish' && kind === 'heal' && wisher ? byPokemon.get(wisher.pokemon) : null;
    if (W && wisher.unresolved) return band(dir, what);
    const tag = W ? wisher.stored : null;
    if (tag && (!tag.owner || tag.owner === W)
      && (tag.owner ? tag.at(investments(W.pokemon.set).hp) : tag.start) === raw) {
      if (!tag.owner) return amountChange(T, kind, () => [tag.start], ctx, what);
      if (W === T) {
        const at = new Map();
        for (let v = 0; v < SPAN; v++) if (!at.has(maxHp(T, v))) at.set(maxHp(T, v), tag.at(v));
        return amountChange(T, kind, M => [at.get(M)], ctx, `Wish from ${named(T)} on itself`);
      }
      const hps = [...new Set([...(W.chain ? W.chain.keys() : W.knKeys)].map(k => KEY_HP[k]))];
      return statAmountChange(T, kind, new Map(hps.map(v => [v, tag.at(v)])), { rec: W, dim: 'hp' }, ctx, `Wish from ${named(W)} on ${named(T)}`);
    }
    // With no stored amount, the effect can calculate the heal on
    // receipt. Replay its callback only if changing the recipient's
    // HP changes what the callback hands the simulator.
    if (W && W !== T && !tag) {
      const read = framesChange(T, before, what);
      if (read.moves && read.change) return read.change;
    }
    if (W) note(what, 'the heal its maker stored was not asked per candidate, so it was not read off that');
    if (id === 'wish' && kind === 'heal' && wisher && W !== T) return band(dir, what);

    // Drain is a share of the damage one hit dealt: exact when the Pokemon
    // that took it directly is shown exactly, and otherwise one of the amounts
    // the hit could have dealt, which the line it prints says. Drain off a
    // Substitute is worked out from what the Substitute took, which no line shows.
    if (id === 'drain') {
      const hurt = byPokemon.get(other);
      if (hurt) lendVictim(T, hurt);
      const hit = T.moveHits?.move === battle.activeMove ? T.moveHits.all.at(-1) : null;
      if (!hit || hit.victim !== hurt || hit.drained) {
        // Drain off a Substitute the hit broke: a share of all it had left.
        const call = subCall?.pokemon === T.pokemon && subCall.move === battle.activeMove && subCall.sub?.target === other ? subCall : null;
        subCall = null;
        if (call) return subDrainChange(T, call, raw, before, what, dir) || band(dir, what);
        if (hurt) for (const id2 of hurt.hpLent) if (id2 !== T.id) T.hpLent.add(id2);
        note(what, 'it was worked out from what a Substitute took, which no line shows, so it was not used');
        return band(dir, what);
      }
      hit.drained = true;
      if (hurt?.exact) return amountChange(T, kind, () => [raw], ctx, what);
      const last = hit.change.dealtEntry;
      if (last?.byA.size) return drainChange(T, last, what);
      return band(dir, what);
    }
    // Recoil is a share of everything the move dealt, over every hit and every
    // target, worked out from the total the simulator handed
    // `applyRecoilDamage`. Recoil off a fresh Substitute is worked out from
    // `sub[STORED].hp` when it broke or the hit's unclamped damage when it
    // held; recoil off an already-damaged Substitute shows no number.
    if (id === 'recoil') {
      const call = recoilCall?.pokemon === T.pokemon ? recoilCall : null;
      if (!call) {
        note(what, 'it was worked out from what a Substitute took, which no line shows, so it was not used');
        return band(dir, what);
      }
      const change = call.sub
        ? subRecoilChange(T, call, what, dir)
        : totalChange(T, call.total, what, 'rcl', t => actions.applyRecoilDamage(t, call.move, T.pokemon));
      return change || band(dir, what);
    }
    // Leech Seed drains an eighth of the seeded Pokemon's HP, which scales like
    // any fraction below. What the seeder gets back is the amount it really
    // took: exact when the seeded Pokemon's HP is, and otherwise one of the
    // amounts its own line allowed - the seeder's line then says which.
    if (id === 'leechseed' && healed) {
      const seeded = byPokemon.get(other);
      if (seeded) lendVictim(T, seeded);
      if (seeded?.exact) return amountChange(T, kind, () => [raw], ctx, what);
      const last = T.lastDealt;
      if (last?.byA.size && last.victim === seeded && last.move === e && last.turn === battle.turn && stillSince(seeded, last.change)) {
        return dealtChange(T, last, what, 'lsd', d => battle.heal(d, T.pokemon, other, e));
      }
      return band(dir, what);
    }
    // Shell Bell gives back an eighth of everything the holder's move dealt,
    // read the way recoil is, from the move's own total.
    if (id === 'shellbell' && healed) {
      const move = battle.activeMove;
      const V = T.moveHits?.all[0]?.victim.pokemon;
      const change = move && V && totalChange(T, move.totalDamage, what, 'bell',
        t => battle.singleEvent('AfterMoveSecondarySelf', e, T.pokemon.itemState, T.pokemon, V, { ...move, totalDamage: t }));
      return change || band(dir, what);
    }
    // Strength Sap heals by the target's Attack: a known amount when that
    // Attack is known, and otherwise one amount per Attack still possible,
    // taken before the move lowered it (`sapFor`).
    if (id === 'strengthsap' && healed) {
      const sapped = byPokemon.get(other);
      if (sapped) lendHp(T, sapped);
      if (sapped?.kn.known) return amountChange(T, kind, () => [raw], ctx, what);
      const sap = sapFor.get(T.pokemon);
      sapFor.delete(T.pokemon);
      if (!sapped || sap?.rec !== sapped) return band(dir, what);
      return statAmountChange(T, kind, sap.amounts, { rec: sapped, stat: 'atk' }, ctx, `Strength Sap on ${named(sapped)}'s Attack`);
    }
    // A handler handed the damage a hit just dealt, which works out its amount
    // from it - Innards Out hands its holder's last HP back to the attacker.
    const relayed = relayChange(T, kind, raw, ctx, before, what);
    if (relayed) return relayed;
    // An amount the effect's own code writes as a number - Oran Berry's 10 HP -
    // is the same whatever the spread.
    if (Number.isInteger(raw) && fixedAmounts(e).has(raw)) return amountChange(T, kind, () => [raw], ctx, what);

    const M0 = T.pokemon.baseMaxhp;
    // Toxic's nth tick is n sixteenths of max HP with the sixteenth rounded
    // down first (`clampIntRange(baseMaxhp / 16, 1) * stage`), and the stage is
    // the same whatever the spread.
    if (id === 'tox' && kind === 'damage' && Number.isInteger(raw)) {
      const stage = raw / Math.max(1, Math.floor(M0 / 16));
      if (Number.isInteger(stage)) return amountChange(T, kind, M => [stage * Math.max(1, Math.floor(M / 16))], ctx, what);
    }

    // Everything else that scales is written as a fraction of max HP. A raw
    // amount that is not a whole number proves the fraction was passed
    // unrounded, and so does one that is no whole number at another max HP
    // (`handsFraction`). Any other was rounded, and the code that rounded it - a
    // hazard's, a Berry's, Recover's `heal`, Heal Pulse's ceiling, Moonlight's
    // `modify` - is run again for each candidate (`framesChange`). Where that
    // reads what the code handed the Pokemon as an amount carried from earlier
    // - Wish's - or leaves a candidate on an HP the fraction does not, the
    // change keeps every HP either reading allows. Where the code cannot be
    // run again, a whole amount that is a listed fraction keeps both
    // roundings. A set HP - a revive's half - is set through `sethp`, which
    // truncates.
    const way = kind === 'sethp' ? 'any' : dir;
    const said = kind === 'sethp' ? `HP set on ${named(T)}` : what;
    const k = FRACTIONS.find(f => Math.abs(raw - M0 * f) < 1e-9);
    const whole = Number.isInteger(raw) && !(k !== undefined && handsFraction(T, before, k));
    const amounts = M => (whole ? [...new Set([Math.floor(M * k), Math.ceil(M * k)])] : [M * k]);
    const scaled = () => (kind === 'sethp' ? setChange(T, amounts, said) : amountChange(T, kind, amounts, ctx, said));
    // What Leech Seed takes from a Pokemon shown as a percentage is what its
    // seeder gets back, so the amounts that fit this line are handed on.
    const seeder = id === 'leechseed' && kind === 'damage' && !T.exact ? byPokemon.get(other) : null;
    const handOn = change => (seeder ? Object.assign(change, { dealtBy: seeder, move: e, off: null }) : change);
    if (k === undefined || whole) {
      const read = framesChange(T, before, said);
      if (read.change && k === undefined) {
        if (read.moves) return handOn(read.change);
        note(said, 'what the code handed it did not move with its own max HP or HP, so it was not run again for each candidate');
        return band(way, said);
      }
      if (read.change) {
        const today = scaled();
        return handOn(read.moves && within(read.change, today) ? read.change : Object.assign(union(read.change, today), { uncertain: true }));
      }
      note(said, `${read.reason}, so it was not run again for each candidate`);
      if (k === undefined) return band(way, said);
    }
    const out = scaled();
    if (whole) out.uncertain = true;
    return handOn(out);
  }

  /**
   * An HP change the innermost handler made when the relay value it was
   * handed is the damage `T` just dealt that handler's holder with this use of
   * its move - Innards Out hands its holder's last HP, and what earlier hits of
   * a multi-hit use dealt, back to the attacker. The holder's line said what it
   * lost: exactly where its HP is shown exactly, so the amount is the same for
   * every spread; and otherwise as one of the amounts `T`'s hit could have
   * dealt it, each handed to the handler again in place of the real one, so
   * that `T`'s line keeps the amounts that print it and narrows the holder to
   * them, as with drain (`dealtChange`). Read only where this use hit the
   * holder once and any other hit of it whose damage the handler adds fell on a
   * Pokemon shown exactly, where what the handler hands `T` moves with what it
   * was handed, and where the handler run again with the real amount lands
   * where the real one did. Null otherwise, and the change is read as any other.
   */
  function relayChange(T, kind, raw, ctx, before, what) {
    const frame = frames.at(-1);
    if (kind === 'sethp' || !frame || typeof frame.relay !== 'number' || typeof before !== 'number') return null;
    const V = byPokemon.get(frame.holder);
    const move = battle.activeMove;
    const log = V && V !== T && move && T.moveHits?.move === move ? T.moveHits.all : null;
    const hit = log?.findLast(x => x.victim === V);
    const last = hit && T.dealtHitsMove === move ? T.dealtHits?.findLast(d => d.change === hit.change) : null;
    if (!last || last.turn !== battle.turn || hit.dealt !== frame.relay || (!V.exact && !last.byA.size)) return null;
    const ord = changeOrdinal;
    const shape = memo(`relay|${ord}`, () => {
      const M = T.pokemon.maxhp;
      const real = traced(T, M, before, () => frame.rerun({ relay: frame.relay }));
      if (real.hp !== T.pokemon.hp) return { reason: 'running its handler again did not land where the real one did' };
      if (traced(T, M, before, () => frame.rerun({ relay: frame.relay + 1 })).handed === real.handed) return null;
      const prior = (move.hit || 1) > 1 && traced(T, M, before, () => {
        const was = move.totalDamage;
        move.totalDamage = (Number(was) || 0) + 1;
        try { frame.rerun({ relay: frame.relay }); } finally { move.totalDamage = was; }
      }).handed !== real.handed;
      return { prior };
    });
    if (!shape) return null;
    const reason = shape.reason || ((last.hitsOn !== 1 || (shape.prior && log.some(x => x !== hit && !x.victim.exact)))
      ? 'it carries what more than one hit dealt, and not every one of them is shown exactly' : null);
    if (reason) {
      note(what, `${reason}, so the damage it was handed was not read`);
      return null;
    }
    lendVictim(T, V);
    if (V.exact) return amountChange(T, kind, () => [raw], ctx, what);
    return dealtChange(T, last, what, 'relay', d => frame.rerun({ relay: d }));
  }

  /** An HP set to each amount `amounts` gives a max HP, through the simulator's `sethp`. */
  function setChange(T, amounts, what) {
    const ord = changeOrdinal;
    const table = new Map();
    for (const [g, [hp, , h]] of groupsOf(T, null)) {
      const M = maxHp(T, hp);
      const out = new Set();
      for (const amount of amounts(M)) {
        out.add(memo(`set|${ord}|${M}|${h}|${amount}`, () => dryHp(T, M, h, () => {
          T.pokemon.hp ||= 1;
          T.pokemon.sethp(amount);
        })));
      }
      table.set(g, Int32Array.from(out));
    }
    return { dim: null, table, via: null, what };
  }

  function onChange(rec, kind, info) {
    sync();
    if (state.ended) return;
    if (activeFocus && !rec.kn.known && !activeFocus.has(rec.id)) {
      changeOrdinal++;
      if (kind === 'damage') {
        damageContext.delete(rec.pokemon);
        damageDice.delete(rec.pokemon);
        damageLines.delete(rec.pokemon);
        pendingHits.delete(rec.pokemon);
      } else if (kind === 'heal') {
        healContext.delete(rec.pokemon);
      }
      return;
    }
    rec.moved = (rec.moved || 0) + 1;
    if (!rec.chain) initChain(rec);
    for (const change of rec.pending.splice(0)) apply(rec, change, null);
    let change;
    if (kind === 'damage') {
      const ctx = {
        ...(damageContext.get(rec.pokemon) || { effect: info.effect, source: info.source, items: snapItems([rec.pokemon]) }),
        dice: damageDice.get(rec.pokemon) || null,
        lines: damageLines.get(rec.pokemon) || null,
        before: info.before,
      };
      damageContext.delete(rec.pokemon);
      damageDice.delete(rec.pokemon);
      damageLines.delete(rec.pokemon);
      const effect = typeof ctx.effect === 'string' ? battle.dex.conditions.getByID(ctx.effect) : ctx.effect;
      const hit = pendingHits.get(rec.pokemon);
      pendingHits.delete(rec.pokemon);
      if (effect?.effectType === 'Move' && !ctx.direct) {
        // Every hit this use of the move has landed, read or not, with what it
        // took off in the scaffold: a spread move hits each target once, a
        // multi-hit move or Parental Bond one target more than once.
        const src = ctx.source && ctx.source !== rec.pokemon ? byPokemon.get(ctx.source) : null;
        if (src && !src.kn.known) rec.damagedBy.add(src.id);
        if (src && src.moveHits?.move !== effect) src.moveHits = { move: effect, all: [] };
        const hitsOn = src ? src.moveHits.all.filter(x => x.victim === rec).length + 1 : 1;
        const unread = band('down', `${effect.name} hit ${named(rec)}`);
        change = independent(() => {
          if (hit?.preparation && !hit.cutoff) {
            const prepared = preparedMoveChange(rec, hit, { ...ctx, effect });
            if (prepared) return prepared;
            count('hits with unresolved alternate move preparation');
          }
          if (!hit?.supported && !hit?.carried) return unread;
          let hitCtx = { ...ctx, effect };
          let damage = info.d;
          if (hit.cutoff) {
            const dmg = cutoffDamageEvent(rec.pokemon, ctx.source, effect, Math.max(1, hit.real), ctx.items, info.before);
            if (dmg === null) return unread;
            hitCtx = { ...hitCtx, dice: [], lines: null, shown: hit.cutoff.survived ? null : [] };
            damage = dmg;
          }
          if (!hit.supported) return carriedChange(rec, hit, hitCtx);
          try {
            return moveChange(rec, hit, damage, hitCtx);
          } catch (error) {
            if (error !== UNRESOLVED_DRY || !hit.prepAt?.start || hit.cutoff) throw error;
            return preparedMoveChange(rec, { ...hit, preparation: hit.prepAt }, hitCtx);
          }
        }, null);
        if (hitKeys && change) change.hitReading = hitReading(hit);
        change ||= unread;
        change.hitsOn = hitsOn;
        if (src && !hit?.cutoff) src.moveHits.all.push({ victim: rec, dealt: info.dealt, change });
      } else {
        change = independent(() => effectChange(rec, 'damage', ctx.raw ?? info.d, effect, ctx.source, ctx.direct, ctx.oozed, ctx.dice, null, info.before),
          band('down', `${effect?.name || 'Damage'} on ${named(rec)}`));
      }
    } else if (kind === 'heal') {
      const ctx = healContext.get(rec.pokemon);
      healContext.delete(rec.pokemon);
      change = independent(() => effectChange(rec, 'heal', ctx?.raw ?? info.d, ctx?.effect ?? info.effect, ctx?.source ?? info.source, !ctx, null, null, ctx?.wisher, info.before),
        band('up', `Heal on ${named(rec)}`));
    } else if (rec.painSplit) {
      change = rec.painSplit;
      rec.painSplit = null;
    } else {
      change = independent(() => effectChange(rec, 'sethp', info.d, null, null, false, null, null, null, info.before),
        band('any', `HP set on ${named(rec)}`));
    }
    change.turn = battle.turn;
    change.logAt = battle.log.length;
    change.hpBefore = info.before;
    change.ordinal = changeOrdinal++;
    rec.pending.push(change);
  }

  /**
   * The HP values a display allows. One that follows a survived lethal hit - a
   * Focus Sash, Sturdy, Endure - allows exactly 1.
   */
  function allowed(rec, M, token, survived) {
    const band = interval(rec, M, token);
    if (!band || !survived) return band;
    return band[0] <= 1 && band[1] >= 1 ? [1, 1] : null;
  }

  let priorImpact;
  // Project displayed HP back to the stat Showdown read, then to the
  // Stat Points giving that stat under each nature. A defence keeps its
  // link to the target's max HP. A survival announcement has separate
  // semantics and is left to the ordinary nature passes.
  function readNatureAxis(rec, change, token) {
    const { dep, attack, support, equipment, slots, record } = change.natureAxis;
    // The next strike must start at the exact HP the last one left
    // under this same defence. Keep that link only for consecutive
    // changes from one move, with no intervening HP event.
    const { ordinal, move, hitsOn } = change;
    const series = ev && !attack && dep.owner === rec && move?.multihit && Number.isInteger(ordinal);
    const prev = priorImpact;
    const linked = series && prev && prev.rec === rec && prev.move === move &&
      prev.ordinal + 1 === ordinal && prev.hitsOn + 1 === hitsOn &&
      prev.dep.stat === dep.stat && prev.dep.forme === dep.forme;
    const ends = series && new Map();
    priorImpact = series && { rec, move, ordinal, hitsOn, dep, ends };
    const byHp = new Map(), losses = equipment?.length && new Map();
    const assigned = slots?.length ? new Map() : null;
    for (const [g, row, assignment] of support) {
      const sets = assigned && slots.map(i => {
        const [slot, id] = assignment[i];
        if (!assigned.has(slot)) assigned.set(slot, new Map());
        const fits = assigned.get(slot);
        if (!fits.has(id)) fits.set(id, new Set());
        return fits.get(id);
      });
      const hp = Math.floor(g / (SPAN * HP_BITS));
      const range = allowed(rec, maxHp(rec, hp), token, false);
      if (!range) continue;
      const key = attack ? 0 : hp;
      if (!byHp.has(key)) byHp.set(key, new Set());
      const stats = byHp.get(key);
      const prior = linked && prev.ends.get(hp * HP_BITS + g % HP_BITS);
      for (const [left, values, amount] of row) {
        if (left < range[0] || left > range[1]) continue;
        let next;
        if (ends) {
          const end = hp * HP_BITS + left;
          if (!ends.has(end)) ends.set(end, new Set());
          next = ends.get(end);
        }
        for (const value of values) {
          if (linked && !prior?.has(value)) continue;
          stats.add(value);
          next?.add(value);
        }
        if (sets) for (const set of sets) for (const value of values) set.add(value);
        if (losses) {
          if (!losses.has(amount)) losses.set(amount, new Set());
          losses.get(amount).add(maxHp(rec, hp));
        }
      }
    }
    if (losses?.size) for (const table of equipment) natureHits.holdDamage(battle, dep, table, losses, attack);
    if (assigned) for (const [slot, fits] of assigned) {
      if (slot.kind === 'ability') keepAbilities(dep.owner, slot.ids, fits);
      // The first pass already linked covered hits to the holder.
      if (record && fits.size > 1) record(battle, dep, { slot, fits }, null, true);
    }
    const masks = dep.owner.natureSupport ||= new Map();
    for (const nature of dep.owner.kn.natures.keys()) {
      if (!masks.has(nature)) masks.set(nature, {});
      const values = masks.get(nature)[dep.stat] ||= new Uint8Array(attack ? SPAN : SPAN * SPAN).fill(1);
      const actual = Array.from({ length: SPAN }, (_, v) => dep.owner.statFor(nature, dep.stat, v, dep.forme));
      for (let base = 0; base < values.length; base += SPAN) {
        const stats = byHp.get(base / SPAN);
        for (let v = 0; v < SPAN; v++) if (!stats?.has(actual[v])) values[base + v] = 0;
      }
    }
    count(`hits retaining the ${attack ? 'attacking' : 'defending'} stat by nature`);
  }

  /**
   * Move every candidate of `rec` through one change. With a printed display,
   * only the HP values it could print survive, and an attacking stat survives
   * only if some candidate reached the display through it.
   */
  function apply(rec, change, token, survived = false) {
    if (traceable && !change._fromSourceOk) {
      // Key-specific rows and closures other than reconstructed totals need
      // their original pass. Source gates are rebuilt from their hit's tags.
      if (change.byKey || change.perKey || change.pair || change.backMasks || change.maker
        || change.allowDims || change.allowGrid || change.subTrack
        || ((change.after || change.allowedTags) && !change._traceTotal)
        || (change.sourceStates && (change.extras || []).some(ex => ex.owner === rec.id && FLAT.includes(ex.stat)))) {
        noTrace(change.byKey ? 'individual key rows' : change.perKey ? 'individual key filter'
          : change.pair ? 'paired change' : change.backMasks ? 'reverse mask'
            : change.maker ? 'maker' : change.allowDims || change.allowGrid ? 'stat gate'
              : change.subTrack ? 'substitute track' : change.after || change.allowedTags ? 'dependent amount' : 'defender value');
      } else {
        const stepIdx = traceSteps.length;
        change._traceStepIdx = stepIdx;
        const victimStepIdx = change.victim ? (change.victim._traceStepIdx ?? -1) : -1;
        if (change.dealtOf && victimStepIdx < 0) noTrace('unmatched amount');
        else {
          let totalInfo = null;
          if (change._traceTotal) {
            const tt = change._traceTotal;
            const hitStepIdxs = tt.hits.map(h => h._traceStepIdx ?? -1);
            const spanFirstStepIdx = tt.spanFirstChange ? (tt.spanFirstChange._traceStepIdx ?? -1) : -1;
            if (hitStepIdxs.some(i => i < 0) || (tt.spanFirstChange && spanFirstStepIdx < 0)) noTrace('unmatched total');
            else {
              totalInfo = {
                hitStepIdxs,
                hurtRecIdxs: tt.hurtRecs.map(r => r._idx),
                spanVictimIdx: tt.spanVictim ? tt.spanVictim._idx : -1,
                spanFirstStepIdx,
                rest: tt.rest,
                perA: tt.perA,
                totals: tt.totals,
                index: tt.index,
                off: tt.off,
                fallbackBand: tt.fallbackBand,
              };
            }
          }
          if (traceable) {
            traceSteps.push({
              kind: 'apply',
              recIdx: rec._idx,
              token,
              survived,
              origChange: change,
              change: {
                dim: change.dim || null,
                same: !!change.same,
                band: change.band || null,
                gate: !!change.gate,
                final: !!change.final,
                noDealt: !!change.noDealt,
                feedsDealt: !!change.feedsDealt,
                allowSet: change.allowSet ? new Set(change.allowSet) : null,
                allow: change.allow || null,
                table: change.table || null,
                rolls: change.rolls || null,
                lethal: change.lethal || null,
                dealtOf: change.dealtOf || null,
                fallbackBand: change.fallbackBand || null,
                victimStepIdx,
                hurtRecIdx: change.hurt ? change.hurt._idx : -1,
                via: change.via ? { recIdx: change.via.rec._idx, stat: change.via.stat || null, dim: change.via.dim || null } : null,
                dealtByRecIdx: change.dealtBy ? change.dealtBy._idx : -1,
                sourceStates: change.sourceStates || null,
                sourceMembers: change.sourceMembers || null,
                extras: change.extras || null,
                rollAt: change.rollAt ?? null,
                realRoll: change.realRoll ?? null,
                realFace: change.realFace ?? null,
                uncertain: !!change.uncertain,
                unpinned: !!change.unpinned,
                backUncertain: !!change.backUncertain,
                proved: !!change.proved,
                logAt: change.logAt ?? null,
                turn: change.turn ?? null,
                totalInfo,
                _decodedRows: change.table ? new Map() : null,
              },
            });
          }
        }
      }
    }
    const noted = record && (token !== null || change.gate);
    // Each Pokemon this event can move, measured before it moves it.
    const befores = new Map();
    const touch = (r) => { if (noted && r && recordFor(r) && !befores.has(r)) befores.set(r, measure(r)); };
    touch(rec);
    if (token !== null && change.via) touch(change.via.rec);
    if (token !== null && change.sourceStates) {
      touch(change.dealtBy);
      for (const ex of change.extras || []) touch(byId.get(ex.owner));
    }
    const { next, supported, dealt, dealtOk, source } = advanceHP(
      rec, change, token, survived, { allowed, viaAliveOf, sourceMaskOf, ev });
    if (dealtOk) {
      shrinkDealtOk(change.victim, dealtOk);
      narrowDealt(change.hurt, change.victim, change.victim.dealtOk, change);
    }
    rec.history.push({ change, token, survived, pre: rec.chain, seq: seq++ });
    rec.chain = next;
    if (change.dealtBy && change.dealtBy !== rec && !change.dealtBy.kn.known) rec.damagedBy.add(change.dealtBy.id);
    if (change.via?.rec && change.via.rec !== rec && !change.via.rec.kn.known) rec.damagedBy.add(change.via.rec.id);
    if (dealt) {
      const S = change.dealtBy;
      S.lastDealt = { move: change.move, off: change.off, hitsOn: change.hitsOn, byA: dealt, change, victim: rec, turn: change.turn };
      change.dealtEntry = S.lastDealt;
      if (S.dealtHitsMove !== change.move) { S.dealtHitsMove = change.move; S.dealtHits = []; }
      S.dealtHits.push(S.lastDealt);
    }
    if (supported && token !== null) narrowVia(change.via, supported);
    if (change.natureAxis && token !== null && !survived) readNatureAxis(rec, change, token);
    if (source) {
      const narrow = (R, c) => {
        if (R.pending.length) noTrace('pending source changes');
        for (const p of R.pending.splice(0)) apply(R, p, null);
        if (!R.chain) initChain(R);
        touch(R);
        const gate = { same: true, ...c, what: change.what, turn: change.turn, _fromSourceOk: true };
        apply(R, gate, null);
        return gate;
      };
      projectSource(change, source, byId, narrow, narrowVia, touch);
    }
    if (noted) {
      const cuts = [...befores].map(([r, before]) => cutOf(r, before)).filter(Boolean);
      if (cuts.length) events.push({ turn: change.turn ?? battle.turn, what: change.what, ...(token !== null ? { shown: token } : {}), cuts });
    }
  }

  /**
   * What a share of the damage dealt showed, put back on the Pokemon that took
   * it while that hit is still the last thing that moved its HP: of the HP it
   * was left on, only what some amount the share allows could leave survives.
   * The backward walk checks the same thing over every turn at the end.
   */
  function narrowDealt(V, vChange, ok, by) {
    const entry = V?.history.at(-1);
    if (!entry || entry.change !== vChange || V.pending.length || !vChange.table) return;
    const before = recordFor(V) ? measure(V) : null;
    applyDealt(V, entry, vChange, ok, !VERIFY_ROWS && !VERIFY_TRACE);
    if (!record) return;
    const cut = cutOf(V, before);
    if (cut) events.push({ turn: by.turn ?? battle.turn, what: by.what, cuts: [cut] });
  }


  // An entrance and its damage can wait to be read until after a
  // faint. Illusion can be gone by then without a replace line, even
  // when the next Pokemon to enter has the same displayed name. And a
  // leaving Pokemon may print its HP just before its replacement enters
  // disguised as it: by the time sync reads both lines, the active slot
  // and the public name can both point to the replacement.
  const printedHp = new Map();
  function recOf(line, at) {
    const printed = printedHp.get(at);
    if (printed && printed.kind === line.kind && printed.raw === battle.log[at]) return printed.rec;
    const p = battle.sides.find(s => s.id === line.side)?.active[line.slot];
    if (p && (p.name === line.name || p.illusion?.name === line.name || unmaskedAfter(p, line, at))) return byPokemon.get(p);
    return byIdent.get(`${line.side}:${line.name}`);
  }

  /**
   * Whether the line at `at` named `p` by its disguise: Illusion had broken by
   * the time the line is read, and a `|replace|` naming `p` in that slot comes
   * after it, before anything switches in there.
   */
  function unmaskedAfter(p, line, at) {
    const ident = `${line.side}${'abcd'[line.slot]}: `;
    for (const entry of view) {
      if (entry.at <= at) continue;
      const [, kind, who] = entry.line.split('|');
      if (!String(who || '').startsWith(ident)) continue;
      if (kind === 'replace') return identName(who) === p.name;
      if (kind === 'switch' || kind === 'drag') return false;
    }
    return false;
  }

  /**
   * A printed HP line: settle what is pending for that Pokemon against it. One
   * read `ahead` of the cutoff is evidence but not a line of the scaffold's, so
   * it is never handed on as proved.
   */
  function observe(line, token, at, ahead = false, survived = false, hitKey = hitKeys?.get(at)) {
    const rec = recOf(line, at);
    if (!rec) return;
    // At a divergent switch-in, either log can name the same teammate while
    // showing a disguised Pokemon's HP.
    if (at === prefix.cutoffAt && !line.changes) {
      if (rec.name !== line.name || couldBeDisguised(rec.pokemon)) return;
    }
    const first = !rec.chain;
    if (first) initChain(rec);
    const due = rec.pending.splice(0);
    if (line.changes) {
      if (!due.length) due.push(band(line.kind === '-heal' ? 'up' : line.kind === '-damage' ? 'down' : 'any', `${line.kind} on ${named(rec)}`));
      for (const change of due.slice(0, -1)) apply(rec, change, null);
      const last = due[due.length - 1];
      if (line.kind === '-damage') reportHit(hitKey, last.hitReading);
      apply(rec, last, token, survived);
    } else {
      for (const change of due) apply(rec, change, null);
      apply(rec, { same: true, what: first ? `${named(rec)} came in` : `${named(rec)} shown`, turn: battle.turn }, token);
    }
    rec.shown.push({ at, hist: rec.history.length - 1, ahead });
    rec.lastToken = token;
  }

  const subDmgOf = value => (typeof value === 'number' ? (value === 0 ? 0 : Math.max(1, Math.trunc(value))) : null);

  /**
   * Whether a hit broke a Substitute, for every candidate. A fresh Substitute
   * holds the number its `onStart` stored, a quarter of its maker's max HP
   * rounded down, tagged per candidate (`hit.hold`), and breaks when the hit
   * deals at least that; each surviving hit on the same Substitute leaves the
   * positive remainders `rem - x` for the next hit to test against. So the line
   * that says whether a hit broke it narrows the hit's stats and the holder's
   * joint key, with the holder's HP left where it was. Shed Tail hands its
   * Substitute to the Pokemon that replaces it; then the maker is another
   * Pokemon, and each keeps only the values some value of the other completes:
   * the holder's pairs here, the maker's HP in `maker`.
   */
  function subChange(T, hit, broke, track = null) {
    noTrace('substitute');
    const { hold } = hit;
    const O = hold.owner && hold.owner !== T ? hold.owner : null;
    const via = !hit.off || hit.A.kn.known ? null
      : hit.offDim ? { rec: hit.A, dim: hit.off } : { rec: hit.A, stat: hit.off };
    const sourceStates = (hit.sourceHp || hit.extras?.length) && hit.sStates[0] !== null ? hit.sStates : null;
    const rOff = hit.backShifted ? ROLLS : 0;
    const what = `${named(hit.S)}'s ${hit.clone.name} ${broke ? 'broke' : 'did not break'} ${named(T)}'s Substitute`;
    if (O) {
      const oVals = [...new Set([...(O.chain ? O.chain.keys() : O.knKeys)].map(k => KEY_HP[k]))];
      const ok = new Uint8Array(SPAN);
      const table = new Map();
      const rolls = new Map();
      for (const [g, [hp, d, h]] of groupsOf(T, hit.def)) {
        const holds = oVals.map(v => hold.at(v));
        const pairs = [];
        const rs = [];
        for (const a of hit.aVals) {
          for (let si = 0; si < hit.sStates.length; si++) {
            const row = hit.rowAt(a, d, hit.targetHp ? hp : null, hit.targetHp ? h : null, si);
            if (!row) continue;
            for (const [r, value] of row.entries()) {
              const x = subDmgOf(value);
              let fits = false;
              for (let i = 0; i < holds.length; i++) {
                if ((x !== null && x >= holds[i]) !== broke) continue;
                fits = true;
                ok[oVals[i]] = 1;
              }
              if (!fits) continue;
              pairs.push((a + SPAN * si) * HP_BITS + h);
              rs.push(r + rOff);
            }
          }
        }
        table.set(g, Int32Array.from(pairs));
        rolls.set(g, Uint8Array.from(rs));
      }
      return {
        dim: hit.def, table, rolls, rollAt: hit.rollAt, realRoll: hit.realRoll ?? null, realFace: hit.realFace, broke, via, noDealt: true,
        dealtBy: hit.S, sourceStates, sourceMembers: hit.sMembers || null, extras: hit.extras || [],
        uncertain: !!hit.backUncertain, backUncertain: !!hit.backUncertain,
        maker: { rec: O, ok }, turn: battle.turn, what,
      };
    }

    const priorRem = track?.remByKey ?? null;
    // The ordinary pass needs to know whether a tag (attack, source
    // state) can leave the holder on h. Every qualifying roll does. The
    // remainder below and subBackward still use every damage amount.
    // Only the exact path needs the individual dice alongside the tags.
    const faces = exact || VERIFY_ROWS;
    if (track) track.dims.add(hit.def);
    // A previous hit can distinguish two keys with the same HP and
    // defence. For this hit it only changes the threshold used by
    // evalGroup. Use ordinary grouped damage rows when every key in
    // each group has the same threshold (including an absent row).
    let byKey = priorRem !== null;
    if (byKey && !VERIFY_ROWS) {
      const thresholds = new Map();
      byKey = false;
      for (const k of T.chain.keys()) {
        const group = KEY_HP[k] * SPAN + KEY_DIM[hit.def][k];
        const rems = priorRem.get(k);
        const threshold = rems?.length ? rems[broke ? 0 : rems.length - 1] : null;
        if (thresholds.has(group) && thresholds.get(group) !== threshold) { byKey = true; break; }
        thresholds.set(group, threshold);
      }
      if (!byKey) count('substitute steps sharing defence rows');
    }
    const table = new Map();
    const rolls = new Map();
    const subDealt = new Map();
    const nextRem = broke ? null : new Map();
    const rowCache = new Map();
    const evalGroup = (hp, d, h, thresh) => {
      const ck = `${d}|${hit.targetHp ? `${hp}:${h}` : '-'}|${thresh}`;
      let got = rowCache.get(ck);
      if (!got) {
        const tags = [];
        const rs = [];
        const ds = [];
        const xs = new Set();
        let hasNull = false;
        for (const a of hit.aVals) {
          for (let si = 0; si < hit.sStates.length; si++) {
            const row = hit.rowAt(a, d, hit.targetHp ? hp : null, hit.targetHp ? h : null, si);
            if (!row) continue;
            let added = false;
            for (const [r, value] of row.entries()) {
              const x = subDmgOf(value);
              if ((x !== null && x >= thresh) !== broke) continue;
              if (!added || faces) tags.push(a + SPAN * si);
              added = true;
              if (faces) {
                rs.push(r + rOff);
                ds.push(x ?? 0);
              }
              if (x !== null) xs.add(x);
              else hasNull = true;
            }
          }
        }
        got = { tags, rs: Uint8Array.from(rs), ds: Uint16Array.from(ds), xs: [...xs], hasNull, packed: new Map() };
        rowCache.set(ck, got);
      }
      return got;
    };
    for (const [k, hs] of T.chain) {
      const hp = KEY_HP[k];
      const d = KEY_DIM[hit.def][k];
      const s0 = hold.owner ? hold.at(hp) : hold.start;
      const rems = priorRem ? priorRem.get(k) : (s0 > 0 ? [s0] : null);
      if (!rems?.length) continue;
      const thresh = broke ? rems[0] : rems[rems.length - 1];
      const mark = nextRem ? new Uint8Array(rems[rems.length - 1] + 1) : null;
      let any = false;
      for (const h of hs) {
        const gk = byKey ? k : hp * SPAN + d;
        const g = gk * HP_BITS + h;
        const got = evalGroup(hp, d, h, thresh);
        if (!table.has(g)) {
          let packed = got.packed.get(h);
          if (!packed) {
            packed = new Int32Array(got.tags.length);
            for (let j = 0; j < packed.length; j++) packed[j] = got.tags[j] * HP_BITS + h;
            got.packed.set(h, packed);
          }
          table.set(g, packed);
          if (faces) {
            rolls.set(g, got.rs);
            subDealt.set(g, got.ds);
          }
        }
        if (mark && got.tags.length) {
          any = true;
          for (const rem of rems) {
            if (got.hasNull) mark[rem] = 1;
            for (const x of got.xs) if (rem - x >= 1) mark[rem - x] = 1;
          }
        }
      }
      if (mark && any) {
        const nr = [];
        for (let s = 1; s < mark.length; s++) if (mark[s]) nr.push(s);
        if (nr.length) nextRem.set(k, nr);
      }
    }
    const change = {
      byKey, dim: hit.def, table, rolls, subDealt, subTrack: track || null, broke, realFace: hit.realFace,
      rollAt: hit.rollAt, realRoll: hit.realRoll ?? null, via, noDealt: true,
      dealtBy: hit.S, sourceStates, sourceMembers: hit.sMembers || null, extras: hit.extras || [],
      uncertain: !!hit.backUncertain, backUncertain: !!hit.backUncertain,
      maker: null, turn: battle.turn, what,
    };
    if (track) {
      track.remByKey = nextRem;
      track.steps.push({ hit, broke, change, histIndex: -1 });
      if (broke) track.ok = false;
    }
    return change;
  }

  /** The line saying whether a hit broke a Substitute: `[ident, broke]`, or null. */
  const subOutcome = (line) => {
    const m = /^\|(-end|-activate)\|(p[1-4][a-d]: [^|]+)\|(?:move: )?Substitute(\||$)/.exec(String(line || ''));
    return m ? [m[2], m[1] === '-end'] : null;
  };

  /**
   * The replay's HP line for the Pokemon the rebuild's cutoff line is about,
   * when the replay first announces that it survived a lethal hit and the
   * rebuild's hit left it standing without one. Nothing else may stand between.
   */
  function survivedLine(mine) {
    for (const [offset, line] of [prefix.observedLine, ...prefix.observedAfter].entries()) {
      const hp = hpLine(line);
      if (hp) return hp.side === mine.side && hp.name === mine.name && hp.kind === mine.kind ? { ...hp, offset } : null;
      if (survivor(line) !== `${mine.side}:${mine.name}`) return null;
    }
    return null;
  }

  // A dry draw never enters the interceptor's real trace. At a critical
  // hit the replay didn't show, only the damage roll is free to vary.
  // Let the interceptor identify that roll. If a callback asks for any
  // other die we don't know the non-critical answer.
  function damageRollOnly(fn) {
    let extra = false;
    const dry = st.dry;
    st.dry = {
      roll: 0,
      ahead(from, to, size, offset) { extra = true; return offset; },
    };
    try {
      const value = fn();
      return extra ? null : value;
    } finally {
      st.dry = dry;
    }
  }

  function cutoffDamageEvent(pokemon, source, effect, x, items, before) {
    return guarded(() => {
      const undo = patchAll([{ pokemon, hp: before }]);
      try {
        restoreItems(items);
        return damageRollOnly(() => battle.runEvent('Damage', pokemon, source, effect, x, true));
      } finally {
        undo();
      }
    });
  }

  const damageSpans = [];
  let survived = null;
  // A Pokemon the rebuild announced at the cutoff as surviving a lethal hit
  // where the replay shows it simply taking the hit: the rebuild's HP line for
  // it, right after, is read against the replay's, while `provenLines` drops
  // any candidate whose own `Damage` event would have announced that survival.
  let awaited = null;
  // A hit whose scaffold rolled `|-crit|` at the cutoff where the replay went
  // straight on to its non-critical `-damage` line.
  let critAwait = null;
  function sync(until = Infinity) {
    if (state.dry || state.hold) return;
    while (!state.ended && viewPos < view.length && view[viewPos].at < until && view[viewPos].at < battle.log.length) {
      const entry = view[viewPos++];
      if (critAwait && entry.at >= critAwait.from) {
        if (entry.at === critAwait.from || entry.at === critAwait.skipAt) continue;
        const mine = hpLine(entry.line);
        if (entry.at < critAwait.damageAt) {
          if (mine) observe(mine, mine.token, entry.at, true, survived === `${mine.side}:${mine.name}`);
          survived = mine ? null : survivor(entry.line) || survived;
          continue;
        }
        const ca = critAwait;
        critAwait = null;
        if (mine) observe(mine, ca.token, entry.at, true, ca.survived, ca.hitKey);
        state.ended = true;
        break;
      }
      if (entry.at > prefix.cutoffAt) {
        const mine = hpLine(entry.line);
        const want = awaited && hpLine(prefix.observedLine);
        if (mine && want && `${mine.side}:${mine.name}` === awaited && want.slot === mine.slot && want.kind === mine.kind) {
          observe(mine, want.token, entry.at, true, false, cutoffHitKey());
        }
        state.ended = true;
        break;
      }
      const atCut = entry.at === prefix.cutoffAt;
      const mine = hpLine(entry.line);
      // A historical printer can move an HP line ahead of an item
      // activation after all the entrants act. Until the live battle
      // prints it, there is no change to settle. Reading it now would
      // apply the real change again at the next HP line.
      if (ev && mine?.changes && !battle.log.includes(entry.line, entry.at)) {
        viewPos--;
        break;
      }
      const direct = atCut ? hpLine(prefix.observedLine) : mine;
      const shown = direct || (atCut && mine ? survivedLine(mine) : null);
      if (mine && shown && shown.side === mine.side && shown.slot === mine.slot && shown.name === mine.name && shown.kind === mine.kind
        && (!atCut || mine.changes || sameButHp(entry.line, prefix.observedLine))) {
        const lethal = !direct || survived === `${mine.side}:${mine.name}`;
        // A survival line shifts the replay's HP line past the cutoff: key the
        // hit by the observed line, not the scaffold's.
        observe(mine, shown.token, entry.at, !direct, lethal, direct ? undefined : cutoffHitKey(shown.offset));
      }
      survived = mine ? null : survivor(entry.line) || survived;
      const outcome = subOutcome(atCut ? prefix.observedLine : entry.line);
      if (outcome && subOutcome(entry.line)?.[0] === outcome[0]) {
        const [ident, broke] = outcome;
        const rec = recOf({ side: identSide(ident), slot: 'abcd'.indexOf(ident[2]), name: identName(ident) }, entry.at);
        const gate = rec && subGates.get(rec.pokemon);
        if (gate) {
          subGates.delete(rec.pokemon);
          reportHit(atCut ? cutoffHitKey() : hitKeys?.get(entry.at), hitReading(gate.hit));
        }
        if (gate?.track) {
          gate.track.pending = 0;
          for (const change of rec.pending.splice(0)) apply(rec, change, null);
          if (!rec.chain) initChain(rec);
          const change = subChange(rec, gate.hit, broke, gate.track);
          apply(rec, change, rec.lastToken ?? null);
          const step = gate.track.steps.at(-1);
          if (step?.change === change) step.histIndex = rec.history.length - 1;
          if (change.maker || broke || gate.hit.backUncertain) gate.track.ok = false;
          if (change.maker) {
            const O = change.maker.rec;
            lendHp(rec, O);
            const before = record ? measure(O) : null;
            if (!O.chain) initChain(O);
            narrowVia({ rec: O, dim: 'hp' }, change.maker.ok);
            const cut = record ? cutOf(O, before) : null;
            if (cut) events.push({ turn: change.turn, what: change.what, cuts: [cut] });
          }
        }
      }
      if (atCut) {
        const want = hpLine(prefix.observedLine);
        const span = damageSpans.find(s => s.from <= entry.at && entry.at < s.to);
        if (!mine && want && (!span || !span.dice.length) && survivor(entry.line) === `${want.side}:${want.name}`) {
          awaited = survivor(entry.line);
          continue;
        }
        state.ended = true;
        break;
      }
    }
  }

  /**
   * Where a hit rolled `|-crit|` at `prefix.cutoffAt` and the replay matches
   * every line after that `|-crit|` up to the target's own `-damage` line,
   * proving the hit landed without critting.
   */
  function cutoffNonCrit(target, from, to) {
    if (!(from <= prefix.cutoffAt && prefix.cutoffAt < to)) return null;
    const vi = view.findIndex(e => e.at === prefix.cutoffAt);
    if (vi < 0 || view[vi].line !== `|-crit|${target}`) return null;
    if (view.some((e, idx) => idx > vi && e.at < to)) return null;
    const ident = `${identSide(String(target))}:${identName(String(target))}`;
    if (!prefix.observedLine) return null;
    const obs = [prefix.observedLine, ...prefix.observedAfter];
    let vj = vi + 1;
    let oi = 0;
    while (vj < view.length && oi < obs.length) {
      const entry = view[vj];
      const skipAt = survivor(entry.line) === ident ? entry.at : undefined;
      const damage = skipAt === undefined ? entry : view[vj + 1];
      const mine = hpLine(damage?.line);
      if (mine?.kind === '-damage' && `${mine.side}:${mine.name}` === ident) {
        const survived = survivor(obs[oi]) === ident;
        const damageIndex = survived ? oi + 1 : oi;
        const want = hpLine(obs[damageIndex]);
        if (want?.kind === '-damage' && `${want.side}:${want.name}` === ident) {
          return {
            from: prefix.cutoffAt, damageAt: damage.at, skipAt, token: want.token, survived,
            hitKey: cutoffHitKey(damageIndex),
          };
        }
        return null;
      }
      if (battleLines([entry.line])[0] !== obs[oi]) return null;
      vj++;
      oi++;
    }
    return null;
  }

  // ------------------------------------------------------------ the hooks

  // Whether the power and category of a Z-Move are its own (one of a single
  // species), or a supplied sheet has just one move it can be made from.
  function settledBase(user, move) {
    const own = battle.dex.moves.get(move.id);
    if (own.basePower === move.basePower && own.category === move.category) return true;
    if (move.isMax || !byPokemon.get(user)?.kn.known || user.transformed) return false;
    ownReads++;
    try {
      return user.moveSlots.filter(slot => battle.actions.getZMove(battle.dex.moves.get(slot.id), user, true) === own.name).length === 1;
    } finally { ownReads--; }
  }

  // The damage and residual readers only know how to vary the inputs
  // they enumerate. Any other unresolved stat, HP or set read aborts
  // the question. Snapshotting the battle itself reads every field.
  function watchTrainingFields(rec, watch, uncertain, readStat) {
    const p = rec.pokemon;
    for (const k of ['ivs', 'evs', 'nature', 'moves', 'happiness', 'hpType']) watch(p.set, k, uncertain);
    for (const k of ['hpType', 'hpPower', 'moveSlots', 'baseMoveSlots']) watch(p, k, uncertain);
    for (const stat of Object.keys(p.storedStats)) watch(p.storedStats, stat, () => readStat(rec, stat));
  }

  // The pinned Pokemon methods check that the holder stands before
  // invoking any item callbacks. Only that first HP read is shared
  // across strictly positive starts. The callbacks themselves may
  // depend on the exact value, and must still see the ordinary watch.
  function watchStanding(p, undo, uncertain, { proceed, agrees }) {
    let first = false;
    for (const name of ['eatItem', 'useItem']) {
      const original = p[name];
      if (original !== Pokemon.prototype[name]) continue;
      undo.push(override(p, name, function (...args) {
        first = this === p;
        try { return original.apply(this, args); } finally { first = false; }
      }));
    }
    const restore = watchProp(p, 'hp', () => {
      const guard = first;
      first = false;
      if (calculating && !livenessDepth) {
        if (guard) proceed();
        else if (!agrees?.()) uncertain();
      }
    }, () => { if (calculating && !ownReads) uncertain(); });
    if (restore) undo.push(restore);
    else uncertain();
  }

  // The pinned method compares the two HP fields directly. Equal
  // ordering of the inputs suffices for any comparison. The simulator
  // still decides whether to compare them and what to do with the result.
  // Never apply this to a read by a nested effect or any other method.
  function healthComparison(rec, starts, proceed, agrees) {
    const holder = rec.pokemon;
    if (!rec.startSpecies || holder.species === rec.startSpecies || holder.transformed) return agrees;
    const method = Pokemon.prototype.runEffectiveness;
    if (holder.runEffectiveness !== method || !method) return agrees;
    const source = String(method);
    const rest = source.replace(/(?:\(|&&|\|\|)\s*this\.hp\s*(?:[<>]=?|===|!==)\s*this\.maxhp\s*(?:\)|&&|\|\|)/, '');
    if (source === rest || /\b(?:hp|maxhp)\b/.test(rest)) return agrees;
    if (!starts.some(([max, hp]) => max === holder.maxhp && hp === holder.hp)) return agrees;
    const order = Math.sign(holder.hp - holder.maxhp);
    if (!starts.every(([max, hp]) => Math.sign(hp - max) === order)) return agrees;
    return function checkHealth() {
      if (agrees?.()) return true;
      // The HP getter and its watchStanding callback sit between us
      // and the method that read HP.
      if (!readBy(checkHealth, method, 3)) return false;
      proceed();
      count('EV equivalent HP comparison reads');
      return true;
    };
  }

  // The simulator must choose the same branch at every exact HP that
  // could have printed this bar. Never transfer an answer across hits.
  function modifierHealth(rec, slots, reader, proceed, defence = null) {
    const holder = rec.pokemon;
    const ids = slots.find(s => s.rec === rec && s.kind === 'ability')?.ids ?? [ownReadAbility(holder)];
    if (!ids.some(id => {
      const effect = battle.dex.abilities.get(id);
      const modifiers = defence ? [effect.onSourceModifyDamage] : [effect.onModifyAtk, effect.onModifySpA, effect.onBasePower];
      return modifiers.some(fn => typeof fn === 'function' && getFnMeta(fn).hpModifier);
    })) return null;
    const starts = defence ? defence.map(([maxhp, hp]) => ({ hp, maxhp })) : reader.attackerHP?.(rec);
    if (defence && !starts.some(s => s.hp === holder.hp && s.maxhp === holder.maxhp)) return null;
    if (!starts) return null;
    const checked = new Map();
    function agrees() {
      const { id, target, source, effect } = battle.event;
      if (defence) {
        if (id !== 'ModifyDamage' || source !== holder) return false;
      } else if ((id !== 'ModifyAtk' && id !== 'ModifySpA' && id !== 'BasePower') || target !== holder) return false;
      if (battle.effectState?.target !== holder || battle.effect?.effectType !== 'Ability' || typeof effect?.type !== 'string') return false;
      const name = defence ? 'onSource' + id : 'on' + id;
      const fn = resolveCallback(holder, battle.effect, name);
      if (typeof fn !== 'function' || !getFnMeta(fn).hpModifier) return false;
      if (['on', 'onAny', 'onAlly', 'onSource', 'onFoe'].some(prefix => prefix + id !== name && battle.effect[prefix + id])) return false;
      if (!checked.has(fn)) checked.set(fn, new Map());
      const cache = checked.get(fn);
      if (!cache.has(effect.type)) {
        const probe = Object.create(battle);
        probe.debug = () => {};
        const answers = new Set();
        for (const p of starts) {
          probe.event = { modifier: 1 };
          if (defence) fn.call(probe, 0, null, p, effect);
          else fn.call(probe, 0, p, null, effect);
          answers.add(probe.event.modifier);
          if (answers.size > 1) break;
        }
        cache.set(effect.type, answers.size === 1);
      }
      if (!cache.get(effect.type)) return false;
      proceed();
      return true;
    }
    return { holder, agrees };
  }

  function watchTraining(undo, uncertain, readStat, ownHP = null, standing = null) {
    const watch = (obj, prop, fn) => {
      const restore = watchProp(obj, prop, () => { if (calculating) fn(); });
      if (restore) undo.push(restore);
    };
    const random = battle.prng.random;
    undo.push(override(battle.prng, 'random', function (from, to) {
      if (calculating) uncertain();
      return random.call(this, from, to);
    }));
    for (const rec of recs) {
      const p = rec.pokemon;
      if (p !== ownHP && (!rec.kn.known || !rec.exact)) {
        for (const k of ['hp', 'maxhp', 'baseMaxhp']) {
          if (p === standing?.holder && standing.proceed && k === 'hp' && p.isActive && p.hp > 0) {
            watchStanding(p, undo, uncertain, standing);
          } else if (p === standing?.holder && standing.agrees && k !== 'baseMaxhp') {
            const restore = watchProp(p, k, () => {
              if (calculating && !livenessDepth && !standing.agrees()) uncertain();
            }, () => { if (calculating && !ownReads) uncertain(); });
            if (restore) undo.push(restore);
            else uncertain();
          } else watch(p, k, () => { if (!livenessDepth) uncertain(); });
        }
      }
      if (rec.kn.known) {
        // What Transform or a split wrote on it can be a hidden Pokemon's.
        for (const stat of rec.unmapped) watch(p.storedStats, stat, uncertain);
        if (p.transformed) for (const k of ['hpType', 'hpPower']) watch(p, k, uncertain);
        continue;
      }
      watchTrainingFields(rec, watch, uncertain, readStat);
    }
  }

  // Instead of building a full HP table per preparation, group the
  // assignments by each damage amount the simulator returned. Their
  // union is safe only once every preparation and Damage answer is in.
  function preparedStatChange(T, hit, ctx) {
    if (hit.rollAt == null || !T.chain || hit.move.damage) return;
    const groups = groupsOf(T, null);
    if (!groups.size || groups.size > 2048) return;
    const starts = [...groups.values()].map(([hp, , h]) => [maxHp(T, hp), h]);
    // One unknown attacker stat can explain a hit on an exact target.
    // The live target has already taken damage. Replay Damage from the
    // pre-hit HP only if every surviving history agrees on that start.
    const attack = T.kn.known;
    if (attack && (!T.exact || !starts.every(([max, h]) => max === hit.target.maxhp && h === ctx.before))) return;
    let dep;
    const spaceOf = (rec, stat) => {
      if (attack && !FLAT.includes(stat)) throw UNRESOLVED_DRY;
      dep = damageDep(rec, stat);
      if (!dep?.variants || dep.owner !== rec || dep.stat !== stat) throw UNRESOLVED_DRY;
      return { values: [...dep.variants(0)] };
    };
    const damage = (_, [input], ask, items, separate, ability) => {
      const byAmount = new Map();
      for (const value of spaceOf(input.rec, input.stat).values) for (const amount of ask([value])) {
        if (!Number.isInteger(amount) || amount <= 0) throw UNRESOLVED_DRY;
        if (!byAmount.has(amount)) byAmount.set(amount, new Set());
        byAmount.get(amount).add(value);
      }
      if (!byAmount.size || byAmount.size * groups.size > 131072) return;
      const support = new Map();
      for (const [g, [, , h]] of groups) {
        support.set(g, Array.from(byAmount, ([amount, stats]) => [Math.max(0, h - amount), stats, amount]));
      }
      count('EV prepared stat unions');
      // Keep outcomes by each starting slot only after every
      // preparation has answered. Match the displayed HP later.
      const equipment = !attack || groups.size === 1 ? [items, ability].filter(Boolean) : [];
      return { ...band('down', hit.what), natureAxis: { dep, attack, support, equipment } };
    };
    return storedAlternatives({ ...hit, stored: true }, false, {
      repeatHit: !!hit.preparation.batch, spaceOf, damage, damageStarts: () => starts,
    }, hit.preparation, ctx);
  }

  // Only the active slots were replayed. A query of an unshown
  // bench slot must not be answered from the rebuilt team.
  const asksBench = looked => liveSlots(true).some(slot => !slot.rec.pokemon.isActive &&
    looked.has(slot.rec.pokemon) && slot.ids.some(id => bearing(slot, id, looked)));

  // When neither stat is known, keep one union of the two axes and HP.
  // Read every live ability combination, including preparations that
  // change the move. A different axis or a Damage handler leaves the
  // whole hit open. No individual assignment publishes any evidence.
  function preparedPair(hit, prep, reader) {
    // Visit the rebuilt set first so its witnesses can spare questions
    // of later branches. Still require every possible assignment.
    const choices = product(prep.slots.map(s => {
      const current = ownReadAbility(s.rec.pokemon);
      return [...s.ids].sort((a, b) => (b === current) - (a === current));
    }));
    if (!choices?.length || choices.length > 6) return;
    const ctx = { startAt: battle.log.length, drawAt: st.draws };
    const replay = preparedReplay(hit, ctx, ({ branch, effect, hasEvent, read }) => {
      if (hasEvent || effect !== branch.move) throw UNRESOLVED_DRY;
      return trainingRows({ ...hit, ...branch, real: branch.raw }, read, reader);
    });
    if (!replay) return;
    hiddenSafe++;
    try {
      const inputs = trainingRows(hit, (_, axes) => axes, reader);
      if (inputs?.length !== 2) return;
      return reader.preparedPair(hit, inputs, visit => {
        const collect = (_, axes, ask) => {
          if (axes.length !== 2 || axes.some(({ rec, stat }, i) => rec !== inputs[i].rec || stat !== inputs[i].stat)) {
            throw UNRESOLVED_DRY;
          }
          return visit(ask);
        };
        for (const ids of choices) {
          const assign = prep.slots.map((slot, i) => [slot, ids[i]]);
          const { out, looked } = recording(() => replay(assign, collect, choices.length));
          if (!out || asksBench(looked) || assign.some(([slot, id]) => bearing(slot, id, looked, true) === 2)) return false;
        }
        count('EV prepared stat pairs');
        return true;
      });
    } finally { hiddenSafe--; }
  }

  // A hidden holder may affect an ordinary hit even before the
  // calculation, or after it at Damage. Ask the simulator about both.
  // Never publish the union of a prefix of the assignments or rows.
  // Keep the existing allowance for a hidden defender even in games
  // where several opposing attacks reach their own limit first.
  const preparationBudget = (branches = 128) => ({ branches, discount: 0, rows: 16_000, probes: 240_000, reused: 0 });
  const forDefender = preparationBudget(), forAttacker = preparationBudget();
  // A fixed hit asks one amount per assignment. Allow a second
  // preparation for the possible opening condition of a held item.
  const forFixed = preparationBudget(MAX_HIDDEN_COMBOS * 2);
  const forKnockout = preparationBudget();
  // Once a check of the holder's HP would have abandoned a table,
  // finish it on a separate allowance. Leave later hits their full
  // share of the ordinary reader and the shared HP projection.
  const forStanding = preparationBudget();
  // A large ability/item product can now fit after discarding inert
  // items. It must not displace a later, cheaper attacker's reading.
  const forTyped = preparationBudget(), forListener = preparationBudget();
  const forDiscount = preparationBudget(64);
  // Cached Damage answers can finish more of a table than the
  // original allowance. Reserve the later hits' branches and rows
  // while charging all new simulator calls to the same probe cap.
  const forCached = { branches: 64, rows: 16_000 };
  const forShift = preparationBudget(), forMiss = preparationBudget(), forHealth = preparationBudget();
  const forModifiedMove = preparationBudget(), forFirstHit = preparationBudget();
  let abilityRows = 4000;
  let savedAttackRows = 0;
  function storedAlternatives(hit, knockout, reader = training, prep = prepLooked, context) {
    const target = byPokemon.get(hit.target);
    if (!prep?.start || !target) return;
    const fixedDamage = !!hit.move.damage;
    if (fixedDamage && target.kn.known) return;
    let budget = hit.modifiedMove ? (hit.move.multihit ? forFirstHit : forModifiedMove) :
      knockout ? forKnockout : fixedDamage ? forFixed : target.kn.known ? forAttacker : forDefender;
    const participant = target.kn.known ? byPokemon.get(hit.source) : target;
    if (!participant || participant.kn.known || (target.kn.known && !target.exact)) return;
    if (!budget.rows || !budget.branches) {
      count(!budget.branches ? 'EV preparations over the branch budget' : 'EV preparations over the row budget');
      return;
    }
    const SAYH = globalThis.process?.env?.SAYG && ((...w) => process._rawDebug('[h]', battle.turn, hit.source.name + '>' + hit.target.name, hit.move.name, ...w));
    const show = () => JSON.stringify({ rows: budget.rows, branches: budget.branches, skipped: budget.skipped, kind: budget === forMiss ? 'miss' : budget === forShift ? 'shift' : budget === forDefender ? 'defender' : budget === forStanding ? 'standing' : budget === forDiscount ? 'discount' : budget === forModifiedMove ? 'modified' : 'other', probes: budget.probes, spare: !!spare });
    const starts = target.kn.known ? [[hit.target.maxhp, context?.before ?? hit.target.hp]] : reader.damageStarts(target, knockout);
    if (!starts?.length) return;
    const enough = knockout && Math.max(...starts.map(([, hp]) => hp));
    let input;
    const aggregate = new Map();
    // Every prepared branch already contains the possible losses.
    // Keep their union by initial item and stat, across all other
    // gear and starting states. The empty id covers inert choices.
    const track = !fixedDamage && ((training && !training.proposing) || (ev && natureHits.holdDamage));
    const holder = track && !changedItems.has(participant.pokemon)
      ? prep.slots.findIndex(slot => slot.rec === participant && slot.kind === 'item') : -1;
    const amounts = new Map();
    // With an exact recipient there is only one printed loss to meet.
    // Once some assignment covers it, another can add no support to
    // this stat value. A knockout can cover every possible start too.
    const loss = !knockout && reader.exactLoss?.(target);
    const ability = track ? abilityIndex(participant, prep) : -1;
    const byAbility = ability < 0 ? null : new Map();
    // When keeping the item too, only an assignment with that
    // same item can cover its row.
    const witness = knockout ? n => n >= enough : loss > 0 ? n => n === loss : null;
    const covered = row => row && (knockout ? Math.max(...row) >= enough : loss > 0 && row.has(loss));
    // Only the original holder can use exclusions from an earlier
    // hit. Keep the original slot domains for projecting the result.
    const slots = reader.earlierChoices ? prep.slots.map((slot, i) =>
      i === holder || i === ability ? reader.earlierChoices(slot) : slot) : prep.slots;
    for (const [i, slot] of slots.entries()) {
      if (slot !== prep.slots[i]) count('EV equipment choices excluded on earlier hits', prep.slots[i].ids.length - slot.ids.length);
    }
    const seen = verifyHidden() && slots.map(() => new Set());
    let verifying = false;
    // A hit extended by cached answers or by observing an
    // intermediate callback uses spare branches and stat rows.
    let spare = null;
    let spendingSaved = false;
    let standing = null;
    if (!ev && !fixedDamage) {
      if (target.kn.known) {
        if (!hit.modifiedMove) {
          standing = modifierHealth(participant, prep.slots, reader, () => { if (!verifying) budget = forHealth; });
        }
      } else if (starts.every(([, hp]) => hp > 0)) {
        // Even a move prepared again or stopped at the first strike
        // has these same positive starts. Only the initial item-use
        // check is unconditional. A modifier must agree at all of them.
        const proceed = () => { if (!verifying) budget = forStanding; };
        const health = modifierHealth(participant, prep.slots, reader, proceed, starts);
        standing = { holder: hit.target, proceed, agrees: healthComparison(target, starts, proceed, health?.agrees) };
      }
    }
    // Each new assignment needs at least one branch. Without a loss
    // or knockout shortcut the same input space is read in full on
    // every branch. Leave the budget for later hits if this table
    // already needs more than remains.
    const canFit = (pending, saved, estimate = false) => {
      // Skipping inert listeners can make a large table fit by a
      // few branches. Charge that table separately so it cannot use
      // the last ordinary branches needed by a later, cheaper hit.
      // Discounts are a scheduling estimate only, never evidence.
      if (!spare && saved > 0 && pending <= budget.branches && budget !== forDiscount) {
        if (pending + budget.discount + saved > budget.branches) budget = forDiscount;
        else budget.discount += saved;
      }
      // Each skipped stat row can fund one later row. Only switch
      // to the existing spare allowance for a real batch that would
      // otherwise stop. Leave the ordinary branches for later hits.
      if (!estimate && !spare && loss > 0 && pending > budget.branches &&
          pending <= forCached.branches && aggregate.size && pending * aggregate.size <= savedAttackRows) {
        spare = forCached;
        spendingSaved = true;
        count('EV preparations funded by earlier stat rows');
      }
      const room = spare || budget;
      if (pending > room.branches) count('EV preparations over the branch budget before a batch');
      else if (!knockout && !loss && !fixedDamage && pending * aggregate.size > room.rows) {
        count('EV preparations over the row budget before a batch');
      } else return true;
      budget.skipped = true;
      return false;
    };
    const addAmounts = (rows, value, all) => {
      if (!rows.has(value)) rows.set(value, new Set(all));
      else for (const n of all) rows.get(value).add(n);
    };
    const table = (previous, support, hasEvent, item, ability) => (_, inputs, ask) => {
      if (fixedDamage) {
        if (inputs.length) throw UNRESOLVED_DRY;
        return new Map([[null, ask([])]]);
      }
      if (inputs.length !== 1 || inputs[0].rec !== participant || (input && input.stat !== inputs[0].stat)) throw UNRESOLVED_DRY;
      input = inputs[0];
      const space = reader.spaceOf(participant, input.stat);
      const earlier = !verifying && reader.earlierRows?.(participant, input.stat, item, ability);
      const rows = new Map();
      // A witness for the same stat and item under a different
      // ability cannot answer whether this ability fits the display.
      for (const [j, value] of space.values.entries()) {
        if (space.allowed && !space.allowed[j]) continue;
        if (earlier && !earlier(j)) {
          if (loss > 0 && !spare && !covered(previous?.get(value))) savedAttackRows++;
          count('EV stat rows already excluded by equipment');
          continue;
        }
        const extra = !verifying && covered(previous?.get(value));
        if (extra) {
          // This assignment can add nothing to the stat or item.
          // Never spend a later hit's budget on ability alone. An
          // unasked Damage event leaves this ability possible too.
          if (!support || covered(support.get(value))) continue;
          if (hasEvent || !abilityRows) {
            support.set(value, new Set(previous.get(value)));
            continue;
          }
          abilityRows--;
        } else if (!verifying) {
          if (ev && target.kn.known && state.overBudget()) throw UNRESOLVED_DRY;
          const room = spare || budget;
          if (!room.rows || (spendingSaved && !savedAttackRows)) {
            count('EV preparations over the row budget');
            throw UNRESOLVED_DRY;
          }
          if (spendingSaved) savedAttackRows--;
          room.rows--;
        }
        // Raw damage stays possible alongside every Damage event
        // outcome. Once a roll supports the sole observed loss,
        // this assignment needs no other amount or event.
        const row = ask([value], verifying ? null : witness);
        if (!row?.length || row.some(n => !Number.isInteger(n) || n <= 0)) throw UNRESOLVED_DRY;
        if (extra) addAmounts(support, value, row);
        else rows.set(value, row);
      }
      return rows;
    };
    const ctx = context || { startAt: battle.log.length, drawAt: st.draws };
    const fixedCrit = target.kn.known && !hit.suppress && hit.draws.length === 2 &&
      hit.draws[0].chance && hit.draws[0].chanceNum === 1 && hit.draws[1].i === hit.rollAt;
    const readImmunity = !ev && !fixedDamage && byPokemon.get(hit.source)?.kn.known && !hit.modifiedMove;
    const preparedHit = { ...hit, preparation: prep, fixedCrit, readImmunity, alignChance: !ev && !fixedDamage };
    SAYH?.('start', show(), 'starts', starts.length, 'draws', hit.draws.map(d => d.from + ':' + d.value).join());
    const replay = preparedReplay(preparedHit, ctx, ({ branch, effect, hasEvent, compareHealth, watchEvent, assign, immune, reversed, shift }) => {
      if (!verifying) {
        // A table that used to stop at the miss must not displace
        // a later hit or its independent link to the HP history.
        if (shift) {
          count(shift > 0 ? 'EV prepared hits with a new draw' : 'EV prepared hits with one fewer draw');
          spare = budget = forShift;
        } else if (reversed && !ev) spare = budget = forMiss;
        const room = spare || budget;
        if (!room.branches) {
          count('EV preparations over the branch budget');
          throw UNRESOLVED_DRY;
        }
        room.branches--;
        if (seen) for (const [j, [, id]] of assign.entries()) seen[j].add(id);
      }
      const item = holder >= 0 ? assign[holder][1] : null;
      if (item !== null && !verifying && !amounts.has(item)) amounts.set(item, new Map());
      const previous = item === null ? aggregate : amounts.get(item) || amounts.get('');
      const id = byAbility && assign[ability][1];
      if (byAbility && !verifying && !byAbility.has(id)) byAbility.set(id, new Map());
      // Charge and register the assignment as usual, with no
      // losses. Another ability or item can still fill either row.
      if (immune) return;
      if (effect !== branch.move) throw UNRESOLVED_DRY;
      const support = !verifying && byAbility?.get(id);
      const rows = trainingRows({ ...hit, ...branch, real: branch.raw }, table(previous, support, hasEvent, item, id), reader, standing);
      if (!rows) throw UNRESOLVED_DRY;
      // We retain raw hits as well as Damage outcomes. A raw roll
      // already covering every start needs no extra support.
      const probe = row => verifying || !witness || !row.some(witness);
      const changed = hasEvent ? watchEvent(() =>
        trainingDamageEvents(hit.source, hit.target, effect, starts, new Set([...rows.values()].filter(probe).flat()), verifying, budget, compareHealth)) : null;
      if (hasEvent && !verifying && budget.reused > budget.probes) spare = forCached;
      for (const [value, row] of rows) {
        const all = new Set(row);
        if (changed) for (const n of row) for (const y of changed.get(n) || []) all.add(y);
        if (verifying) {
          // Check each projection separately. A witness for the item
          // need not cover this ability, even at the same stat.
          const covers = row => row && (covered(row) || (knockout
            ? Math.min(enough, Math.max(...all)) <= Math.max(...row)
            : [...all].every(n => row.has(n))));
          if (byAbility && !covers((byAbility.get(id) || byAbility.get('')).get(value))) {
            throw new Error('VERIFY_HIDDEN changed an ability damage answer');
          }
          if (item !== null && !covers(previous.get(value))) {
            throw new Error('VERIFY_HIDDEN changed a held item damage answer');
          }
          if (!covers(aggregate.get(value))) {
            throw new Error(`VERIFY_HIDDEN changed a stored stat row for ${participant.id} at ${battle.log.length}`);
          }
        } else {
          if (support) addAmounts(support, value, all);
          if (item !== null) addAmounts(amounts.get(item), value, all);
          if (!aggregate.has(value)) aggregate.set(value, all);
          else for (const n of all) aggregate.get(value).add(n);
        }
      }
    }, !ev && target.kn.known && (() => { if (!verifying && !hit.modifiedMove) budget = forMiss; }));
    if (!replay) return;
    const reserve = !ev && target.kn.known && !hit.modifiedMove && (size => {
      if (!canFit(size, 0, true)) budget = forTyped;
    });
    // A table that needs the other listener to be checked used to
    // exhaust this allowance before touching any item rows. Preserve
    // it for later hits that needed only the move type.
    const listener = length => {
      if (length > 1) spare ||= forDiscount;
      else if (budget === forTyped) budget = forListener;
    };
    const mode = { fixedCrit, source: (target.kn.known || fixedDamage) ? hit.source : null,
      moveStreak: prep.moveStreak ?? 5, canFit, reserve, listener };
    const ask = assign => {
      replay(assign, true, 1);
      if (mode.source) for (const [slot, id] of assign) {
        const start = freshVolatile(slot, id, mode);
        if (!start?.event) continue;
        for (let r = 0; r <= (start.maxRepeats || 0); r++) {
          replay(assign, true, 1, { ...start, repeats: r });
        }
      }
    };
    const alternatives = () => hiddenAlternatives(null, slots, ask, mode);
    const checked = hit.modifiedMove && recording(alternatives);
    if (checked && asksBench(checked.looked)) return;
    const choices = checked ? checked.out : alternatives();
    SAYH?.('choices', choices === false ? 'false' : 'ok', 'aggregate', aggregate.size, show());
    if (choices === false || !aggregate.size) return;
    if (seen) {
      // Check even the individual alternatives the lookup recorder
      // considered inert. Verification must not spend the proof budget.
      verifying = true;
      if (ev) checkingHidden++;
      hiddenSafe++;
      try {
        for (const [i, slot] of slots.entries()) {
          for (const id of slot.ids) {
            if (!id || seen[i].has(id)) continue;
            const assign = slots.map((sl, j) => [sl, i === j ? id : '']);
            try { verifyAlternatives(() => ask(assign)); }
            catch (error) {
              if (error !== UNRESOLVED_DRY) throw error;
              throw new Error(`VERIFY_HIDDEN could not read ${slot.rec.id}'s ${slot.kind} ${id}`);
            }
          }
        }
      } finally {
        hiddenSafe--;
        if (ev) checkingHidden--;
      }
    }
    if (fixedDamage) return reader.fixedDamage(hit, aggregate.get(null));
    const separate = !!spare || budget.skipped || budget === forStanding || budget === forDiscount || hit.modifiedMove;
    const held = amounts.size > 1 ? { amounts, slot: prep.slots[holder] } : null;
    const original = byAbility?.size > 1 ? { amounts: byAbility, slot: prep.slots[ability] } : null;
    return reader.damage(hit, [input], ([value]) => {
      if (!aggregate.has(value)) throw UNRESOLVED_DRY;
      return [...aggregate.get(value)];
    }, held, separate, original);
  }

  // Keep the original amount as well as every returned amount across
  // all possible starting HP displays. An event needing another random
  // draw or an unmodelled stat makes the entire reading unusable.
  function trainingDamageEvents(source, target, move, starts, amounts, verifying, budget, compareHealth) {
    const exhausted = () => {
      // A later table can still fit. Keep the shared reader's
      // independent HP links after an incomplete batch, too.
      budget.skipped = true;
      count('EV preparations over the probe budget');
      throw UNRESOLVED_DRY;
    };
    if (!verifying) {
      // A table that only fits after reusing cached answers must
      // not displace a later proof in the independent shared reader.
      const size = starts.length * amounts.size;
      if (size > budget.probes) exhausted();
      if (size > budget.probes - budget.reused) budget.skipped = true;
    }
    const changed = new Map();
    const undo = [];
    const fail = () => { throw UNRESOLVED_DRY; };
    // A handler need not read either HP field on every branch. Within
    // this assignment, amount and chance face, vary only inputs the
    // event actually used. A cached answer costs no new Damage event.
    // Keep the full preflight price and the shared reader's event cap.
    let chance, flipped, readsHP, readsMax, probing;
    let called = false, restore;
    const unwatchCalls = [];
    const query = (amount, max, hp, face, cache) => {
      const prior = hp > 0 && (cache.get(null) || cache.get(hp));
      if (!verifying) {
        if (!ev && prior) budget.reused++;
        else {
          if (!budget.probes) exhausted();
          if (ev && state.overBudget()) fail();
          budget.probes--;
        }
        if (budget.reused > budget.probes) budget.skipped = true;
      }
      if (prior) {
        count('EV Damage events reused');
        if (!VERIFY_ROWS && !verifying) return prior.flipped;
      }
      // Keep the ordinary HP cache and its probe charges exactly as
      // before. A separate negative key encodes all three orderings,
      // within one amount, assignment and chance face. The simulator
      // supplies both the answer and whether it asked for the chance.
      const key = compareHealth && hp > 0 && max > 0
        ? -14 + 9 * Math.sign(hp - max) + 3 * Math.sign(amount - hp) + Math.sign(amount - max) : null;
      const shared = key !== null && cache.get(key);
      if (shared && !prior && !verifying && !checkingHidden) {
        count('EV Damage events shared by HP order');
        // A verified row runs the full event instead, so it has
        // already paid its ordinary event charge.
        if (!VERIFY_ROWS) {
          if (ev) sharedHealthEvents++;
          if (!shared.readsMax) cache.set(shared.readsHP ? hp : null, shared);
          return shared.flipped;
        }
      }
      called = false;
      const before = eventsNow();
      readsHP = readsMax = false;
      chance = face;
      flipped = false;
      target.maxhp = target.baseMaxhp = max;
      target.hp = hp;
      let out;
      calculating++;
      probing = true;
      try { out = battle.runEvent('Damage', target, source, move, amount, true); }
      finally { probing = false; calculating--; }
      if (prior && (out !== prior.out || flipped !== prior.flipped)) throw new Error('VERIFY_ROWS changed an EV Damage event');
      if (!Number.isInteger(out) || out < 0 || target.hp !== hp || target.maxhp !== max || target.baseMaxhp !== max) fail();
      if (shared && (out !== shared.out || flipped !== shared.flipped || readsHP !== shared.readsHP ||
          readsMax !== shared.readsMax || called || eventsNow() - before !== 1)) {
        throw new Error('VERIFY_ROWS changed a Damage event at equal HP order');
      }
      if (key !== null && !called && out === amount && eventsNow() - before === 1) {
        cache.set(key, { out, flipped, readsHP, readsMax });
      }
      if (out !== amount) {
        if (!changed.has(amount)) changed.set(amount, new Set());
        changed.get(amount).add(out);
      }
      restore();
      if (!readsMax && hp > 0) cache.set(readsHP ? hp : null, { out, flipped });
      return flipped;
    };
    try {
      if (compareHealth) {
        for (const [obj, method] of [[target, 'useItem'], [battle, 'add']]) {
          const original = obj[method];
          unwatchCalls.push(override(obj, method, function (...args) {
            called = true;
            return original.apply(this, args);
          }));
        }
      }
      // Include the method watchers in each restore. Remove them
      // only after the final restore has handed the battle back.
      restore = snapshot(battle);
      watchTraining(undo, fail, fail, target);
      for (const key of ['hp', 'maxhp', 'baseMaxhp']) {
        const unwatch = watchProp(target, key, () => {
          if (!probing || livenessDepth) return;
          if (key === 'hp') readsHP = true;
          else readsMax = true;
        }, () => { if (probing) readsMax = true; });
        if (!unwatch) fail();
        undo.push(unwatch);
      }
      undo.push(override(battle, 'randomChance', () => {
        if (flipped) fail();
        flipped = true;
        return chance;
      }));
      for (const amount of amounts) {
        const no = new Map(), yes = new Map();
        for (const [max, hp] of starts) {
          if (query(amount, max, hp, false, no)) query(amount, max, hp, true, yes);
        }
      }
    } finally {
      for (const u of undo.reverse()) u();
      try { restore?.(); } finally { for (const stop of unwatchCalls) stop(); }
    }
    return changed;
  }

  // The main-series reader consumes the very same simulator rows as the
  // Stat Point reader. Watch stored stats directly, including reads from
  // callbacks. Each participant can supply one unknown stored stat.
  // Any further dependency leaves the entire question unanswered.
  function trainingRows(hit, collect = null, reader = training, standing = null) {
    const { source, target, move, clone, draws, real } = hit;
    const say = (...why) => { const w = globalThis.process?.env?.SAYG; if (w && `${source.name}>${target.name}:${move.name}:${battle.turn}` === w) process._rawDebug('[t]', ...why); };
    say('enter', JSON.stringify({ collect: !!collect, standing: !!standing, crit: hit.crit, draws, rollAt: hit.rollAt, modified: hit.modifiedMove, hp: target.hp, real, hidden: hiddenSlots.length, prep: prepLooked && { slots: prepLooked.trainingSlots?.map(s => s.kind + s.ids?.length), hits: prepLooked.hits, start: !!prepLooked.start } }));
    // A critical-hit draw can have the same size as a damage roll.
    // The simulator told us which draw came from randomizer. The
    // observed critical result is fixed on the dry move below.
    const face = draws.find(d => d.i === hit.rollAt && d.from === ROLLS && d.to === -1);
    // A proposed attack only asks which raw roll might fit the
    // requested loss. Even a hit that currently knocks the target
    // out or triggers Damage can guide a trial. It is never a proof.
    const fixedDamage = !face && !draws.length && !!move.damage && !!reader.fixedDamage;
    const knockout = !collect && !reader.outgoing && target.hp <= real;
    if ((!face && !fixedDamage) || (knockout && reader.proposing) || hit.blockedBySub || source === target ||
        move.isZ || move.isMax || move.noFaint ||
        (move.spreadHit && !reader.repeatHit) ||
        move.damageCallback || (move.damage && !fixedDamage) || move.ohko || move.onDamage) return;
    // At the first impact no earlier hit can have changed either
    // participant. Require the simulator to repeat the preparation
    // under every assignment and stop before the second impact.
    if (move.multihit && !reader.outgoing) {
      if (!training || reader.proposing || fixedDamage || source.transformed || move.hit !== 1 ||
          !Number.isInteger(move.multihit) || move.multihit !== battle.dex.moves.get(move.id).multihit ||
          move.onModifyMove || move.onModifyType || !prepLooked?.start ||
          prepLooked.hits !== 1 || prepLooked.spreads !== 1) return;
      if (!collect) return storedAlternatives({ ...hit, modifiedMove: true }, knockout);
    }
    // A changed type, category or power cannot be taken from the rebuilt
    // move. Rewind through the simulator's callbacks under every hidden
    // assignment. A power callback may take the known user's own inputs,
    // never an unknown set's type or power from its provisional IVs.
    if (!ev && !hit.modifiedMove && (move.onModifyMove || move.onModifyType ||
        (move.basePowerCallback && !getFnMeta(move.basePowerCallback).publicPower))) {
      const known = byPokemon.get(source).kn.known;
      if (collect || reader.proposing || fixedDamage || !prepLooked?.start || !prepLooked.trainingSlots?.length ||
          (!move.onModifyMove && !move.onModifyType) || source.transformed || (!known && !byPokemon.get(target).kn.known) ||
          (move.basePowerCallback && (!known || move.basePowerCallback.length !== 1))) return;
      return storedAlternatives({ ...hit, modifiedMove: true }, knockout);
    }
    const handlers = () => battle.findEventHandlers(target, 'Damage', source);
    if (!collect && hiddenSlots.length) {
      // A simple dry row starts at the prepared move and ends
      // before Damage. Use it only when neither boundary can vary.
      // Otherwise read a full table within each assignment.
      if (!prepLooked?.trainingSlots || prepLooked.hits !== 1) return;
      const { out, looked } = recording(handlers);
      const bears = (slots, names) => slots.some(slot => slot.ids.some(id => bearing(slot, id, names)));
      say('handlers', out.length, bears(prepLooked.trainingSlots, prepLooked.names), bears(liveSlots(), looked));
      if (reader.preparedPair && !fixedDamage && !byPokemon.get(source).kn.known && !byPokemon.get(target).kn.known &&
          prepLooked.start && prepLooked.slots.every(s => s.kind === 'ability')) {
        hit.tryPair = () => preparedPair({ ...hit, preparation: prepLooked }, prepLooked, reader);
      }
      if (out.length || bears(prepLooked.trainingSlots, prepLooked.names) || bears(liveSlots(), looked)) {
        if (hit.tryPair) return;
        // A variable power table spends the move preparation allowance,
        // leaving ordinary rows available for later hits on this holder.
        return storedAlternatives(move.basePowerCallback ? { ...hit, modifiedMove: true } : hit, knockout);
      }
      // A lookup made only inside getDamage can still distinguish
      // the assignments. Retry that unanswered row from preparation
      // so each assignment supplies a complete table of its own.
      if (!hit.tryPair && !reader.proposing && !fixedDamage && prepLooked.start &&
          byPokemon.get(source).kn.known !== byPokemon.get(target).kn.known) {
        hit.retry = () => storedAlternatives({ ...hit, modifiedMove: true }, knockout);
      }
    } else if (!collect && !reader.outgoing && handlers().length) return;
    const undo = [];
    let dependent = false;
    const inputs = [];
    let fixed = false;
    const uncertain = () => { dependent = true; };
    // Two rows with equal inputs to modifyDamage can share its roll
    // table as long as the changed stats enter only at calculateStat.
    // A read anywhere else (including an event nested inside it) stops
    // the sharing before using that row. No table outlives this hit.
    const cache = new Map();
    const stage = { itemsDiffer: true };
    const depth = battle.eventDepth;
    let share = true, calculatingStat = null, reused = false;
    const post = {
      get(base) {
        const row = cache.get(base);
        if (row?.length < ROLLS && !stage.witness?.(row.at(-1))) return;
        if (row) reused = true;
        return row;
      },
      set(base, row) { if (share) cache.set(base, row); },
    };
    const previous = rowRun;
    rowRun = { restore: null, depth: state.dry + 1 };
    try {
      for (const p of [source, target]) {
        const calc = p.calculateStat;
        undo.push(override(p, 'calculateStat', function (...args) {
          const prior = calculatingStat;
          calculatingStat = p;
          try { return calc.apply(this, args); } finally { calculatingStat = prior; }
        }));
      }
      watchTraining(undo, uncertain, (rec, stat) => {
        if (share && (stage.inModify || calculatingStat !== rec.pokemon || battle.eventDepth !== depth)) {
          share = false;
          cache.clear();
        }
        // Two stored inputs to the same hit can belong to one holder.
        // Freeze them after the control row. Equipment alternatives
        // and trial proposals still expect one stat per holder.
        for (const input of inputs) if (input.rec === rec && input.stat === stat) return;
        if (fixed || inputs.length === 2 || ((collect || reader.proposing) && inputs[0]?.rec === rec)) uncertain();
        else inputs.push({ rec, stat });
      }, null, standing);
      clone.willCrit = hit.crit;
      hit.hitData = carriedHitData(move, target);
      const rowAt = (patches, witness) => {
        stage.witness = witness;
        let n = 0, alternative = 0;
        reused = false;
        // The equipment check can repeat this row several times
        // inside guarded. Each repeat has its own roll table. It
        // must agree with the first answer and print the same lines,
        // but its draws do not belong to the first calculation.
        trainingRoll = roll => {
          if (!roll) uncertain();
          else if (inGuardedAgain) alternative++;
          else n++;
        };
        trainingRoll.checkAlternative = length => {
          if (alternative !== length) uncertain();
          else count('EV alternate damage rows checked');
          alternative = 0;
        };
        try {
          const row = dryRow(hit, patches, post, stage);
          if (dependent || n !== (reused ? 0 : row.length)) { say('row', dependent, n, reused, row.length); return null; }
          if (!reused && row.length < ROLLS) count('EV damage rolls saved', ROLLS - row.length);
          if ((reused || row.length < ROLLS) && VERIFY_ROWS) {
            n = 0;
            const replay = () => dryRow(hit, patches, new Map());
            const ref = ev ? verifyAlternatives(replay, 'EV row verification events') : replay();
            if (dependent || n !== ROLLS || row.some((value, i) => value !== ref[i]) ||
                (row.length < ROLLS && !stage.witness?.(row.at(-1)))) {
              throw new Error('VERIFY_ROWS changed a stored stat damage row');
            }
          }
          return row;
        } finally { trainingRoll = null; }
      };
      if (fixedDamage) {
        // With no roll, no stored stat and no other unresolved input,
        // ask getDamage for the amount. The prepared reader can still
        // supply several answers if the Damage event changes it.
        trainingRoll = uncertain;
        try {
          const row = dryRow(hit, [], new Map());
          if (!dependent && !inputs.length && Number.isInteger(real) && real > 0 && row.every(n => n === real)) {
            return collect ? collect(hit, [], () => row) : reader.fixedDamage(hit, new Set(row));
          }
          return;
        } finally { trainingRoll = null; }
      }
      const check = rowAt([]);
      if (!inputs.length || check?.[face.value] !== real) return;
      fixed = true;
      if (inputs.some(({ rec }) => rec.pokemon !== source && rec.pokemon !== target)) return;
      return (collect || reader.damage)(hit, inputs, (values, witness) => {
        const patches = inputs.map(({ rec, stat }, i) => ({ pokemon: rec.pokemon, stats: { [stat]: values[i] } }));
        return rowAt(patches, witness);
      });
    } finally {
      rowRun = previous;
      for (const restore of undo.reverse()) restore();
    }
  }

  // The ordinal of the draw a real hit's damage roll took, so the roll an
  // evidence path chose for it can be written back as a pin.
  let rollDraws = null;
  let subCall = null;
  let unprovedAt = Infinity;
  const origRandomizer = battle.randomizer;
  battle.randomizer = function (base) {
    if (rollDraws && !st.dry) rollDraws.push(st.draws);
    if (!trainingRoll) return origRandomizer.call(this, base);
    inRandomizer = true;
    try { return origRandomizer.call(this, base); } finally { inRandomizer = false; }
  };

  const origGetDamage = actions.getDamage;
  actions.getDamage = function (source, target, move, suppress) {
    if (state.dry || state.ended || critAwait || typeof move !== 'object' || !move || move.category === 'Status'
      || !byPokemon.has(source) || !byPokemon.has(target)) {
      return origGetDamage.call(this, source, target, move, suppress);
    }
    if (!training) sync();
    if (state.ended || critAwait) return origGetDamage.call(this, source, target, move, suppress);
    // What readied the move, up to its first damage calculation.
    if (prepLooked) {
      prepLooked.frozen = true;
      prepLooked.hits++;
    }
    hitPrep = prepLooked ? prepLooked.names : null;
    const clone = cloneMove(move);
    const pre = snapItems([source, target]);
    const hpBefore = new Map([[source, source.hp], [target, target.hp]]);
    const from = battle.log.length;
    subHit = null;
    subCall = null;
    const draws = [];
    rollDraws = draws;
    // Every die the real calculation throws, for the dry ones to throw alike.
    let real;
    let thrown;
    try {
      ({ value: real, thrown } = withDice(st, () => origGetDamage.call(this, source, target, move, suppress)));
    } finally {
      rollDraws = null;
    }
    if (typeof real !== 'number' || state.ended) return real;
    const crit = !!target.getMoveHitData(move).crit;
    const sub = target.volatiles.substitute;
    const blockedBySub = !!(sub && source !== target && !move.flags?.bypasssub && !move.infiltrates);
    if (training) {
      pendingHits.set(target, {
        source, target, move, clone, crit, real, items: pre, getDamage: origGetDamage, draws: thrown, blockedBySub, suppress,
        rollAt: draws.length === 1 ? draws[0] : null,
      });
      return real;
    }
    if (ev && (unknownInput || state.overBudget())) {
      pendingHits.delete(target);
      return real;
    }
    const Srec = byPokemon.get(source), Trec = byPokemon.get(target);
    if (Srec && Trec && Srec !== Trec) {
      Srec.hitPartners.add(Trec.id);
      Trec.hitPartners.add(Srec.id);
    }
    if (activeFocus && !blockedBySub && !activeFocus.has(Srec?.id) && !activeFocus.has(Trec?.id)) {
      hitOrdinal++;
      pendingHits.delete(target);
      return real;
    }
    const post = snapItems([source, target]);
    try {
      const nonCrit = crit && !blockedBySub ? cutoffNonCrit(target, from, battle.log.length) : null;
      let hit;
      if (nonCrit) {
        const probe = independent(() => guarded(() => {
          const undo = patchAll([...hpBefore].filter(([p, hp]) => p.hp !== hp).map(([pokemon, hp]) => ({ pokemon, hp })));
          restoreItems(pre);
          const c = cloneMove(clone);
          c.moveHitData = carriedHitData(move, target);
          c.willCrit = false;
          try {
            return damageRollOnly(() => origGetDamage.call(actions, source, target, c, true));
          } finally {
            undo();
          }
        }), null);
        if (typeof probe === 'number') {
          hit = independent(() => analyseHit(source, target, move, clone, false, probe, pre, origGetDamage, [], hpBefore, blockedBySub),
            { supported: false });
          hit.rollAt = null;
          hit.cutoff = nonCrit;
          critAwait = nonCrit;
        }
      }
      if (!hit) {
        hit = independent(() => analyseHit(source, target, move, clone, crit, real, pre, origGetDamage, thrown, hpBefore, blockedBySub),
          { supported: false });
        hit.rollAt = draws.length === 1 ? draws[0] : null;
        hit.realRoll = hit.rollAt !== null ? (thrown.find(d => d.i === hit.rollAt)?.value ?? null) : null;
      }
      if (ev) hit.suppress = suppress;
      if (prepLooked?.start && !blockedBySub) hit.prepAt = prepLooked;
      // A hit a Substitute takes moves no HP; the line after it says whether it
      // broke. Each supported hit on the same Substitute updates the remainders
      // it could still hold while nothing unhooked changed its HP.
      if (blockedBySub) {
        const T = byPokemon.get(target);
        lendHp(T, byPokemon.get(source));
        const hold = sub[STORED]?.hp;
        if (hold?.owner) lendHp(T, hold.owner);
        let track = subTracks.get(sub);
        const firstSeen = !track;
        if (!track) {
          if (!hold) note(`${named(T)}'s Substitute`, 'what it holds was not asked per candidate, so whether a hit broke it was not read');
          track = !!hold && sub.hp === hold.start
            ? { hold, holder: T, expectedHp: hold.start, pending: 0, steps: [], dims: new Set(), remByKey: null, ok: true }
            : { ok: false, pending: 0, steps: [] };
          subTracks.set(sub, track);
          if (track.ok) allSubTracks.push(track);
        } else if (track.ok && (track.holder !== T || track.pending !== 0 || sub.hp !== track.expectedHp)) {
          track.ok = false;
        }
        const fresh = firstSeen && track.ok;
        T.sub = sub;
        const multiOk = (!hold?.owner || hold.owner === T) && !hit.backUncertain;
        if (fresh) subHit = { source, target, move, sub, hold, hit: hit.supported ? hit : null };
        // A Substitute that held the hits before this one has one of the
        // remainders they left it at each of its holder's keys (`remByKey`).
        else if (track.ok && multiOk && hit.supported && track.remByKey) {
          subHit = { source, target, move, sub, hold, hit, rems: track.remByKey };
        }
        if (track.ok && hit.supported && (fresh || multiOk)) {
          hit.hold = hold;
          if (hit.A) lendHp(T, hit.A);
          track.expectedHp = Math.max(0, sub.hp - Math.max(0, Math.trunc(real)));
          track.pending = 1;
          subGates.set(target, { track, hit });
        } else {
          track.ok = false;
          if (battle.log.length <= prefix.cutoffAt) unprovedAt = Math.min(unprovedAt, battle.log.length);
          subGates.delete(target);
          if (hitKeys && !hit.supported && hitReading(hit)) subGates.set(target, { hit });
        }
      } else {
        pendingHits.set(target, hit);
      }
    } finally {
      restoreItems(post);
    }
    return real;
  };

  // A confusion self-hit rolls its damage outside `getDamage`.
  const origConfusion = actions.getConfusionDamage;
  actions.getConfusionDamage = function (pokemon, basePower) {
    const rec = byPokemon.get(pokemon);
    if (training || state.dry || state.ended || !rec || rec.kn.known) return origConfusion.call(this, pokemon, basePower);
    sync();
    const pre = snapItems([pokemon]);
    const draws = [];
    rollDraws = draws;
    let real;
    let thrown;
    try {
      ({ value: real, thrown } = withDice(st, () => origConfusion.call(this, pokemon, basePower)));
    } finally {
      rollDraws = null;
    }
    if (typeof real !== 'number' || state.ended) return real;
    const hit = readSelfHit(pokemon, basePower, real, pre, origConfusion);
    hit.rollAt = draws.length === 1 ? draws[0] : null;
    hit.realRoll = hit.rollAt !== null ? (thrown.find(d => d.i === hit.rollAt)?.value ?? null) : null;
    pendingHits.set(pokemon, hit);
    return real;
  };

  const draining = training && new WeakMap();
  const hitForResponse = training && new WeakMap();
  const origSpread = battle.spreadDamage;
  battle.spreadDamage = function (damage, targetArray, source, effect, instafaint) {
    // Showdown heals inside spreadDamage once per damaged target.
    // Remember each separate input before any of the callbacks run.
    if (training && !state.dry && !state.ended && effect?.drain && !effect.multihit && targetArray) {
      for (const [i, target] of targetArray.entries()) {
        const hit = target && pendingHits.get(target);
        if (!hit || hit.blockedBySub || hit.source !== source || hit.move !== effect || hit.real !== damage[i]) continue;
        draining.set(target, { source, effect, before: target.hp, start: battle.log.length });
      }
    }
    // When fitting successive HP lines, ask about each participant
    // before applying the spread hit. Its targets can interact during
    // Damage, so these rows only suggest edits for a fresh replay.
    if (training?.repeatHit && !state.dry && !state.ended && targetArray?.length > 1) {
      const start = battle.log.length;
      const edits = [];
      for (const [i, target] of targetArray.entries()) {
        const hit = target && pendingHits.get(target);
        if (!hit || hit.source !== source || hit.move !== effect || hit.real !== damage[i]) continue;
        pendingHits.delete(target);
        const apply = independent(() => trainingRows(hit), null);
        if (apply) edits.push(apply);
      }
      const result = origSpread.call(this, damage, targetArray, source, effect, instafaint);
      for (const apply of edits) apply(start, battle.log.length);
      return result;
    }
    if (training && !state.dry && targetArray?.length === 1) {
      const target = targetArray[0];
      const hit = pendingHits.get(target);
      if (hit && hit.source === source && hit.move === effect && hit.real === damage[0]) {
        if (prepLooked) prepLooked.spreads++;
        pendingHits.delete(target);
        const row = independent(() => trainingRows(hit), UNRESOLVED_DRY);
        const retry = hit.tryPair || (row === UNRESOLVED_DRY && hit.retry);
        const apply = row && row !== UNRESOLVED_DRY ? row : retry && independent(retry, null);
        const before = target.hp;
        const start = battle.log.length;
        const result = origSpread.call(this, damage, targetArray, source, effect, instafaint);
        if (!hit.blockedBySub && result[0] > 0 && result[0] === before - target.hp) {
          hitForResponse.set(effect, hitForResponse.has(effect) ? null : {
            source, rec: byPokemon.get(target), amount: result[0], start, end: battle.log.length,
          });
        }
        if (apply && (training.outgoing || result[0] === before - target.hp &&
            (target.hp ? result[0] === hit.real : before <= hit.real))) {
          apply(start, battle.log.length);
        }
        return result;
      }
    }
    if (!state.dry && !state.ended && targetArray) {
      if (prepLooked) prepLooked.spreads++;
      // Capture the complete list before the first HP change removes
      // its pending hit. Require known, exact, surviving targets with
      // the usual observed crit and one identified damage roll each.
      if (ev && prefix.verifiedAll && prepLooked?.spreads === 1 && effect?.spreadHit && prepLooked.hits > 1) {
        const batch = targetArray.filter(Boolean).map(t => pendingHits.get(t));
        if (batch.length === prepLooked.hits && batch.every(h =>
          h?.T?.kn.known && h.T.exact && h.move === effect && h.source === source && !h.cutoff &&
          !h.suppress && h.draws.length === 2 && h.draws[0].chance && h.draws[0].chanceNum === 1 &&
          h.draws[1].i === h.rollAt && h.real > 0 && h.real < h.target.hp)) prepLooked.batch = batch;
      }
      for (const [i, t] of targetArray.entries()) {
        if (!t || !byPokemon.has(t)) continue;
        // Liquid Ooze deals what the heal it replaced would have given.
        const oozed = effect?.id === 'liquidooze' ? healContext.get(t)?.effect : null;
        damageContext.set(t, { effect, source, raw: damage[i], oozed, items: snapItems([t]), startAt: battle.log.length, drawAt: st.draws });
      }
    }
    return origSpread.call(this, damage, targetArray, source, effect, instafaint);
  };
  if (training) {
    // Compare one public HP change against all hidden assignments.
    // The caller supplies the simulator callback and the inputs that
    // are allowed to vary. A single coin flip is harmless only when
    // both branches yield the same answer for every assignment.
    const readChange = (p, run, read, protect = null, pair = null) => {
      const undo = [];
      const start = battle.log.length;
      // A different number of lines or different actors is unresolved.
      // A different exact HP on the supplied side is a completed probe
      // incompatible with every hidden endpoint.
      const endpoint = () => {
        const shown = channelView(battle.log.slice(start), channel);
        if (!pair) return shown.length === 1 ? p.hp : null;
        if (shown.length !== 2 || !shown[0].line.startsWith(`|-damage|${pair.giver}|`) ||
            !shown[1].line.startsWith(`|-heal|${pair.user}|`)) return null;
        return shown[pair.known].line === pair.lines[pair.known].line ? p.hp : -1;
      };
      let dependent = false, chance, flipped;
      const uncertain = () => { dependent = true; };
      const ask = (max, hp, totals) => {
        if (!undo.length) {
          watchTraining(undo, uncertain, uncertain, p);
          undo.push(override(battle, 'randomChance', () => {
            if (flipped) uncertain();
            flipped = true;
            return chance;
          }));
          protect?.(undo, uncertain);
        }
        let drew = false;
        const probe = (face, total) => {
          chance = face;
          flipped = false;
          p.baseMaxhp = p.maxhp = max;
          p.hp = hp;
          calculating++;
          try { run(total); } finally { calculating--; }
          drew ||= flipped;
          if (dependent || p.maxhp !== max || p.baseMaxhp !== max) return null;
          return endpoint();
        };
        // One hidden-assignment check for all totals with the same
        // starting HP. Keep every line for the comparison, then hand
        // the simulator back its original state before the next total.
        const trial = (face, amounts = totals || [undefined]) => {
          const extra = [];
          const keep = (other, row) => {
            if (!other || !row || !other.every((r, i) => sameLines(r.lines, row[i].lines))) return false;
            for (const [i, r] of other.entries()) {
              if (r.value !== row[i].value) (extra[i] ??= new Set()).add(r.value);
            }
            return true;
          };
          const row = guarded(() => {
            const restore = amounts.length > 1 && snapshot(battle);
            const answers = [];
            for (const n of amounts) {
              if (answers.length) restore();
              const value = probe(face, n);
              if (value == null) return null;
              answers.push({ value, lines: battle.log.slice(start) });
            }
            return answers;
          }, [], keep);
          if (!row) return null;
          // The first endpoint must still reproduce the actual callback.
          const possible = row.map((r, i) => [r.value, ...extra[i] || []]);
          if (VERIFY_ROWS && amounts.length > 1) {
            for (const [j, n] of amounts.entries()) {
              const ref = trial(face, [n]);
              if (!ref || !sameAnswer(row[j], ref.row[0]) || !sameAnswer(possible[j], ref.possible[0])) {
                throw new Error('VERIFY_ROWS changed a recoil answer');
              }
            }
          }
          return { row, possible };
        };
        const answer = trial(false);
        if (!answer || drew && !sameAnswer(trial(true), answer) || dependent) return null;
        return totals ? answer.possible : answer.possible[0];
      };
      const previous = rowRun;
      let apply;
      try {
        rowRun = { restore: null, depth: state.dry + 1 };
        apply = independent(() => read(ask), null);
      } finally {
        rowRun = previous;
        for (const restore of undo.reverse()) restore();
      }
      return apply && (() => endpoint() === p.hp && apply());
    };

    const watchHit = (undo, uncertain, p, holder, move) => {
      const fields = holder ? [[p, 'lastDamage'], [holder, 'hurtThisTurn'], [holder, 'attackedBy']] : [];
      if (move) fields.push([move, 'totalDamage'], [move, 'hitTargets']);
      for (const [obj, key] of fields) {
        const restore = watchProp(obj, key, () => { if (calculating) uncertain(); });
        if (restore) undo.push(restore);
      }
    };

    // The damage total is public only through the victim's displays.
    // Require one matching call, one target and the ordinary move.
    const recoil = actions.applyRecoilDamage;
    actions.applyRecoilDamage = function (total, move, pokemon) {
      const run = () => recoil.call(this, total, move, pokemon);
      if (state.dry || state.ended || !move.recoil || move.multihit || move.spreadHit ||
          move.isZ || move.isMax || battle.activeMove !== move) return run();
      const hit = hitForResponse.get(move);
      const rec = byPokemon.get(pokemon);
      const base = battle.dex.moves.get(move.id);
      if (!rec || !hit?.rec || hit.source !== pokemon || hit.amount !== total || !base.exists ||
          !battle.log[battle.lastMoveLine]?.startsWith(`|move|${pokemon}|${base.name}|`) ||
          !sameAnswer(base.recoil, move.recoil)) return run();
      const apply = readChange(pokemon, dealt => recoil.call(this, dealt, move, pokemon),
        ask => training.recoil(rec, hit, total, ask));
      const result = run();
      apply?.();
      return result;
    };

    // Ask spreadDamage what it would hand heal for each possible loss,
    // then run that heal at the real call site under every compatible HP.
    // The dry loss must be exactly the one asked for, even on a knockout.
    const readDrain = (p, target, raw) => {
      const { effect: move, before, start } = draining.get(target);
      draining.delete(target);
      const rec = byPokemon.get(p), victim = byPokemon.get(target);
      const total = before - target.hp;
      const end = battle.log.length, last = view.findLast(e => e.at < end);
      if (!rec || !victim || !last || last.at < start || total <= 0 || total !== p.lastDamage ||
          move !== battle.activeMove || move.isZ || move.isMax ||
          !sameAnswer(move.drain, battle.dex.moves.get(move.id).drain) ||
          !battle.log[battle.lastMoveLine]?.startsWith(`|move|${p}|${move.name}|`)) return;
      const hit = { rec: victim, start: last.at, end };
      const amountFor = d => guarded(() => {
        const calls = [];
        const restore = override(battle, 'heal', (value, to, from, cause) => {
          calls.push(to === p && from === target && cause === 'drain' ? value : null);
        });
        try {
          if (feedDrain(p, target, move, d) === d && calls.length === 1) return calls[0];
        } finally { restore(); }
      });
      const amounts = new Map([[total, raw]]);
      const read = ask => training.drain(rec, hit, total, (max, hp, losses) => {
        for (const d of losses) if (!amounts.has(d)) {
          const amount = amountFor(d);
          if (!Number.isFinite(amount)) return null;
          amounts.set(d, amount);
        }
        return ask(max, hp, losses);
      });
      return readChange(p, d => heal.call(battle, amounts.get(d), p, target, 'drain'), read,
        (undo, uncertain) => watchHit(undo, uncertain, p, target, move));
    };

    // At a move's ordinary heal, replay the effects on just this
    // recipient. The same move may have already healed a teammate or
    // failed on one at full HP. Let Showdown compute and apply the heal.
    const heal = battle.heal;
    battle.heal = function (amount, p, source, move) {
      const run = () => heal.apply(this, arguments);
      if (!state.dry && !state.ended && move === 'drain' && p && draining.get(source)?.source === p) {
        const apply = readDrain(p, source, amount);
        const result = run();
        apply?.();
        return result;
      }
      if (state.dry || state.ended || !move?.heal || move.effectType !== 'Move' || move.category !== 'Status' ||
          !byPokemon.has(p) || !source || move !== battle.activeMove ||
          !sameAnswer(move.heal, battle.dex.moves.get(move.id).heal) ||
          !battle.log[battle.lastMoveLine]?.startsWith(`|move|${source}|${move.name}|`)) return run();
      const apply = readChange(p, () => {
        const copy = cloneMove(move);
        actions.runMoveEffects([undefined], [p], source, copy, copy);
      }, ask => training.residual(byPokemon.get(p), move, ask, false));
      const out = run();
      apply?.();
      return out;
    };

    // A visible announcement identifies the effect. Its source,
    // duration and counters can still be unknown.
    const watchState = (slot, undo, uncertain, known) => {
      for (const key of Reflect.ownKeys(slot)) {
        if (key === 'id' || key === 'target' || key === known) continue;
        const restore = watchProp(slot, key, () => { if (calculating) uncertain(); });
        if (restore) undo.push(restore);
      }
    };
    const preparations = new WeakMap();
    const counters = new WeakMap();
    const layers = new WeakMap();
    const announced = new WeakMap();
    const single = battle.singleEvent;
    battle.singleEvent = function (name, effect, slot, p, source, move, ...rest) {
      const run = () => single.apply(this, arguments);
      // A self-targeted Hit can spend HP or heal, including by weather.
      // The HP line names no cause. Require the public move, its
      // original callback and just one line from that callback.
      if (name === 'Hit' && !state.dry && !state.ended && effect === move && effect?.effectType === 'Move' &&
          p === source && byPokemon.has(p) && effect.target === 'self' && effect.category === 'Status' &&
          /\.(directDamage|heal)\(/.test(effect.onHit) && !/\.volatiles\b/.test(effect.onHit) &&
          battle.dex.moves.get(effect.id).onHit === effect.onHit &&
          battle.log[battle.lastMoveLine]?.startsWith(`|move|${p}|${effect.name}|${p}`)) {
        const apply = readChange(p, run, ask => training.residual(byPokemon.get(p), effect, ask, false));
        const out = run();
        apply?.();
        return out;
      }
      // A side condition may count layers. Require the simulator's
      // counter to agree with every announcement on this same side and
      // state object. Neither duration nor source is public this way.
      if ((name === 'SideStart' || name === 'SideRestart') && !state.dry && !state.ended &&
          effect?.effectType === 'Condition' && slot && p?.sideConditions?.[effect.id] === slot) {
        const start = battle.log.length;
        const prior = name === 'SideStart' ? 0 : layers.get(slot);
        const out = run();
        if (name === 'SideStart' && battle.log[start]?.startsWith(`|-sidestart|${p}|`) &&
            view.some(e => e.at === start && e.line === battle.log[start])) announced.set(slot, battle.log[start].split('|')[3]);
        const added = battle.log[start] === `|-sidestart|${p}|${effect.name}` ? 1 : 0;
        if (battle.log.length === start + added && slot.layers === prior + added) {
          layers.set(slot, slot.layers);
        } else layers.delete(slot);
        return out;
      }
      // A publicly announced status can start with one unconditional
      // constant write. Follow it only through consecutive verified turns.
      if (name === 'Start' && !state.dry && !state.ended && effect?.effectType === 'Status' && slot === p?.statusState &&
          effect.onResidual && effect.onStart) {
        const start = battle.log.length;
        const out = run();
        const init = /^onStart\([^)]*\)\s*\{\s*this\.effectState\.(\w+)\s*=\s*(\d+);(?![\s\S]*effectState)/;
        const [, key, value] = init.exec(String(effect.onStart)) || [];
        if (key && slot[key] === Number(value) && battle.log[start]?.startsWith(`|-status|${p}|${effect.id}`)) {
          counters.set(slot, { key, value: slot[key], turn: battle.turn });
        }
        return out;
      }
      // Showdown calls Eat with the item's own state before clearing
      // the slot. Require the public consumption and the same holder
      // and item. Only a single matching HP change can supply evidence.
      if (name === 'Eat' && !state.dry && !state.ended && effect?.effectType === 'Item' &&
          byPokemon.has(p) && slot === p.itemState && effect.id === ownReadItem(p)) {
        const rec = byPokemon.get(p);
        const [, command, actor, item, tag] = battle.log.at(-1)?.split('|') || [];
        if (command !== '-enditem' || tag !== '[eat]' || actor !== String(p) || item !== effect.name ||
            liveSlots().some(s => s.kind === 'item' && s.rec === rec)) return run();
        const apply = readChange(p, run, ask => training.residual(rec, effect, ask, false),
          (undo, uncertain) => watchState(slot, undo, uncertain));
        const out = run();
        apply?.();
        return out;
      }
      // A slot's Start and End callbacks can have different recipients.
      // Probe only a publicly identified move and newly written numeric
      // state, and require the actual state back at both ends.
      if (state.dry || state.ended || !slot?.isSlotCondition || !byPokemon.has(p) ||
          effect?.effectType !== 'Condition' || !effect.onEnd || slot.id !== effect.id ||
          slot !== p.side.slotConditions[p.position]?.[effect.id]) return run();
      const starting = name === 'Start';
      const prepared = preparations.get(slot);
      if (name === 'Residual' && prepared) {
        // A timing check can span several turns. A read of any
        // variable output on the way to End breaks this link.
        const undo = prepared.variable.map(key => watchProp(slot, key, () => {
          if (!state.dry) preparations.delete(slot);
        }));
        try { return run(); } finally { for (const restore of undo) restore?.(); }
      }
      const stable = value => value && Object.keys(value).every(key => value[key] === slot[key]);
      preparations.delete(slot);
      if (starting) {
        if (p !== source || slot.source !== p || move?.effectType !== 'Move' || toID(move.slotCondition) !== effect.id) return run();
      } else if (name !== 'End' || !prepared || slot.source !== prepared.rec.pokemon ||
          !stable(prepared.writes.get(prepared.own))) return run();
      const rec = byPokemon.get(p);
      const undo = [];
      let dependent = false;
      const uncertain = () => { dependent = true; };
      const start = battle.log.length;
      const extra = starting ? [] : [prepared.rec.pokemon];
      const ask = (max, hp, states) => {
        if (!undo.length) {
          watchTraining(undo, uncertain, uncertain, p);
          if (starting) {
            const restore = watchProp(p, 'hp', () => { if (calculating && !livenessDepth) uncertain(); });
            if (restore) undo.push(restore);
          }
        }
        const probe = writes => {
          p.baseMaxhp = p.maxhp = max;
          if (!starting) p.hp = hp;
          const trial = { ...slot, ...writes };
          // Only the known identities and the freshly computed
          // outputs may supply an answer. Don't assume a counter.
          for (const key of Object.keys(trial)) {
            if (['target', 'source', 'id'].includes(key) || writes && Object.hasOwn(writes, key)) continue;
            watchProp(trial, key, () => { if (calculating) uncertain(); });
          }
          calculating++;
          let ok;
          try { ok = single.call(this, name, effect, trial, p, source, move, ...rest); }
          finally { calculating--; }
          if (dependent || p.maxhp !== max || p.baseMaxhp !== max) return null;
          if (starting) {
            if (!ok || battle.log.length !== start || !Object.keys(slot).every(k => slot[k] === trial[k])) return null;
            const added = Object.fromEntries(Object.entries(trial).filter(([k]) => !Object.hasOwn(slot, k)));
            if (!Object.values(added).every(Number.isFinite)) return null;
            return added;
          }
          if (channelView(battle.log.slice(start), channel).length !== 1) return null;
          return { hp: p.hp, lines: battle.log.slice(start) };
        };
        // One dry question per starting HP. Ask about every compatible
        // earlier state, restoring the battle before each. Hidden
        // assignments must agree on every answer and every printed line.
        if (starting) return guarded(() => probe(), extra);
        const row = guarded(() => {
          const restore = states.length > 1 && snapshot(battle, extra);
          const answers = [];
          for (const writes of states) {
            if (answers.length) restore();
            const value = probe(writes);
            if (value == null) return null;
            answers.push(value);
          }
          return answers;
        }, extra);
        if (VERIFY_ROWS && row && states.length > 1) {
          for (const [i, writes] of states.entries()) {
            const reference = guarded(() => probe(writes), extra);
            if (!sameAnswer(row[i], reference)) throw new Error('VERIFY_ROWS changed a delayed heal');
          }
        }
        return row;
      };
      let result;
      try {
        result = independent(() => starting ? training.delayed.prepare(rec, move, ask) :
          training.delayed.finish(prepared, rec, ask), null);
      } finally { for (const restore of undo.reverse()) restore(); }
      const out = run();
      if (starting) {
        if (result && out && battle.log.length === start && stable(result.writes.get(result.own))) preparations.set(slot, result);
      } else if (result && channelView(battle.log.slice(start), channel).length === 1) result();
      return out;
    };
    // An announced side condition can identify an item or ability even
    // when it did nothing on entry. Test the actual callback at every
    // possible HP. One matching outcome keeps the entire assignment.
    const entryRows = [3200, 3200];
    function checkEntry(rec, handler, run) {
      const { effect, state: slot } = handler, p = rec.pokemon;
      if (!training.rejectEntry || rec.kn.known || !announced.has(slot) ||
          slot.target !== p.side || p.side.sideConditions[effect.id] !== slot ||
          p.species !== rec.startSpecies || moved(p) || changedItems.has(p)) return;
      const slots = liveSlots(true);
      const own = slots.filter(s => s.rec === rec);
      if (!own.length || own.length !== hiddenSlots.filter(s => s.rec === rec).length ||
          own.some(s => s.kind === 'ability' && !originalAbility(rec, s))) return;
      const start = battle.log.length;
      const tells = line => line === `|-activate|${p}|${announced.get(slot)}` ||
        line.startsWith(`|-damage|${p}|`) && line.split('|')[4] === '[from] ' + effect.name;
      // Only a later turn boundary confirms silence. Search from
      // the public entrance in case the effects ran in another order.
      const last = view.findLast(e => e.at < start && (e.line.startsWith('|turn|') ||
        e.line.startsWith('|swap|') || e.line.startsWith(`|switch|${p}|`) || e.line.startsWith(`|drag|${p}|`)));
      if (!last || !/^\|(switch|drag)\|/.test(last.line)) return;
      const next = view.find(e => e.at > last.at && e.at < prefix.cutoffAt &&
        (e.line.startsWith('|turn|') || e.line.startsWith('|swap|') || tells(e.line) ||
          e.line.startsWith(`|faint|${p}`)));
      if (!next) return;
      const shown = tells(next.line);
      if (shown ? next !== view.find(e => e.at >= start) : !next.line.startsWith('|turn|')) return;
      const budget = Number(shown);
      if (!entryRows[budget]) return;
      const starts = training.attackerHP(rec);
      if (!starts?.length) return;
      const undo = [], results = new Map();
      const uncertain = () => { throw UNRESOLVED_DRY; };
      const keyOf = assign => assign.map(([, id]) => id).join('|');
      let drew, face;
      const ask = () => {
        // withHidden resets the shared snapshot between assignments.
        rowRun = { restore: null, depth: state.dry + 1 };
        for (const { hp, maxhp } of starts) {
          for (face of [false, true]) {
            if (!entryRows[budget]) uncertain();
            entryRows[budget]--;
            drew = false;
            const activated = guarded(() => {
              p.baseMaxhp = p.maxhp = maxhp;
              p.hp = hp;
              calculating++;
              try { run(); } finally { calculating--; }
              return channelView(battle.log.slice(start), channel).some(e => tells(e.line));
            });
            if (activated === shown) return false;
            if (!drew) break;
          }
        }
        return true;
      };
      try {
        watchTraining(undo, uncertain, uncertain, p);
        undo.push(override(battle, 'randomChance', () => {
          if (drew) uncertain();
          drew = true;
          return face;
        }));
        watchState(slot, undo, uncertain, layers.has(slot) && layers.get(slot) === slot.layers ? 'layers' : undefined);
        checkingEntry = true;
        const alts = hiddenAlternatives(ask, slots, (assign, fn) => {
          results.set(keyOf(assign), withHidden(assign, fn));
        });
        if (!alts) return;
        const cuts = [];
        for (const candidate of own) {
          const index = slots.indexOf(candidate);
          const asked = new Set(alts.map(a => a[index][1]));
          const kept = new Set(alts.filter(a => results.get(keyOf(a)) !== true).map(a => a[index][1]));
          const rejected = candidate.ids.filter(id => !kept.has(asked.has(id) ? id : ''));
          if (rejected.includes(toID(p.set[candidate.kind]))) return;
          if (rejected.length) cuts.push([candidate, rejected]);
        }
        return () => {
          if (shown ? battle.log[next.at] !== next.line : battle.log.length !== start) return;
          for (const args of cuts) training.rejectEntry(...args);
        };
      } finally {
        checkingEntry = false;
        for (const restore of undo.reverse()) restore();
      }
    }
    const resolve = battle.resolvePriority;
    battle.resolvePriority = function (h, callbackName) {
      const handler = resolve.call(this, h, callbackName);
      const { effect, effectHolder, callback } = handler;
      const afterMove = callbackName === 'onAfterMoveSecondarySelf' && effect?.effectType === 'Item';
      const hit = callbackName === 'onDamagingHit';
      const other = (callbackName === 'onSwitchIn' || hit) && ['Item', 'Ability'].includes(effect?.effectType);
      const weather = callbackName === 'onWeather' && effect?.effectType === 'Weather' && effectHolder === battle.field;
      const terrain = callbackName === 'onResidual' && effect?.effectType === 'Terrain';
      const condition = effect?.effectType === 'Condition' &&
        (callbackName === 'onResidual' || callbackName === 'onSwitchIn' || callbackName === 'onEntryHazard');
      if (state.dry || state.ended || typeof callback !== 'function' ||
          !weather && !terrain && !condition && ((!other && !afterMove && callbackName !== 'onResidual') ||
            !['Item', 'Ability', 'Status'].includes(effect?.effectType) || !byPokemon.has(effectHolder))) return handler;
      const status = effect.effectType === 'Status';
      handler.callback = function (...args) {
        const run = () => callback.apply(this, args);
        // A public status can identify the handler, but it doesn't
        // supply a hidden counter or any other history-dependent state.
        if (state.dry || state.ended) return run();
        const holder = other ? effectHolder : undefined;
        if (hit && (!Number.isInteger(args[0]) || args[1] !== holder)) return run();
        // A rounded loss can supply several values to DamagingHit. Require
        // one direct hit and replay the response for all of them, as for recoil.
        const owner = hit && byPokemon.get(holder);
        let loss;
        if (hit && !(owner.exact && owner.kn.known)) {
          const [amount, , source, move] = args;
          loss = hitForResponse.get(move);
          if (!loss || loss.rec !== owner || loss.source !== source || move !== battle.activeMove ||
              move.multihit || move.spreadHit || loss.amount !== amount) return run();
        }
        const rec = holder ? training.recipient(holder, hit && !loss ? args[0] : undefined) : byPokemon.get(args[0]);
        if (!rec) return run();
        const p = rec.pokemon;
        if (holder) {
          if (hit ? args[2] !== p : args[0] !== holder) return run();
          if (liveSlots().some(s => s.rec.pokemon === holder && s.kind === effect.effectType.toLowerCase())) return run();
        }
        const counter = status && counters.get(handler.state);
        if (counter) counters.delete(handler.state);
        if (holder) {
          // checked above
        } else if (weather) {
          if (handler.state !== battle.field.weatherState || handler.state.id !== effect.id) return run();
        } else if (terrain) {
          // A field effect dispatches once per active recipient.
          if (effectHolder !== p || handler.state !== battle.field.terrainState || handler.state.id !== effect.id) return run();
        } else if (condition) {
          // A side condition on entry can be dispatched with the
          // incoming Pokémon as the holder. Require the actual state
          // from this Pokémon or its side, never just a matching id.
          const owner = handler.state?.target;
          const holderState = owner === p ? p.volatiles : owner === p.side ? p.side.sideConditions : null;
          if (!holderState || handler.state !== holderState[effect.id] ||
              effectHolder !== owner && effectHolder !== p) return run();
        } else if (p !== effectHolder) return run();
        else if (status) {
          if (p.status !== effect.id || handler.state !== p.statusState || p.statusState.target !== p ||
              counter && (counter.turn !== battle.turn || p.statusState[counter.key] !== counter.value) ||
              Reflect.ownKeys(p.statusState).some(k => !['id', 'target', 'effectOrder', 'source', counter?.key].includes(k))) return run();
        } else if (liveSlots().some(s => s.rec === rec && s.kind === effect.effectType.toLowerCase())) return run();
        const entry = condition && (callbackName === 'onSwitchIn' || callbackName === 'onEntryHazard') &&
          independent(() => checkEntry(rec, handler, run), null);
        // A residual can take HP from one slot and return it to
        // another. Both actors must be public, with one on the
        // supplied side. Require the exact line on that side in each
        // trial. Its counterpart can then distinguish hidden maxima.
        if (condition && callbackName === 'onResidual' && handler.state.sourceSlot) {
          const user = battle.getAtSlot(handler.state.sourceSlot), other = byPokemon.get(user);
          const known = rec.exact && rec.kn.known ? 0 : other?.exact && other.kn.known ? 1 : null;
          const visible = training.trialView || view;
          const i = visible.findIndex(e => e.at >= battle.log.length);
          const [loss, gain] = visible.slice(i, i + 2), fields = loss?.line.split('|');
          if (other && other.side !== rec.side && known != null && fields?.[1] === '-damage' && fields[2] === String(p) &&
              fields[4] === '[from] ' + effect.name && fields[5] === '[of] ' + user &&
              gain?.line.startsWith(`|-heal|${user}|`) && gain.line.endsWith('|[silent]')) {
            const hidden = known ? rec : other, pair = { user, giver: p, known, lines: [loss, gain] };
            const apply = readChange(hidden.pokemon, run,
              ask => training.residual(hidden, effect, ask, false, { transfer: pair }),
              (undo, uncertain) => watchState(handler.state, undo, uncertain, 'sourceSlot'), pair);
            const out = run();
            apply?.();
            return out;
          }
        }
        // Do not carry a private counter from one callback into the next.
        // Every dry row and hidden assignment must write the same value.
        let next;
        const trial = loss ? dealt => callback.call(this, dealt, ...args.slice(1)) : counter ? () => {
          run();
          const value = handler.state[counter.key];
          next ??= value;
          if (!Number.isFinite(value) || next !== value) next = NaN;
        } : run;
        const read = loss ? ask => training.contact(rec, loss, args[0], ask, effect) :
          ask => training.residual(rec, effect, ask, afterMove, { counter, holder });
        const apply = readChange(p, trial, read, (undo, uncertain) => {
          if (holder) watchState(handler.state, undo, uncertain);
          // Even an exact loss on one target need not give the total.
          if (afterMove || hit) watchHit(undo, uncertain, p, loss && holder, args[hit ? 3 : 2]);
          // Only proposed teams may assume the trial's condition state.
          if (!training.trialHistory && (status || weather || terrain || condition)) {
            const count = condition && layers.get(handler.state);
            watchState(handler.state, undo, uncertain, count && count === handler.state.layers ? 'layers' : counter?.key);
          }
        });
        const out = run();
        if (entry) entry();
        if (apply?.() && counter && Number.isFinite(next) && next === handler.state[counter.key]) {
          counters.set(handler.state, { key: counter.key, value: next, turn: battle.turn + 1 });
        }
        return out;
      };
      return handler;
    };
    if (!training.proposing) {
      watchBest();
      recs.forEach(watchCopy);
    }
    return training;
  }

  // What the simulator hands `applyRecoilDamage`: everything the move dealt,
  // over every hit and every target, or inside a Substitute's `onTryPrimaryHit`
  // what that fresh Substitute took (`subHit`).
  let recoilCall = null;
  // The same, kept past the call for the drain the Substitute heals next.
  const origRecoil = actions.applyRecoilDamage;
  actions.applyRecoilDamage = function (damageDealt, move, pokemon) {
    if (state.dry || state.ended) return origRecoil.call(this, damageDealt, move, pokemon);
    const was = recoilCall;
    if (battle.effect?.id === 'substitute') {
      const sub = subHit && subHit.source === pokemon && subHit.move === move ? subHit : null;
      subHit = null;
      recoilCall = sub ? {
        pokemon,
        move,
        total: damageDealt,
        sub: { ...sub, effect: battle.effect, broke: sub.target.volatiles.substitute !== sub.sub || sub.sub.hp <= 0 },
      } : null;
      subCall = recoilCall;
    } else {
      recoilCall = { pokemon, move, total: damageDealt, sub: null };
    }
    try {
      return origRecoil.call(this, damageDealt, move, pokemon);
    } finally {
      recoilCall = was;
    }
  };

  // A move's effects running right now, so an HP change one of them makes can
  // be run again for each candidate (`framesChange`).
  const origEffects = actions.runMoveEffects;
  actions.runMoveEffects = function (damage, targets, source, move, moveData, isSecondary, isSelf) {
    if (state.dry || state.ended) return origEffects.call(this, damage, targets, source, move, moveData, isSecondary, isSelf);
    const frame = {
      kind: 'effects',
      effect: move,
      holder: source,
      args: [damage.slice(), targets.slice(), source, move, moveData, isSecondary, isSelf],
      fn: origEffects,
      // Run again for one target only, when the Pokemon asked about is one.
      call(args, only) {
        let [dealt, hit] = args;
        const at = only ? hit.indexOf(only) : -1;
        if (at >= 0) [dealt, hit] = [[dealt[at]], [only]];
        return origEffects.call(actions, dealt.slice(), hit.slice(), ...args.slice(2));
      },
    };
    return framed(frame, () => origEffects.call(this, damage, targets, source, move, moveData, isSecondary, isSelf));
  };

  /**
   * The code running right now, innermost last, kept only in the real run: a
   * queued action ('action'), a move's effects ('effects'), a handler an event
   * applies ('handler'), and an effect's own handler that a direct
   * `singleEvent` runs ('event'). A frame is `{ kind, effect, state, holder,
   * event, args, relay, fn, rerun }`: `effect`, `state` and `event` are the
   * effect, effect state and event it was entered with (`state` null for an
   * action or a move's effects), `holder` the Pokemon, side or field whose
   * effect it is, `args` what `fn` was handed, and `relay` the relay value it
   * was handed, where its event had one. `rerun({ relay, only })` runs `fn`
   * again as it was entered, on a copy of `args`: `relay` in place of the relay
   * value, and for a move's effects `only` that one of its targets. It hands
   * back what `fn` returned, pushes no frame, and is called only inside
   * `guarded`.
   */
  const snapForme = p => ({
    species: p.species, baseSpecies: p.baseSpecies, details: p.details,
    types: p.types.slice(), formeRegression: p.formeRegression, ability: ownReadAbility(p),
  });
  const restoreForme = (p, f) => {
    p.species = f.species;
    p.baseSpecies = f.baseSpecies;
    p.details = f.details;
    p.types = f.types.slice();
    p.formeRegression = f.formeRegression;
    ownReads++;
    try { p.ability = f.ability; } finally { ownReads--; }
  };
  const frames = [];
  function framed(frame, run) {
    const holder = byPokemon.has(frame.holder) ? frame.holder : null;
    const entered = {
      effect: battle.effect, state: battle.effectState, event: battle.event ? { ...battle.event } : battle.event, depth: battle.eventDepth,
      queue: frame.kind === 'action' ? battle.queue.list.slice() : null,
      stateSnap: battle.effectState && isPlain(battle.effectState) ? keep(battle.effectState, 2) : null,
      holder,
      forme: holder ? snapForme(holder) : null,
    };
    const ran = frame.kind === 'handler' || frame.kind === 'event';
    frame.state = ran ? entered.state : null;
    frame.event = entered.event;
    if (ran && frame.args.length === 4) frame.relay = frame.args[0];
    frame.rerun = (opts = {}) => rerunFrame(frame, entered, opts);
    // Every die the code throws, so a run again throws them alike: Trace
    // takes the target it took. Asked while the code still runs, the dice
    // thrown so far.
    const own = !st.trace;
    if (own) st.trace = [];
    const trace = st.trace;
    const start = trace.length;
    entered.dice = () => trace.slice(start);
    frames.push(frame);
    try {
      return run();
    } finally {
      const thrown = trace.slice(start);
      entered.dice = () => thrown;
      if (own) st.trace = null;
      frames.splice(frames.lastIndexOf(frame), 1);
    }
  }

  /**
   * The dice the real run is about to throw, for a dry run that goes past
   * where the real one stands - a handler sort read before the handlers it
   * sorts have run, Trace's target among them: a copy of the generator from
   * where it is, each draw taking the pin the rebuild set at its ordinal. Null
   * under a forced rule, which no copy can follow.
   */
  function ahead() {
    if (st.rules?.length || typeof battle.prng?.clone !== 'function') return null;
    const copy = battle.prng.clone();
    let next = st.draws;
    return (from, to, d, off) => {
      const value = copy.random(from, to);
      const pinned = st.pins?.get(next++);
      return pinned !== undefined && pinned >= off && pinned < off + d ? pinned : value;
    };
  }

  function rerunFrame(frame, entered, { relay, only } = {}) {
    const saved = [battle.effect, battle.effectState, battle.event, battle.eventDepth];
    const args = frame.args.slice();
    if (relay !== undefined && 'relay' in frame) args[0] = relay;
    // What the code can change that no snapshot holds: the move in flight,
    // what it was handed, and the effect state it was entered with.
    const held = [...new Set([battle.activeMove, entered.state, ...frame.args])]
      .filter(x => x && typeof x === 'object' && !Object.isFrozen(x) && (isPlain(x) || x.effectType === 'Move'))
      .map(x => keep(x, 2));
    // A whole action can run past the HP change under study and
    // cure teammates the ordinary field snapshot does not cover.
    if (entered.queue) for (const side of battle.sides) {
      for (const p of side.pokemon) if (!side.active.includes(p)) held.push(keep(p, 3, POKEMON_SHALLOW));
    }
    const formeNow = entered.holder ? snapForme(entered.holder) : null;
    if (entered.holder) {
      // Under an ability asked in place of the rebuild's (`withHidden`), the
      // frame runs again with it: the forme it was entered in, that ability
      // kept. Entered with another, that assignment cannot answer the question.
      const assigned = hiddenInForce.filter(h => h.p === entered.holder);
      const asked = assigned.findLast(h => h.key === 'ability');
      if ((asked && toID(entered.forme.ability) !== toID(asked.was))
        || assigned.some(h => frame.effect?.effectType === (h.key === 'item' ? 'Item' : 'Ability') && h.id !== frame.effect.id)) taint();
      restoreForme(entered.holder, asked ? { ...entered.forme, ability: asked.id } : entered.forme);
    }
    if (entered.stateSnap) putBack(entered.stateSnap);
    battle.effect = entered.effect;
    battle.effectState = entered.state;
    battle.event = entered.event ? { ...entered.event } : entered.event;
    battle.eventDepth = entered.depth;
    // An action run again starts from the queue it started from: a switch-in
    // takes the other switch-ins queued behind it off the queue before it
    // sorts them.
    if (entered.queue) battle.queue.list.splice(0, battle.queue.list.length, ...entered.queue);
    const dry = st.dry;
    if (dry) st.dry = { roll: dry.roll, draws: entered.dice().map(d => ({ ...d, used: false })), ahead: ahead() };
    try {
      return frame.call ? frame.call(args, only) : frame.fn.apply(battle, args);
    } finally {
      st.dry = dry;
      [battle.effect, battle.effectState, battle.event, battle.eventDepth] = saved;
      if (formeNow) restoreForme(entered.holder, formeNow);
      for (const k of held) putBack(k);
    }
  }

  /**
   * Where `confusion`'s `onBeforeMove` printed `|-activate|...|confusion` right
   * before `prefix.cutoffAt` without self-hitting in the scaffold, and the
   * replay shows `|-damage|...|[from] confusion` at the cutoff instead: ask the
   * handler dry for the self-hit it would have made and read it ahead.
   */
  function cutoffConfusion(effect, pokemon, fn, args, from) {
    const rec = pokemon && byPokemon.get(pokemon);
    if (!rec || rec.kn.known) return;
    sync();
    if (state.ended) return;
    const actEntry = view.find(e => e.at >= from && e.at < battle.log.length && /^\|-activate\|[^|]+\|confusion(\||$)/.test(e.line));
    if (!actEntry || actEntry.at >= prefix.cutoffAt) return;
    const next = view.find(e => e.at > actEntry.at);
    if (next && next.at !== prefix.cutoffAt) return;
    const confHp = line => (/^\|-damage\|[^|]+\|[^|]+\|\[from\] confusion(\||$)/.test(String(line || '')) ? hpLine(line) : null);
    const ident = String(actEntry.line.split('|')[2] || '');
    const who = `${identSide(ident)}:${identName(ident)}`;
    let want = confHp(prefix.observedLine);
    let surv = false;
    if (!want && survivor(prefix.observedLine) === who) {
      want = confHp(prefix.observedAfter[0]);
      surv = true;
    }
    if (!want || `${want.side}:${want.name}` !== who) return;
    const pre = snapItems([pokemon]);
    const beforeHp = pokemon.hp;
    const probed = independent(() => guarded(() => {
      let got = null;
      const offConf = override(actions, 'getConfusionDamage', function (p, bp) {
        const d = origConfusion.call(this, p, bp);
        if (p === pokemon && typeof d === 'number') got = { bp, d, effect: null };
        return d;
      });
      const offDmg = override(battle, 'damage', function (d, target, source, eff) {
        if (got && target === pokemon) got.effect = typeof eff === 'string' ? battle.dex.conditions.getByID(eff) : eff;
        return d;
      });
      try {
        if (pokemon.volatiles.confusion) pokemon.volatiles.confusion.time++;
        battle.effect = effect;
        battle.effectState = pokemon.volatiles.confusion;
        withRoll(0, () => fn.apply(battle, args));
      } finally {
        offDmg();
        offConf();
      }
      return got;
    }), null);
    if (!probed?.effect) return;
    const hit = readSelfHit(pokemon, probed.bp, probed.d, pre, origConfusion);
    hit.rollAt = null;
    rec.moved = (rec.moved || 0) + 1;
    if (!rec.chain) initChain(rec);
    for (const c of rec.pending.splice(0)) apply(rec, c, null);
    const change = (hit.supported && independent(() => {
      const dmg = cutoffDamageEvent(pokemon, pokemon, probed.effect, Math.max(1, probed.d), pre, beforeHp);
      if (dmg === null) return null;
      const ctx = { effect: probed.effect, source: pokemon, items: pre, dice: [], lines: null, before: beforeHp, shown: surv ? null : [] };
      return moveChange(rec, hit, dmg, ctx);
    }, null)) || band('down', hit.what);
    change.turn = battle.turn;
    change.logAt = battle.log.length;
    change.ordinal = changeOrdinal++;
    rec.pending.push(change);
    observe(want, want.token, next ? next.at : battle.log.length, true, surv);
    state.ended = true;
  }

  // An ability handler that checks `.maxhp` - on `EmergencyExit` (Emergency
  // Exit, Wimp Out), on `AfterMoveSecondary` (Berserk, Anger Shell), or on
  // `Residual` (Schooling, Shields Down, Zen Mode) - fires or not on the
  // Pokemon's HP (and, for the first two, the HP it entered the step on). Asked
  // of the simulator's own handler, dry, after the preceding display is
  // settled, once per candidate's max HP and HP.
  const MAXHP_CHECK = /\.maxhp\b/;
  const checksMaxHp = (fn) => {
    if (typeof fn !== 'function') return false;
    let v = MAXHP_HANDLERS.get(fn);
    if (v === undefined) { v = MAXHP_CHECK_RE.test(String(fn)); MAXHP_HANDLERS.set(fn, v); }
    return v;
  };
  function runThresholdGate(tag, target, name, hasOrig, runDry, runReal, source = null, originalHp) {
    const rec = target && typeof target === 'object' ? byPokemon.get(target) : null;
    if (!rec || rec.exact || !rec.moved || rec.thresholdMarks?.[tag] === rec.moved) return runReal();
    if (activeFocus && !rec.kn.known && !activeFocus.has(rec.id)) return runReal();
    sync();
    if (state.ended || awaited || critAwait || !rec.chain) return runReal();
    if (liveSlots().some(slot => slot.rec === rec && slot.kind === 'ability')) return runReal();
    for (const c of rec.pending.splice(0)) apply(rec, c, null);
    // A hit can enter history only when its display is read, in the next
    // action. Ask about the HP that entered this action, never that hit's.
    const action = hasOrig && frames.findLast(frame => frame.kind === 'action');
    const steps = hasOrig ? rec.history.filter(e => !e.change.same && e.change.ordinal >= action?.firstChange) : null;
    if (hasOrig && !steps.length) return runReal();
    // The simulator can snapshot HP after a contact penalty or supply
    // a damage total for a move that only set HP. Neither establishes
    // the link to the HP that entered this action.
    if (tag === 'EmergencyExit' && (steps[0].change.hpBefore !== originalHp ||
      source && source !== target && !steps[0].change.hitsOn)) return runReal();
    (rec.thresholdMarks ||= {})[tag] = rec.moved;
    const logAt = battle.log.length;
    const thrKeyPrefix = `thr|${logAt}|${tag}|${name}|${rec.id}|`;
    const runProbeRaw = (M, orig, h) => {
      const lines = independent(() => guarded(() => {
        const beforeBase = target.baseMaxhp;
        const undo = patchAll([{ pokemon: target, maxhp: M, hp: h }]);
        const from = battle.log.length;
        try {
          runDry(M, orig, h);
          if (target.baseMaxhp !== M) return null;
          return shownLines(battle.log.slice(from));
        } finally {
          undo();
          target.baseMaxhp = beforeBase;
        }
      }), null);
      return lines ? { fired: lines.length > 0, line: lines[0] || null } : null;
    };
    const probe = (M, orig, h) => {
      if (checkingHidden) return runProbeRaw(M, orig, h);
      const key = `${thrKeyPrefix}${M}|${orig}|${h}`;
      if (cache.has(key)) {
        const cached = cache.get(key);
        if (VERIFY_ROWS) {
          const fresh = runProbeRaw(M, orig, h);
          if ((cached?.fired ?? null) !== (fresh?.fired ?? null) || (cached?.line ?? null) !== (fresh?.line ?? null)) {
            throw new Error(`VERIFY_ROWS threshold cache mismatch at ${key}`);
          }
        }
        return cached;
      }
      const val = runProbeRaw(M, orig, h);
      if (!hiddenTaint) cache.set(key, val);
      return val;
    };
    // Whether the handler fires is asked of it, dry, at each candidate's own
    // max HP and HP, and the HP it entered the step on: these handlers are
    // thresholds today, but a search that assumed so would remove spreads the
    // day one is not. A max HP at which the handler does not run, or runs the
    // same at no HP and at full HP, says nothing.
    const askKey = (M, orig, h) => (M < 4096 && orig < 4096 && h < 4096 ? (M * 4096 + orig) * 4096 + h : `${M}|${orig}|${h}`);
    const asked = new Map();
    const fires = (M, orig, h) => {
      const key = askKey(M, orig, h);
      if (!asked.has(key)) {
        const res = probe(M, orig, h);
        asked.set(key, res ? res.fired : null);
      }
      return asked.get(key);
    };
    const modelled = new Map();
    let sampleLine = null;
    const checkM = (M) => {
      if (modelled.has(M)) return;
      const p1 = probe(M, M, 1);
      const pM = probe(M, M, M);
      const p0 = probe(M, M, 0);
      modelled.set(M, !!p1 && !!pM && !!p0 && (hasOrig ? p1.fired : p1.fired !== pM.fired));
      sampleLine ||= p1?.line || pM?.line || null;
    };
    const chainGroups = rec.chain instanceof KeyChain && rec.chain.groups ? rec.chain.groups : null;
    let groupOrigs = null;
    const origsOf = new Map();
    sameStart(() => {
      if (chainGroups) {
        for (const g of chainGroups) checkM(maxHp(rec, g.hp));
      } else {
        for (const k of rec.chain.keys()) checkM(maxHp(rec, KEY_HP[k]));
      }
      // The HP each candidate entered the step on, where one step's values say
      // it; over several hits of one single-target multi-hit move with nothing
      // else moving the target's HP in between, `lostSince` gives the entry HP.
      if (hasOrig) {
        let multiPre = null;
        if (steps.length > 1 && !!battle.activeMove?.multihit && !battle.activeMove.smartTarget
          && source && source !== target
          && (tag === 'AfterMoveSecondary' || (tag === 'EmergencyExit' && target !== battle.activePokemon))) {
          const src = byPokemon.get(source);
          const moveHits = src?.moveHits?.move === battle.activeMove ? src.moveHits.all : null;
          if (moveHits?.length >= 2 && moveHits.every(x => x.victim === rec)
            && moveHits.reduce((t, x) => t + (x.dealt || 0), 0) === (battle.activeMove.totalDamage || 0)) {
            multiPre = lostSince(rec, moveHits.map(x => x.change));
          }
        }
        const preMap = steps.length === 1 ? steps[0].pre : multiPre;
        const dedupArr = new Map();
        const dedupOrigs = (arr) => {
          if (!arr || !arr.length) return null;
          let u = dedupArr.get(arr);
          if (u === undefined) {
            u = arr.length === 1 ? arr : [...new Set(arr)];
            dedupArr.set(arr, u);
          }
          return u;
        };
        if (chainGroups && steps.length === 1 && preMap instanceof KeyChain && preMap.groups) {
          const preId = preMap.id;
          const byGrp = new Array(chainGroups.length);
          let allLinked = true;
          for (let gi = 0; gi < chainGroups.length; gi++) {
            let node = chainGroups[gi];
            while (node && node.parentChainId !== preId) node = node.parent;
            if (!node || !node.parent) { allLinked = false; break; }
            byGrp[gi] = dedupOrigs(node.parent.val);
          }
          if (allLinked) groupOrigs = byGrp;
        }
        if (!groupOrigs) {
          for (const k of rec.chain.keys()) origsOf.set(k, preMap ? dedupOrigs(preMap.get(k)) : null);
        }
      }
      // Every candidate is asked before the handler runs for real.
      if (!hasOrig && chainGroups) {
        for (const g of chainGroups) {
          const M = maxHp(rec, g.hp);
          if (!modelled.get(M)) continue;
          for (const h of g.val) fires(M, M, h);
        }
      } else if (groupOrigs) {
        for (let gi = 0; gi < chainGroups.length; gi++) {
          const g = chainGroups[gi];
          const M = maxHp(rec, g.hp);
          if (!modelled.get(M)) continue;
          const origs = groupOrigs[gi];
          if (!origs) continue;
          for (const h of g.val) for (const orig of origs) fires(M, orig, h);
        }
      } else {
        for (const [k, hs] of rec.chain) {
          const M = maxHp(rec, KEY_HP[k]);
          if (!modelled.get(M)) continue;
          const origs = hasOrig ? origsOf.get(k) : [M];
          for (const h of origs ? hs : []) for (const orig of origs) fires(M, orig, h);
        }
      }
    });
    const from = battle.log.length;
    const out = runReal();
    if (![...modelled.values()].some(Boolean)) return out;
    const printed = view.find(e => e.at >= from && e.at < battle.log.length);
    const replayRest = [prefix.observedLine, ...prefix.observedAfter].filter(Boolean);
    let replayFired = null;
    let atCutThr = false;
    if (printed) {
      if (printed.at < prefix.cutoffAt) replayFired = true;
      else if (printed.at === prefix.cutoffAt && prefix.observedLine && !/^\|(win|tie|-message)\|/.test(prefix.observedLine)) {
        const printedLine = battleLines([printed.line])[0];
        if (printedLine && !replayRest.includes(printedLine)) {
          replayFired = false;
          atCutThr = true;
        }
      }
    } else {
      const next = view.find(e => e.at >= from);
      const expected = sampleLine ? battleLines([sampleLine])[0] : null;
      if (prefix.cutoffAt === Infinity) replayFired = false;
      else if (next && next.at < prefix.cutoffAt && (!expected || !replayRest.includes(expected)
        || view.some(e => e.at >= from && e.at < prefix.cutoffAt && /^\|(move|switch|drag|cant|upkeep|turn)(\||$)/.test(e.line)))) {
        replayFired = false;
      } else if ((!next || next.at === prefix.cutoffAt) && expected && prefix.observedLine === expected) {
        replayFired = true;
        atCutThr = true;
      }
    }
    if (replayFired === null || (!replayFired && !sampleLine)) return out;
    // Check whether the gate actually rejects any surviving candidate, and
    // whether its filter depends only on `(M, h)` (so `KeyChain` grouping stays
    // intact instead of forcing a per-key 35,937-entry fallback).
    const origPassMemo = new Map();
    const origsAllow = (M, origs, h) => {
      let byH = origPassMemo.get(origs);
      if (!byH) { byH = new Map(); origPassMemo.set(origs, byH); }
      const hk = M * HP_BITS + h;
      let ok = byH.get(hk);
      if (ok === undefined) {
        ok = false;
        for (let oi = 0; oi < origs.length; oi++) {
          const f = asked.get(askKey(M, origs[oi], h));
          if (f === undefined || f === null || f === replayFired) { ok = true; break; }
        }
        byH.set(hk, ok);
      }
      return ok;
    };
    let anyRejected = false;
    let mOnly = true;
    const byMH = new Map();
    const recordMH = (M, h, ok) => {
      if (!ok) anyRejected = true;
      if (!mOnly) return;
      const mh = M * HP_BITS + h;
      const prev = byMH.get(mh);
      if (prev === undefined) byMH.set(mh, ok);
      else if (prev !== ok) mOnly = false;
    };
    if (!hasOrig && chainGroups) {
      for (const g of chainGroups) {
        const M = maxHp(rec, g.hp);
        if (!modelled.get(M)) { for (const h of g.val) recordMH(M, h, true); continue; }
        for (const h of g.val) {
          const f = asked.get(askKey(M, M, h));
          recordMH(M, h, f === undefined || f === null || f === replayFired);
        }
      }
    } else if (groupOrigs) {
      for (let gi = 0; gi < chainGroups.length; gi++) {
        const g = chainGroups[gi];
        const M = maxHp(rec, g.hp);
        const origs = modelled.get(M) ? groupOrigs[gi] : null;
        if (!origs) { for (const h of g.val) recordMH(M, h, true); continue; }
        for (const h of g.val) recordMH(M, h, origsAllow(M, origs, h));
      }
    } else {
      for (const [k, hs] of rec.chain) {
        const M = maxHp(rec, KEY_HP[k]);
        const origs = modelled.get(M) ? (hasOrig ? origsOf.get(k) : null) : null;
        if (hasOrig && !origs) { for (const h of hs) recordMH(M, h, true); continue; }
        if (!modelled.get(M)) { for (const h of hs) recordMH(M, h, true); continue; }
        for (const h of hs) {
          const ok = hasOrig ? origsAllow(M, origs, h) : (() => {
            const f = asked.get(askKey(M, M, h));
            return f === undefined || f === null || f === replayFired;
          })();
          recordMH(M, h, ok);
        }
      }
    }
    let gate;
    const what = `${name} ${replayFired ? 'fired' : 'did not fire'} on ${named(rec)}`;
    if (hasOrig && traceable) noTrace('threshold origin');
    if (!anyRejected) {
      gate = { same: true, gate: true, final: true, turn: battle.turn, what };
    } else if (mOnly) {
      const allowSet = new Set();
      for (const [mh, ok] of byMH) if (ok) allowSet.add(mh);
      gate = { same: true, gate: true, final: true, allowSet, turn: battle.turn, what };
    } else {
      if (groupOrigs) {
        for (let gi = 0; gi < chainGroups.length; gi++) {
          const origs = groupOrigs[gi];
          const ks = chainGroups[gi].keys;
          for (let j = 0; j < ks.length; j++) origsOf.set(ks[j], origs);
        }
      }
      gate = {
        same: true,
        gate: true,
        final: true,
        perKey: true,
        turn: battle.turn,
        what,
        allow(M, h, k) {
          if (!modelled.get(M)) return true;
          const origs = origsOf.get(k);
          return !origs || origsAllow(M, origs, h);
        },
      };
    }
    apply(rec, gate, null);
    if (atCutThr) state.ended = true;
    return out;
  }

  const callsHeal = (fn) => {
    if (typeof fn !== 'function') return false;
    let v = HEAL_CALL_HANDLERS.get(fn);
    if (v === undefined) { v = HEAL_CALL_RE.test(String(fn)); HEAL_CALL_HANDLERS.set(fn, v); }
    return v;
  };
  const statReadHandlers = new Map();
  const readsStats = (fn) => {
    if (!statReadHandlers.has(fn)) statReadHandlers.set(fn, /\b(getStat|calculateStat)\b/.test(String(fn)));
    return statReadHandlers.get(fn);
  };
  let statStartOrdinal = 0;
  function runResidualHealGate(effect, fn, args, runFramed) {
    const target = args[0];
    const rec = target && typeof target === 'object' ? byPokemon.get(target) : null;
    if (!rec || rec.exact || !rec.chain || !target.hp || state.dry || state.ended) return runFramed();
    if (activeFocus && !rec.kn.known && !activeFocus.has(rec.id)) return runFramed();
    if (lenient && prefix.hpOnly.size) return runFramed();
    if (couldBeDisguised(target)
      || (effect?.effectType === 'Item' && liveSlots().some(s => s.rec === rec && s.kind === 'item'))
      || (effect?.effectType === 'Ability' && liveSlots().some(s => s.rec === rec && s.kind === 'ability'))) return runFramed();
    sync();
    if (state.ended || awaited || critAwait || !rec.chain) return runFramed();
    const targetIdent = String(target);
    const pendBefore = rec.pending.length;
    const hpBefore = target.hp;
    const M0 = target.maxhp;
    const from = battle.log.length;
    const out = runFramed();
    if (state.ended || M0 <= 1) return out;
    const printed = view.find(e => e.at >= from && e.at < battle.log.length && /^\|-heal\|/.test(e.line) && e.line.split('|')[2] === targetIdent);
    const checkNoHeal = !printed && hpBefore === M0;
    const checkCutHeal = !!printed && printed.at === prefix.cutoffAt && hpBefore < M0;
    if (!checkNoHeal && !checkCutHeal) return out;
    let alreadyFull = false;
    if (checkNoHeal && !rec.pending.length) {
      let hi = rec.history.length - 1;
      while (hi >= 0 && rec.history[hi].change.same && rec.history[hi].token == null) hi--;
      if (hi < 0) alreadyFull = true;
      else if (rec.history[hi].token != null) {
        const tok = rec.history[hi].token;
        alreadyFull = rec.hpTable.every(M => {
          const b = interval(rec, M, tok);
          return b && b[0] === M && b[1] === M;
        });
      }
      if (alreadyFull && prefix.cutoffAt === Infinity) return out;
    }
    const probe = independent(() => natureMemo(`resheal|${from}|${effect?.id || ''}|${rec.id}|${M0}${passKey}`, () => {
      const dry = (h) => guarded(() => {
        const undo = patchAll([{ pokemon: target, maxhp: M0, hp: h }]);
        let thrown = false;
        const chance = battle.randomChance;
        const random = battle.random;
        const offChance = override(battle, 'randomChance', function (...a) { thrown = true; return chance.apply(this, a); });
        const offRandom = override(battle, 'random', function (...a) { thrown = true; return random.apply(this, a); });
        const at = battle.log.length;
        try {
          fn.apply(battle, args);
          const lines = battleLines(shownLines(battle.log.slice(at)));
          return { healLine: lines.find(l => l.startsWith('|-heal|') && l.split('|')[2] === targetIdent) || null, thrown };
        } finally {
          offRandom();
          offChance();
          undo();
        }
      });
      const atFull = dry(M0);
      const atSub = dry(M0 - 1);
      const atOne = dry(1);
      if (atFull.thrown || atSub.thrown || atOne.thrown) return null;
      if (atFull.healLine || !atSub.healLine || !atOne.healLine) return null;
      return { sampleLine: atSub.healLine };
    }), null);
    if (!probe) return out;
    const replayRest = [prefix.observedLine, ...prefix.observedAfter].filter(Boolean);
    // At a divergence a missing status line can also change the text
    // of a later heal. Do not infer full HP from the heal's absence
    // if the replay still shows it for this recipient. A positive
    // match below continues to require the same status and source.
    const mayHeal = replayRest.some(line => line.startsWith(`|-heal|${targetIdent}|`));
    let wantFull = null;
    let atCut = false;
    if (!printed) {
      const next = view.find(e => e.at >= from);
      if (prefix.cutoffAt === Infinity) wantFull = true;
      else if (next && next.at < prefix.cutoffAt && (!mayHeal
        || view.some(e => e.at >= from && e.at < prefix.cutoffAt && /^\|(upkeep|turn|move|switch|drag|cant)(\||$)/.test(e.line)))) {
        wantFull = true;
      } else if ((!next || next.at === prefix.cutoffAt) && prefix.observedLine && sameButHp(probe.sampleLine, prefix.observedLine)) {
        wantFull = false;
        atCut = true;
      }
    } else {
      const printedLine = battleLines([printed.line])[0];
      if (prefix.observedLine && !/^\|(win|tie|-message)\|/.test(prefix.observedLine)
        && printedLine && !mayHeal) {
        wantFull = true;
        atCut = true;
      }
    }
    if (wantFull === null || (wantFull && alreadyFull && !atCut)) return out;
    if (!printed) {
      sync();
      if (state.ended || !rec.chain) return out;
      for (const c of rec.pending.splice(0)) apply(rec, c, null);
    } else {
      // `printed` is at `prefix.cutoffAt` and did not occur in the replay;
      // discard the scaffold's heal change pushed by `runFramed()` and gate
      // the pre-heal chain.
      for (const c of rec.pending.splice(0, pendBefore)) apply(rec, c, null);
      rec.pending.length = 0;
    }
    apply(rec, {
      same: true,
      gate: true,
      final: true,
      turn: battle.turn,
      what: `${effect.name} ${wantFull ? 'did not heal' : 'healed'} ${named(rec)}`,
      allow: (M, h) => (wantFull ? h === M : h > 0 && h < M),
    }, null);
    if (atCut) state.ended = true;
    return out;
  }

  // Every handler an event applies is built by `resolvePriority`: `runEvent`
  // calls it, and `fieldEvent` hands it to `singleEvent` as its callback.
  const origResolve = battle.resolvePriority;
  battle.resolvePriority = function (h, callbackName) {
    const handler = origResolve.call(this, h, callbackName);
    const fn = handler.callback;
    if (state.dry || state.ended || typeof fn !== 'function') return handler;
    const { effect, effectHolder } = handler;
    const secondaryHp = callbackName === 'onAfterMoveSecondary' && effect?.effectType === 'Ability' && checksMaxHp(fn);
    const residualHp = callbackName === 'onResidual' && effect?.effectType === 'Ability' && checksMaxHp(fn);
    const residualHeal = callbackName === 'onResidual' && !residualHp && callsHeal(fn);
    const statStart = callbackName === 'onSwitchIn' && effect?.effectType === 'Ability' && readsStats(fn);
    handler.callback = function (...args) {
      if (state.dry || state.ended) return fn.apply(this, args);
      const runFramed = () => framed({ kind: 'handler', effect, holder: effectHolder, args, fn }, () => fn.apply(this, args));
      if (statStart && effectHolder && byPokemon.has(effectHolder)) {
        return observeStatStart(effect, effectHolder, effect.onSwitchIn ? 'SwitchIn' : 'Start', runFramed);
      }
      if (secondaryHp) {
        const [target, source, move] = args;
        if (target === effectHolder && source && source !== effectHolder && effectHolder.hp && move?.totalDamage
          && !move.smartTarget && (move.multihit || effectHolder.attackedBy?.at(-1)?.damage > 0)) {
          return runThresholdGate('AfterMoveSecondary', effectHolder, effect.name, true, (_M, orig, cur) => {
            const dealt = Math.max(0, orig - cur);
            const atk = effectHolder.attackedBy?.at(-1);
            const prevDmg = atk ? atk.damage : undefined;
            if (atk) atk.damage = dealt;
            const dryMove = move ? cloneMove(move) : move;
            if (dryMove) dryMove.totalDamage = dealt;
            try {
              battle.singleEvent('AfterMoveSecondary', effect, effectHolder.abilityState, effectHolder, source, dryMove);
            } finally {
              if (atk) atk.damage = prevDmg;
            }
          }, runFramed, source);
        }
      }
      if (residualHp && args[0] === effectHolder) {
        return runThresholdGate('Residual', effectHolder, effect.name, false, () => {
          battle.singleEvent('Residual', effect, effectHolder.abilityState, effectHolder);
        }, runFramed);
      }
      if (residualHeal) return runResidualHealGate(effect, fn, args, runFramed);
      const from = effect?.id === 'confusion' && callbackName === 'onBeforeMove' ? battle.log.length : -1;
      const out = runFramed();
      if (from >= 0 && out !== false && !state.ended) cutoffConfusion(effect, effectHolder, fn, args, from);
      return out;
    };
    return handler;
  };
  // A direct `singleEvent` runs the effect's own handler.
  const origSingleEvent = battle.singleEvent;
  battle.singleEvent = function (eventid, effect, effectState, target, source, sourceEffect, relayVar, customCallback) {
    const fn = customCallback === undefined && effect ? effect[`on${eventid}`] : undefined;
    if (state.dry || state.ended || typeof fn !== 'function') return origSingleEvent.apply(this, arguments);
    const statStart = eventid === 'Start' && effect?.effectType === 'Ability' && readsStats(fn) && target && byPokemon.has(target);
    return origSingleEvent.call(this, eventid, effect, effectState, target, source, sourceEffect, relayVar, function (...args) {
      if (state.dry || state.ended) return fn.apply(this, args);
      const frame = { kind: 'event', effect, holder: target, args, fn };
      const run = () => fn.apply(this, args);
      return statStart ? observeStatStart(effect, target, eventid, () => framed(frame, run)) : framed(frame, run);
    });
  };
  const origRunAction = battle.runAction;
  battle.runAction = function (action) {
    if (state.dry || state.ended) return origRunAction.call(this, action);
    return framed({ kind: 'action', firstChange: changeOrdinal, effect: null, holder: action.pokemon || null,
      args: [action], fn: origRunAction }, () => origRunAction.call(this, action));
  };

  // A move's HP cost - Substitute's quarter, Belly Drum's half - goes through
  // `directDamage`, which floors what it is handed and runs no `Damage` event.
  const origDirect = battle.directDamage;
  battle.directDamage = function (damage, target, source, effect) {
    if (!state.dry && !state.ended) {
      let t = target;
      let s = source;
      let e = effect;
      if (this.event) { t ||= this.event.target; s ||= this.event.source; e ||= this.effect; }
      if (t && byPokemon.has(t)) damageContext.set(t, { effect: e, source: s, raw: damage, direct: true, items: snapItems([t]) });
    }
    return origDirect.call(this, damage, target, source, effect);
  };

  const origHeal = battle.heal;
  battle.heal = function (damage, target, source, effect) {
    if (!state.dry && !state.ended) {
      let t = target;
      let s = source;
      let e = effect;
      if (this.event) { t ||= this.event.target; s ||= this.event.source; e ||= this.effect; }
      if (t && byPokemon.has(t)) {
        // The state of the effect healing, when it has a maker: a Wish's, with
        // the number it stored.
        const made = this.effectState?.source;
        const wisher = made ? { pokemon: made, stored: this.effectState[STORED]?.hp ?? null, unresolved: this.effectState[STORED_UNRESOLVED] } : null;
        const ctx = { raw: damage, source: s, effect: e, wisher };
        healContext.set(t, ctx);
        const healed = origHeal.call(this, damage, target, source, effect);
        if (!healed && healContext.get(t) === ctx) healContext.delete(t);
        return healed;
      }
    }
    return origHeal.call(this, damage, target, source, effect);
  };

  for (const rec of recs) {
    const p = rec.pokemon;
    const damage = p.damage;
    const heal = p.heal;
    const sethp = p.sethp;
    override(p, 'damage', function (d, source, effect) {
      const before = this.hp;
      const out = damage.call(this, d, source, effect);
      // `dealt` is what it took off, no more than the HP it had.
      if (!state.dry && !state.ended) onChange(rec, 'damage', { d, source, effect, dealt: out, before });
      return out;
    });
    override(p, 'heal', function (d, source, effect) {
      const before = this.hp;
      const out = heal.call(this, d, source, effect);
      if (!state.dry && !state.ended && this.hp !== before) onChange(rec, 'heal', { d, source, effect, before });
      return out;
    });
    override(p, 'sethp', function (d) {
      const before = this.hp;
      const out = sethp.call(this, d);
      if (!state.dry && !state.ended && this.hp !== before) onChange(rec, 'sethp', { d, before });
      return out;
    });
  }

  // A held item that acts on `Update` - a Sitrus or pinch Berry - fires or not
  // on the HP the Pokemon is on right then. The simulator is asked, for each
  // max HP the Pokemon could have, up to which HP its item would fire: the
  // item's own `onUpdate`, dry. The condition only grows truer as HP falls, so
  // a bisection finds the edge. Whether the item really fired then keeps only
  // the HP that agrees - checked where the HP last moved, before the berry's
  // own heal is applied.
  const itemProbe = (rec, M, h) => guarded(() => {
    const p = rec.pokemon;
    const undo = patchAll([{ pokemon: p, maxhp: M, hp: h }]);
    const held = ownReadItem(p);
    const from = battle.log.length;
    try {
      battle.singleEvent('Update', p.getItem(), p.itemState, p);
      return ownReadItem(p) !== held ? (shownLines(battle.log.slice(from))[0] || '') : null;
    } finally {
      undo();
    }
  });
  const fireEdge = (rec, M, near = 0) => {
    const p1 = itemProbe(rec, M, 1);
    if (p1 === null) return { edge: 0, line: null };
    if (itemProbe(rec, M, M) !== null) return { edge: M, line: p1 };
    let lo = 1;
    let hi = M;
    // Consecutive max HP values often have adjacent thresholds. Use the
    // previous one as the first pivot only. Every bound, including both
    // neighbours of the final edge, still comes from this item's Update.
    for (let i = 0; i < 3 && near > lo && near < hi; i++) {
      if (itemProbe(rec, M, near) !== null) { lo = near; near++; }
      else { hi = near; near--; }
    }
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (itemProbe(rec, M, mid) !== null) lo = mid; else hi = mid; }
    return { edge: lo, line: p1 };
  };
  // The dice a real `Damage` event throws - Focus Band's - per Pokemon, for
  // every dry re-run of it to throw alike, and the lines it printed: where in
  // the log, and as the observing channel shows them.
  const damageDice = new Map();
  const damageLines = new Map();
  let updateBatch = null;
  function settleUpdateGate({ rec, gate, name, ate, from, to, sampleLine }, batchTo) {
    const expected = sampleLine ? battleLines([sampleLine])[0] : null;
    const replayRest = [prefix.observedLine, ...prefix.observedAfter].filter(Boolean);
    if (ate) {
      const printed = view.find(e => e.at >= from && e.at < to && (!expected || battleLines([e.line])[0] === expected));
      if (printed && printed.at < prefix.cutoffAt) gate.fired = true;
      else if (printed && printed.at === prefix.cutoffAt && prefix.observedLine && !/^\|(win|tie|-message)\|/.test(prefix.observedLine)
        && expected && !replayRest.includes(expected)) {
        gate.fired = false;
      }
    } else {
      const divergedInBatch = view.some(e => e.at >= from && e.at < batchTo && e.at >= prefix.cutoffAt);
      const afterBatch = view.find(e => e.at >= batchTo);
      const nextFrom = view.find(e => e.at >= from);
      if (!divergedInBatch && (prefix.cutoffAt === Infinity || (afterBatch && afterBatch.at < prefix.cutoffAt))) {
        gate.fired = false;
      } else if (expected && prefix.observedLine === expected
        && ((!divergedInBatch && (!afterBatch || afterBatch.at === prefix.cutoffAt))
          || (!view.some(e => e.at >= from && e.at < to && e.at >= prefix.cutoffAt) && (!nextFrom || nextFrom.at === prefix.cutoffAt)))) {
        gate.fired = true;
        state.ended = true;
      }
    }
    const idx = rec.pending.indexOf(gate);
    if (gate.fired !== null) {
      gate.final = true;
      gate.what = `${name} ${gate.fired ? 'fired' : 'did not fire'} on ${named(rec)}`;
      if (idx >= 0) {
        if (!rec.chain) initChain(rec);
        for (const c of rec.pending.splice(0, idx + 1)) apply(rec, c, null);
      }
    } else if (idx >= 0) {
      rec.pending.splice(idx, 1);
    }
  }
  const origEachEvent = battle.eachEvent;
  battle.eachEvent = function (eventid, ...rest) {
    if (eventid !== 'Update' || state.dry || state.ended || updateBatch) return origEachEvent.call(this, eventid, ...rest);
    const batch = [];
    updateBatch = batch;
    try {
      return origEachEvent.call(this, eventid, ...rest);
    } finally {
      updateBatch = null;
      const batchTo = battle.log.length;
      for (const item of batch) settleUpdateGate(item, batchTo);
    }
  };
  const origUpdate = battle.runEvent;
  battle.runEvent = function (eventid, target, ...rest) {
    const rec = eventid === 'Update' && !state.dry && !state.ended ? byPokemon.get(target) : null;
    const targetItem = rec ? ownReadItem(target) : '';
    if (!rec || rec.exact || !rec.moved || rec.checked === rec.moved || !targetItem || !target.getItem().onUpdate) {
      return origUpdate.call(this, eventid, target, ...rest);
    }
    if (activeFocus && !rec.kn.known && !activeFocus.has(rec.id)) return origUpdate.call(this, eventid, target, ...rest);
    const itemHidden = liveSlots().some(slot => slot.rec === rec && slot.kind === 'item');
    const hiddenKey = itemHidden ? `${rec.moved}|${targetItem}` : null;
    if (itemHidden && rec.checkedHidden === hiddenKey) return origUpdate.call(this, eventid, target, ...rest);
    sync();
    if (state.ended || awaited || critAwait) return origUpdate.call(this, eventid, target, ...rest);
    const edgeAt = `${battle.log.length}|${ownReadItem(target)}`;
    // The edge is found between 1 HP and the whole bar. A Pokemon knocked out
    // is on neither side of it: what its item does at no HP is asked as well.
    const probes = independent(() => sameStart(() => {
      const edge = new Map();
      const out = new Map();
      let sampleLine = null;
      let near = 0;
      for (const k of rec.chain ? rec.chain.keys() : rec.knKeys) {
        const M = maxHp(rec, KEY_HP[k]);
        if (edge.has(M)) continue;
        const found = memo(`edge|${edgeAt}|${rec.id}|${M}`, () => {
          const value = fireEdge(rec, M, near);
          if (VERIFY_ROWS && near && !sameAnswer(value, fireEdge(rec, M))) {
            throw new Error(`VERIFY_ROWS item threshold differs at ${rec.id}, max HP ${M}`);
          }
          return value;
        });
        if (!hiddenSlots.length) near = found.edge;
        edge.set(M, found.edge);
        sampleLine ||= found.line;
        out.set(M, memo(`edge0|${edgeAt}|${rec.id}|${M}`, () => itemProbe(rec, M, 0) !== null));
      }
      return { edge, out, sampleLine };
    }), null);
    if (!probes) {
      if (itemHidden) rec.checkedHidden = hiddenKey;
      return origUpdate.call(this, eventid, target, ...rest);
    }
    const { edge, out, sampleLine } = probes;
    // An edge of 0 or of the whole bar says nothing about HP.
    if ([...edge].every(([M, t]) => t === 0 || t === M)) return origUpdate.call(this, eventid, target, ...rest);
    rec.checked = rec.moved;
    const name = target.getItem().name;
    const gate = { same: true, gate: true, turn: battle.turn, what: `${name} on ${named(rec)}`, fired: null };
    gate.allow = (M, h) => gate.fired === null || !edge.has(M) || (h > 0 ? h <= edge.get(M) : out.get(M)) === gate.fired;
    if (!rec.chain) initChain(rec);
    rec.pending.push(gate);
    const held = ownReadItem(target);
    const from = battle.log.length;
    try {
      return origUpdate.call(this, eventid, target, ...rest);
    } finally {
      const entry = { rec, gate, name, ate: ownReadItem(target) !== held, from, to: battle.log.length, sampleLine };
      if (updateBatch) updateBatch.push(entry);
      else settleUpdateGate(entry, battle.log.length);
    }
  };
  const origExit = battle.runEvent;
  battle.runEvent = function (eventid, target, source, sourceEffect, originalHp, ...rest) {
    const ability = eventid === 'EmergencyExit' && !state.dry && !state.ended && target && typeof target === 'object' ? target.getAbility() : null;
    if (!ability?.onEmergencyExit) return origExit.call(this, eventid, target, source, sourceEffect, originalHp, ...rest);
    return runThresholdGate('EmergencyExit', target, ability.name, true, (_M, orig) => {
      origExit.call(battle, 'EmergencyExit', target, source, sourceEffect, orig, ...rest);
    }, () => origExit.call(this, eventid, target, source, sourceEffect, originalHp, ...rest), source, originalHp);
  };
  const runEventBefore = battle.runEvent;
  battle.runEvent = function (eventid, target, ...rest) {
    if (eventid !== 'Damage' || state.dry || state.ended || !byPokemon.has(target)) return runEventBefore.call(this, eventid, target, ...rest);
    const from = battle.log.length;
    const { value, thrown } = withDice(st, () => runEventBefore.call(this, eventid, target, ...rest));
    const to = battle.log.length;
    damageDice.set(target, thrown);
    damageLines.set(target, { from, to, lines: shownLines(battle.log.slice(from)) });
    damageSpans.push({ from, to, dice: thrown });
    return value;
  };

  // Two moves whose effect reads a Pokemon's hidden side, asked as they hit.
  //
  // Strength Sap heals its user by the target's Attack as it stood before the
  // move lowered it, so that Attack is taken per surviving value here and the
  // heal is scaled from it (`effectChange`).
  //
  // Pain Split sets both Pokemon to the average of their HP. With one shown
  // exactly and the other as a percentage, the simulator's own `onHit` is run
  // again for every HP the hidden one could be on: each leaves it on some HP,
  // and leaves the exact one on some HP too, which has to be the one the log
  // shows - the scaffold's own where it reproduces the log, and the replay's
  // where the scaffold first goes wrong on exactly that line. Its displays wait
  // until the move is done (`state.hold`), because that is when the exact one's
  // HP is known; and the link holds even when the hidden one's own display lies
  // past the cutoff (`final`). With both shown as percentages, `onHit` is run
  // for every pair of HPs the two could be on, and each keeps the HPs some
  // pair leaves it on that both displays allow (`jointPainSplit`).
  const sapFor = new Map();
  let painOrdinal = 0;

  /** Pain Split between two Pokemon both shown as percentages: `real` runs it, `dry` again per pair. */
  function jointPainSplit(A, B, real, dry) {
    noTrace('joint HP change');
    sync();
    if (state.ended) return real();
    lendHp(A, B);
    for (const R of [A, B]) {
      if (!R.chain) initChain(R);
      for (const c of R.pending.splice(0)) apply(R, c, null);
    }
    const ord = painOrdinal++;
    const ga = [...groupsOf(A, null)];
    const gb = [...groupsOf(B, null)];
    const what = `Pain Split between ${named(A)} and ${named(B)}`;
    const painTurn = battle.turn;
    const changes = new Map([[A, { dim: null, table: new Map(), via: null, final: true, what, painTurn }], [B, { dim: null, table: new Map(), via: null, final: true, what, painTurn }]]);
    if (ga.length * gb.length > 60000) {
      note(what, 'the two could be on too many HPs together, so it was not used');
      // Each display is read alone, so one path through each is no path
      // through both: no exact turn is handed on from here (`exactTurns`).
      state.coupled = Math.min(state.coupled, painTurn);
      return real();
    }
    for (const [R, change] of changes) R.painSplit = change;
    const start = battle.log.length;
    state.hold++;
    try {
      return real();
    } finally {
      state.hold--;
      // What each display says, where the replay shows it.
      const tokenOf = (R) => {
        const mine = line => line?.kind === '-sethp' && line.side === R.side && line.name === R.name;
        const at = view.find(v => v.at >= start && v.at < battle.log.length && mine(hpLine(v.line)))?.at;
        if (at === undefined) return null;
        if (at < prefix.cutoffAt) return hpLine(view.find(v => v.at === at).line).token;
        if (at === prefix.cutoffAt && mine(hpLine(prefix.observedLine))) return hpLine(prefix.observedLine).token;
        return null;
      };
      const tokens = new Map([[A, tokenOf(A)], [B, tokenOf(B)]]);
      const fits = (R, M, h) => {
        const token = tokens.get(R);
        if (token === null) return true;
        const band = allowed(R, M, token, false);
        return !!band && h >= band[0] && h <= band[1];
      };
      const sets = new Map([[A, new Map()], [B, new Map()]]);
      // Which pair of HPs each pair leaves them on: a path through one fixes
      // the other's (`paths`).
      const outcomes = independent(() => {
        const pairs = new Map();
        for (const [g1, [hp1, , h1]] of ga) {
          const M1 = maxHp(A, hp1);
          for (const [g2, [hp2, , h2]] of gb) {
            const M2 = maxHp(B, hp2);
            const [x, y] = memo(`pain2|${ord}|${M1}|${h1}|${M2}|${h2}`, () => guarded(() => {
              const undo = patchAll([{ pokemon: A.pokemon, maxhp: M1, hp: h1 }, { pokemon: B.pokemon, maxhp: M2, hp: h2 }]);
              try {
                dry();
                return [A.pokemon.hp, B.pokemon.hp];
              } finally {
                undo();
              }
            }));
            if (!fits(A, M1, x) || !fits(B, M2, y)) continue;
            if (!sets.get(A).has(g1)) sets.get(A).set(g1, new Set());
            if (!sets.get(B).has(g2)) sets.get(B).set(g2, new Set());
            sets.get(A).get(g1).add(x);
            sets.get(B).get(g2).add(y);
            if (!pairs.has(g1)) pairs.set(g1, new Map());
            pairs.get(g1).set(g2, [x, y]);
          }
        }
        return pairs;
      }, null);
      if (outcomes) {
        changes.get(A).pair = { partner: B, other: changes.get(B), at: (mine, theirs) => outcomes.get(mine)?.get(theirs) || null };
        changes.get(B).pair = {
          partner: A, other: changes.get(A),
          at: (mine, theirs) => { const r = outcomes.get(theirs)?.get(mine); return r ? [r[1], r[0]] : null; },
        };
      } else {
        state.coupled = Math.min(state.coupled, painTurn);
      }
      for (const [R, change] of changes) {
        if (outcomes) {
          for (const [g] of (R === A ? ga : gb)) change.table.set(g, Int32Array.from(sets.get(R).get(g) || []));
        } else {
          Object.assign(change, band('any', what), { final: false });
        }
        if (R.painSplit) {
          R.painSplit = null;
          if (outcomes) {
            change.turn = battle.turn;
            R.pending.push(change);
          }
        }
      }
    }
  }
  let sapCount = 0;
  const origSingle = battle.singleEvent;
  battle.singleEvent = function (eventid, effect, effectState, target, source, ...rest) {
    if (eventid !== 'Hit' || state.dry || state.ended || !effect || typeof target !== 'object' || typeof source !== 'object') {
      return origSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    }
    const T = byPokemon.get(target);
    const S = byPokemon.get(source);
    if (effect.id === 'strengthsap' && T && S) {
      // Number the hits, including those a nature pass leaves unread.
      // The next pass may read the other target under different boosts.
      const ord = sapCount++;
      if (T.unpinned) T.needsNaturePass = true;
      if (T.kn.known || T.unpinned) return origSingle.call(this, eventid, effect, effectState, target, source, ...rest);
      const probed = independent(() => {
        const sapVal = atkVal => memo(`sap|${ord}|${atkVal}`, () => guarded(() => {
          const undo = patchAll([{ pokemon: target, stats: { atk: atkVal } }]);
          try { return target.getStat('atk', false, true); } finally { undo(); }
        }));
        const real = memo(`sap|${ord}|real`, () => guarded(() => target.getStat('atk', false, true)));
        if (plain(T, 'atk') && sapVal(T.ownStat('atk')) === real) {
          const amounts = new Map();
          for (const a of aliveOf(T.flat.atk)) amounts.set(a, sapVal(T.stat('atk', a)));
          sapFor.set(source, { rec: T, amounts });
        } else {
          note(`Strength Sap on ${named(T)}`, 'its Attack is not the one its Stat Points give, so the heal was not used');
        }
      }, UNRESOLVED_DRY);
      if (probed === UNRESOLVED_DRY) sapFor.delete(source);
    }
    if (effect.id === 'painsplit' && T && S && T !== S && !T.exact && !S.exact) {
      return jointPainSplit(T, S, () => origSingle.call(this, eventid, effect, effectState, target, source, ...rest),
        () => origSingle.call(battle, eventid, effect, effectState, target, source, ...rest));
    }
    if (effect.id !== 'painsplit' || !T || !S || T === S || T.exact === S.exact) {
      return origSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    }
    sync();
    if (state.ended) return origSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    const X = T.exact ? S : T;
    const Y = T.exact ? T : S;
    lendHp(X, Y);
    if (!X.chain) initChain(X);
    for (const c of X.pending.splice(0)) apply(X, c, null);
    const ord = painOrdinal++;
    const outcome = independent(() => {
      const out = new Map();
      for (const [g, [hp, , h]] of groupsOf(X, null)) {
        const M = maxHp(X, hp);
        out.set(g, memo(`pain|${ord}|${M}|${h}`, () => guarded(() => {
          const undo = patchAll([{ pokemon: X.pokemon, maxhp: M, hp: h }, { pokemon: Y.pokemon }]);
          try {
            origSingle.call(battle, eventid, effect, effectState, target, source, ...rest);
            return [X.pokemon.hp, Y.pokemon.hp];
          } finally {
            undo();
          }
        })));
      }
      return out;
    }, null);
    const what = `Pain Split between ${named(X)} and ${named(Y)}`;
    const change = outcome ? { dim: null, table: new Map(), via: null, final: true, what } : band('any', what);
    X.painSplit = change;
    // The exact one's HP is its own line; what it says of the other is read
    // through the other's change below.
    Y.painSplit = Object.assign(band('either', change.what), { proved: true });
    const start = battle.log.length;
    state.hold++;
    try {
      return origSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    } finally {
      state.hold--;
      Y.painSplit = null;
      if (X.painSplit) {
        X.painSplit = null;
        change.turn = battle.turn;
        X.pending.push(change);
      }
      const isY = line => line?.kind === '-sethp' && line.side === Y.side && line.name === Y.name;
      const yAt = view.find(v => v.at >= start && v.at < battle.log.length && isY(hpLine(v.line)))?.at;
      let yHp = null;
      if (yAt !== undefined && yAt < prefix.cutoffAt) yHp = Y.pokemon.hp;
      else if (yAt !== undefined && yAt === prefix.cutoffAt && isY(hpLine(prefix.observedLine))) {
        const m = /^(\d+)\//.exec(hpLine(prefix.observedLine).token);
        if (m) yHp = Number(m[1]);
      }
      for (const [g, [hX, hY]] of outcome || []) {
        change.table.set(g, yHp === null || hY === yHp ? Int32Array.of(hX) : new Int32Array(0));
      }
    }
  };

  // A handler that writes stored stats - Power Split's and Guard Split's
  // `onHit`, Speed Swap's, Power Trick's volatile starting and ending - is
  // asked before it runs, the way Pain Split is: run dry over the candidate
  // values its Pokemon's stats stand on, and each stat it writes is read off
  // as a function of the one or two values that moved it (`deps`). One that
  // moves with three or more stays unmapped.
  const writer = new Map();
  const writesStats = (effect, eventid) => {
    const handler = effect?.[`on${eventid}`];
    if (typeof handler !== 'function') return false;
    if (!writer.has(handler)) writer.set(handler, /storedStats(\.\w+|\[[^\]]+\])\s*=(?!=)/.test(String(handler)));
    return writer.get(handler);
  };
  let writeOrdinal = 0;
  function askWrites(involved, run) {
    // A volatile can write the incoming Pokemon's stats before it is active.
    // Snapshot that recipient too, including on probes without any patches.
    const extra = involved.map(rec => rec.pokemon).filter(p => !p.side.active.includes(p));
    const runRaw = patches => guarded(() => {
      const undo = patchAll(patches);
      try {
        run();
        return involved.map(rec => MOVABLE.map(s => rec.pokemon.storedStats[s]));
      } finally {
        undo();
      }
    }, extra);
    const runAt = (picked) => {
      const valOf = d => picked.get(`${d.owner.id}|${d.stat}`) ?? ownValue(d);
      return runRaw(involved.map((rec) => {
        const stats = {};
        for (const s of MOVABLE) {
          const dep = depOf(rec, s);
          if (!dep) continue;
          const ds = depVars(dep);
          if (ds.some(d => picked.has(`${d.owner.id}|${d.stat}`))) {
            stats[s] = dep.deps ? dep.at(valOf(ds[0]), valOf(ds[1])) : dep.at(valOf(ds[0]));
          } else if (dep.own !== undefined) {
            stats[s] = dep.own;
          }
        }
        return { pokemon: rec.pokemon, stats };
      }));
    };
    const ownAfter = runRaw(involved.map((rec) => {
      const stats = {};
      for (const s of MOVABLE) {
        const dep = depOf(rec, s);
        if (dep && dep.own !== undefined) stats[s] = dep.own;
      }
      return { pokemon: rec.pokemon, stats };
    }));
    const base = runRaw([]);
    const vars = new Map();
    for (const rec of involved) {
      for (const s of MOVABLE) {
        const dep = depOf(rec, s);
        if (!dep) continue;
        for (const d of depVars(dep)) vars.set(`${d.owner.id}|${d.stat}`, { owner: d.owner, stat: d.stat });
      }
    }
    const slotMovers = new Map();
    const tainted = new Set();
    for (const recIn of involved) {
      for (const sIn of MOVABLE) {
        const cur = recIn.pokemon.storedStats[sIn];
        const depIn = depOf(recIn, sIn);
        for (const probe of [1, cur + 1, cur + 100]) {
          if (probe === cur) continue;
          const after = runRaw([{ pokemon: recIn.pokemon, stats: { [sIn]: probe } }]);
          for (const [i, recOut] of involved.entries()) {
            for (const [j, sOut] of MOVABLE.entries()) {
              if (after[i][j] === base[i][j]) continue;
              const at = `${recOut.id}|${sOut}`;
              if (!depIn) { tainted.add(at); continue; }
              if (!slotMovers.has(at)) slotMovers.set(at, new Set());
              for (const d of depVars(depIn)) slotMovers.get(at).add(`${d.owner.id}|${d.stat}`);
            }
          }
        }
      }
    }
    const tables = new Map();
    for (const key of vars.keys()) {
      for (let v = 0; v < SPAN; v++) {
        const after = runAt(new Map([[key, v]]));
        for (const [i, rec] of involved.entries()) {
          for (const [j, s] of MOVABLE.entries()) {
            const at = `${rec.id}|${s}`;
            if (!tables.has(at)) tables.set(at, new Map());
            if (!tables.get(at).has(key)) tables.get(at).set(key, new Int32Array(SPAN));
            tables.get(at).get(key)[v] = after[i][j];
          }
        }
      }
    }
    const pairGrids = new Map();
    const gridFor = (k0, k1) => {
      const pk = `${k0},${k1}`;
      if (!pairGrids.has(pk)) {
        const grids = new Map();
        for (const rec of involved) for (const s of MOVABLE) grids.set(`${rec.id}|${s}`, new Int32Array(SPAN * SPAN));
        for (let v0 = 0; v0 < SPAN; v0++) {
          for (let v1 = 0; v1 < SPAN; v1++) {
            const after = runAt(new Map([[k0, v0], [k1, v1]]));
            for (const [i, rec] of involved.entries()) {
              for (const [j, s] of MOVABLE.entries()) {
                grids.get(`${rec.id}|${s}`)[v0 * SPAN + v1] = after[i][j];
              }
            }
          }
        }
        pairGrids.set(pk, grids);
      }
      return pairGrids.get(pk);
    };
    const out = new Map();
    for (const [i, rec] of involved.entries()) {
      for (const [j, s] of MOVABLE.entries()) {
        const at = `${rec.id}|${s}`;
        if (tainted.has(at)) { out.set(at, null); continue; }
        const candSet = new Set(slotMovers.get(at) || []);
        const byVar = tables.get(at);
        if (byVar) {
          for (const [key, t] of byVar) if (t.some(x => x !== t[0])) candSet.add(key);
        }
        const cand = [...candSet].sort();
        const own = ownAfter[i][j];
        if (cand.length === 0) {
          out.set(at, { moving: [], base: base[i][j], own });
        } else if (cand.length === 1) {
          const [k0] = cand;
          const t = byVar.get(k0);
          out.set(at, t.some(x => x !== t[0]) ? { moving: [k0], values: t, own } : { moving: [], base: t[0], own });
        } else if (cand.length === 2) {
          const [k0, k1] = cand;
          const grid = gridFor(k0, k1).get(at);
          let moves0 = false;
          let moves1 = false;
          for (let v0 = 0; v0 < SPAN; v0++) {
            for (let v1 = 0; v1 < SPAN; v1++) {
              if (grid[v0 * SPAN + v1] !== grid[v1]) moves0 = true;
              if (grid[v0 * SPAN + v1] !== grid[v0 * SPAN]) moves1 = true;
            }
          }
          if (!moves0 && !moves1) out.set(at, { moving: [], base: grid[0], own });
          else if (moves0 && !moves1) out.set(at, { moving: [k0], values: Int32Array.from({ length: SPAN }, (_, v0) => grid[v0 * SPAN]), own });
          else if (!moves0 && moves1) out.set(at, { moving: [k1], values: grid.slice(0, SPAN), own });
          else out.set(at, { moving: [k0, k1], grid, own });
        } else {
          out.set(at, { moving: cand, own });
        }
      }
    }
    return out;
  }

  /** Settle what each written stat now depends on, checked at the replay's own Stat Points. */
  function settleWrites(written, asked, what) {
    for (const [rec, s] of written) {
      const actual = rec.pokemon.storedStats[s];
      const entry = asked?.get(`${rec.id}|${s}`) ?? null;
      const moving = entry?.moving ?? null;
      // Where what moved the stat could not be asked, every other Pokemon the
      // same event wrote a stat of, beside whoever moved it before.
      if (moving) rec.lent[s] = new Set(moving.map(key => key.split('|')[0]).filter(id => id !== rec.id));
      else rec.lent[s] = new Set([...(rec.lent[s] || []), ...written.map(([r]) => r.id)].filter(id => id !== rec.id));
      let dep = null;
      if (moving && moving.length === 0 && entry.base === actual) dep = CONSTANT;
      if (moving && moving.length === 1 && entry.values) {
        const [ownerId, stat] = moving[0].split('|');
        const d = { owner: byId.get(ownerId), stat, own: entry.own, at: v => entry.values[v] };
        if (ownAt(d) === actual) dep = d;
      }
      if (moving && moving.length === 2 && entry.grid) {
        const ds = moving.map((k) => { const [ownerId, stat] = k.split('|'); return { owner: byId.get(ownerId), stat }; });
        const d = { owner: null, deps: ds, own: entry.own, at: (v0, v1) => entry.grid[v0 * SPAN + v1] };
        if (ownAt(d) === actual) dep = d;
      }
      if (dep) {
        rec.deps[s] = dep;
        rec.unmapped.delete(s);
      } else {
        delete rec.deps[s];
        rec.unmapped.add(s);
        note(`${what} on ${named(rec)}'s ${s}`, 'no one candidate value says what it wrote, so what reads it is set aside');
      }
    }
  }

  const statSingle = battle.singleEvent;
  battle.singleEvent = function (eventid, effect, effectState, target, source, ...rest) {
    const run = () => statSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    if (state.dry || state.ended || !writesStats(effect, eventid)) return run();
    const involved = [...new Set([target, source])].filter(p => p && typeof p === 'object' && byPokemon.has(p)).map(p => byPokemon.get(p));
    const ord = writeOrdinal++;
    const asked = independent(() => natureMemo(`writes|${ord}${passKey}`, () => askWrites(involved, run)), null);
    const outer = writes;
    writes = [];
    try {
      return run();
    } finally {
      const written = [...new Map(writes.map(([rec, s]) => [`${rec.id}|${s}`, [rec, s]])).values()];
      writes = outer;
      settleWrites(written, asked, effect.name);
    }
  };

  /** Note each stat read of every active Pokemon, as [pokemon, stat], until the returned undo. */
  const watchStats = (reads) => {
    const off = [];
    for (const side of battle.sides) {
      for (const q of side.active) {
        if (!q) continue;
        const calc = q.calculateStat;
        const get = q.getStat;
        off.push(override(q, 'calculateStat', function (stat, ...rest) { reads.push([q, toID(stat)]); return calc.call(this, stat, ...rest); }));
        off.push(override(q, 'getStat', function (stat, ...rest) { reads.push([q, toID(stat)]); return get.call(this, stat, ...rest); }));
      }
    }
    return () => { for (const u of off.reverse()) u(); };
  };

  // A number a handler stores in its effect state - a Substitute's hold, a
  // Wish's heal - is asked the same way when the handler works it out from a
  // max HP: run dry on a copy of the state once per HP Stat Point of each
  // hidden Pokemon it runs for, with each Pokemon's current HP and every other
  // active Pokemon's HP and max HP moved once to see that none of them moves
  // it. A number that moves with exactly one of those values is tagged on the
  // state, under `STORED`, as `{ owner, stat, at(v), start }`, checked at the
  // owner's own value: a copy of the state carries it, so a Substitute Shed
  // Tail hands on still says whose max HP made it. A number that moves with
  // two, with anything else, or after a stat that stands on a spread was read,
  // is not tagged, and what reads it is set aside. Any other write of a
  // tagged number drops its tag. Tags are written only in real runs.
  const STORED = Symbol('stored numbers');
  const STORED_UNRESOLVED = Symbol('stored number depends on hidden equipment');
  const storer = new Map();
  const STORES = /effectState\.\w+\s*=(?!=)/;
  /** 0: stores nothing; 1: stores into its effect state; 2: and reads a max HP doing so. */
  const storesState = (effect, eventid) => {
    const handler = effect?.[`on${eventid}`];
    if (typeof handler !== 'function') return 0;
    if (!storer.has(handler)) {
      const text = String(handler);
      storer.set(handler, !STORES.test(text) ? 0 : /maxhp/i.test(text) ? 2 : 1);
    }
    return storer.get(handler);
  };
  const numbersOf = obj => Object.fromEntries(Object.keys(obj).filter(k => typeof obj[k] === 'number').map(k => [k, obj[k]]));
  let storeOrdinal = 0;
  function askStored(involved, effectState, runOn) {
    const reads = [];
    const dry = (patches, watch = false) => guarded(() => {
      const undo = patchAll(patches);
      const unwatch = watch ? watchStats(reads) : () => {};
      const copy = { ...effectState };
      try {
        runOn(copy);
        return numbersOf(copy);
      } finally {
        unwatch();
        undo();
      }
    });
    const base = dry([], true);
    const keys = Object.keys(base).filter(k => base[k] !== effectState[k]);
    if (!keys.length) return null;
    for (const [q, s] of reads) {
      const r = byPokemon.get(q);
      const dep = r && depOf(r, s);
      if (!dep || dep.owner || dep.deps) return null;
    }
    const moved = new Set();
    const probe = (patch) => {
      const got = dry([patch]);
      for (const k of keys) if (got[k] !== base[k]) moved.add(k);
    };
    for (const rec of involved) {
      const p = rec.pokemon;
      for (const h of new Set([1, p.hp - 1, Math.ceil(p.hp / 2)])) if (h >= 1 && h !== p.hp) probe({ pokemon: p, hp: h });
    }
    for (const side of battle.sides) {
      for (const q of side.active) {
        const r = q ? byPokemon.get(q) : null;
        if (!r || involved.includes(r) || r.exact || !q.hp) continue;
        for (const h of new Set([1, q.maxhp - 1, Math.ceil(q.maxhp / 2), Math.floor(q.maxhp / 4)])) if (h >= 1 && h !== q.hp) probe({ pokemon: q, hp: h });
        probe({ pokemon: q, maxhp: q.maxhp + 1 });
      }
    }
    const byVar = [];
    for (const rec of involved) {
      if (rec.kn.known || rec.fixedHp !== undefined) continue;
      const values = Object.fromEntries(keys.map(k => [k, new Array(SPAN)]));
      for (let v = 0; v < SPAN; v++) {
        const M = maxHp(rec, v);
        const got = M === rec.pokemon.maxhp ? base : dry([{ pokemon: rec.pokemon, maxhp: M }]);
        for (const k of keys) values[k][v] = got[k];
      }
      byVar.push([rec.id, values]);
    }
    return { keys: keys.filter(k => !moved.has(k)), base, byVar };
  }

  /** Tag each number the handler stored, checked at the replay's own Stat Points; drop the tag of any other it rewrote. */
  function settleStored(effectState, before, asked, what) {
    const after = numbersOf(effectState);
    const changed = Object.keys(after).filter(k => after[k] !== before[k]);
    if (!changed.length && !asked) return;
    const tags = { ...(effectState[STORED] || {}) };
    for (const k of changed) delete tags[k];
    for (const k of asked?.keys || []) {
      if (!(k in after)) continue;
      const moving = asked.byVar.filter(([, values]) => values[k].some(x => x !== values[k][0]));
      let tag = null;
      if (!moving.length && asked.base[k] === after[k]) tag = { owner: null, stat: 'hp', start: after[k], at: () => after[k] };
      if (moving.length === 1) {
        const [id, values] = moving[0];
        const owner = byId.get(id);
        if (values[k][investments(owner.pokemon.set).hp] === after[k]) tag = { owner, stat: 'hp', start: after[k], at: v => values[k][v] };
      }
      if (tag) tags[k] = tag;
      else note(`${what}'s stored ${k}`, 'no one candidate value says what it stored, so what reads it is set aside');
    }
    effectState[STORED] = tags;
  }

  const storedSingle = battle.singleEvent;
  battle.singleEvent = function (eventid, effect, effectState, target, source, ...rest) {
    const runOn = s => storedSingle.call(battle, eventid, effect, s, target, source, ...rest);
    const kind = state.dry || state.ended || !effectState || typeof effectState !== 'object' ? 0 : storesState(effect, eventid);
    if (!kind) return storedSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    const before = numbersOf(effectState);
    let asked = null;
    if (kind === 2) {
      const involved = [...new Set([target, source])].filter(p => p && typeof p === 'object' && byPokemon.has(p)).map(p => byPokemon.get(p));
      const ord = storeOrdinal++;
      asked = independent(() => natureMemo(`stored|${ord}${passKey}`, () => askStored(involved, effectState, runOn)), UNRESOLVED_DRY);
    }
    try {
      return storedSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    } finally {
      if (asked === UNRESOLVED_DRY) {
        delete effectState[STORED];
        effectState[STORED_UNRESOLVED] = true;
      } else {
        settleStored(effectState, before, asked, effect.name);
      }
    }
  };

  // A move's own `onModifyMove` that compares stats standing on a spread -
  // Shell Side Arm choosing Physical or Special by its user's Attack and
  // Special Attack against its target's Defence and Special Defence - is run
  // again, dry, on a copy of the move for every combination of the values
  // those stats could have, and the category each combination picks is kept;
  // one whose run threw a die, the coin on a tie, keeps either. Once the move
  // line names a category - verified, or the replay's own line where the
  // scaffold's is the first to differ only in the category - only the values
  // that pick it survive: of a Pokemon whose flat stats were read, that stat,
  // or the pair tie of two; of one whose Defence or Special Defence was read,
  // the keys whose values allow it. With two Pokemon read, each keeps what
  // some value of the other completes. Read only where the run at the
  // scaffold's own Stat Points picks the category the real one did, and for
  // at most CATEGORY_CAP combinations.
  const CATEGORIES = ['Physical', 'Special'];
  const CATEGORY_CAP = 60000;
  let categoryOrdinal = 0;
  const namedCategories = (line) => {
    const parts = String(line || '').split('|');
    return CATEGORIES.filter(c => parts.slice(5).some(f => f.split(' ').includes(c)));
  };

  /**
   * The category the move line of this use of `move` names, as an index into
   * CATEGORIES: the scaffold's own where its line is verified, the other where
   * the replay's line, at the cutoff, differs from it only in the category; or
   * -1.
   */
  function categoryNamed(move, user, from) {
    let i = viewPos;
    while (i < view.length && (view[i].at < from || !/^\|(move|cant|turn)\|/.test(view[i].line))) i++;
    const entry = view[i];
    if (!entry || !entry.line.startsWith('|move|') || entry.at > prefix.cutoffAt) return -1;
    const parts = entry.line.split('|');
    const said = namedCategories(entry.line);
    const real = CATEGORIES.indexOf(move.category);
    if (real < 0 || parts[2] !== String(user) || parts[3] !== move.name || said.length !== 1 || said[0] !== move.category) return -1;
    if (entry.at < prefix.cutoffAt) return real;
    const other = CATEGORIES[1 - real];
    const swapped = parts.map((f, j) => (j >= 5 ? f.split(' ').map(w => (w === move.category ? other : w)).join(' ') : f)).join('|');
    return battleLines([swapped])[0] === prefix.observedLine ? 1 - real : -1;
  }

  // A move category and an announcement on entry can both compare
  // several stats. The simulator makes the decision. Build the inputs
  // once per holder, retaining the defence pairs of actual keys.
  function comparisonInputs(reads, category) {
    const groups = [];
    for (const [q, raw] of reads) {
      const s = category ? raw : roomStat(raw);
      const rec = byPokemon.get(q);
      if (!category) {
        if (!rec || couldBeDisguised(q)) return;
        if (rec.kn.known) continue;
        if (rec.unpinned) { rec.needsNaturePass = true; return; }
      }
      const dep = rec && depOf(rec, s);
      if (!dep) {
        if (category) note(category, 'its category read a stat no candidate value says, so it was not read');
        return;
      }
      if (!dep.owner && !dep.deps) continue;
      if (dep.deps || dep.owner !== rec || dep.stat !== s || !(FLAT.includes(s) || KEY_DIM[s])) {
        if (category) note(category, 'its category read a stat that does not stand on its own Pokemon\'s Stat Points, so it was not read');
        return;
      }
      let g = groups.find(x => x.rec === rec);
      if (!g) groups.push(g = { rec, stats: [] });
      if (!g.stats.includes(s)) g.stats.push(s);
    }
    if (!groups.length) return;
    let count = 1;
    for (const g of groups) {
      g.flat = g.stats.every(s => FLAT.includes(s));
      if (g.flat ? g.stats.length > 2 : !g.stats.every(s => KEY_DIM[s])) {
        if (category) note(category, 'its category read flat and key stats of one Pokemon together, so it was not read');
        return;
      }
      g.stats.sort((a, b) => (g.flat ? FLAT.indexOf(a) - FLAT.indexOf(b) : a.localeCompare(b)));
      if (g.flat) {
        g.tuples = [];
        const lists = g.stats.map(s => aliveOf(g.rec.flat[s]));
        // An earlier comparison can rule out a pair while both values
        // still survive. Charge only the remaining pairs to the limit.
        const tied = lists.length === 2 && g.rec.ties[pairName(...g.stats)];
        for (const x of lists[0]) {
          if (lists.length === 1) g.tuples.push([x]);
          else for (const y of lists[1]) {
            if (!tied || tied[x * SPAN + y]) g.tuples.push([x, y]);
          }
        }
      } else {
        const tuples = new Map();
        for (const k of g.rec.chain ? g.rec.chain.keys() : g.rec.knKeys) {
          const t = g.stats.map(s => KEY_DIM[s][k]);
          tuples.set(t.join(','), t);
        }
        g.tuples = [...tuples.values()];
      }
      count *= g.tuples.length;
    }
    if (count > CATEGORY_CAP) {
      if (category) note(category, `its category depends on ${count} combinations of Stat Points, more than are run, so it was not read`);
      return;
    }
    return groups;
  }

  function comparisonPatches(groups, at) {
    return groups.map(({ rec, stats, tuples }, j) => ({
      pokemon: rec.pokemon,
      stats: Object.fromEntries(stats.map((s, i) => {
        const dep = depOf(rec, s);
        return [s, at ? dep.at(tuples[at[j]][i]) : ownAt(dep)];
      })),
    }));
  }

  // Every participant must have a witness among the other participants.
  // Wait for the entire product before narrowing any one of them.
  function projectComparison(groups, said, accepts) {
    const keep = groups.map(g => new Uint8Array(g.tuples.length));
    const at = new Array(groups.length);
    const walk = i => {
      if (i === groups.length) {
        if (accepts(comparisonPatches(groups, at))) {
          for (let j = 0; j < at.length; j++) keep[j][at[j]] = 1;
        }
        return;
      }
      for (let t = 0; t < groups[i].tuples.length; t++) {
        at[i] = t;
        walk(i + 1);
      }
    };
    walk(0);
    sync();
    const turn = battle.turn;
    for (const [j, g] of groups.entries()) {
      const { rec } = g;
      const kept = g.tuples.filter((_, t) => keep[j][t]);
      if (!g.flat) {
        for (const p of rec.pending.splice(0)) apply(rec, p, null);
        if (!rec.chain) initChain(rec);
        const ok = new Uint8Array(SPAN * SPAN);
        for (const t of kept) ok[t.reduce((x, v) => x * SPAN + v, 0)] = 1;
        apply(rec, { same: true, gate: true, allowGrid: { dims: g.stats, ok }, turn, what: said }, null);
        continue;
      }
      const before = record ? measure(rec) : null;
      if (g.stats.length === 1) {
        const ok = new Uint8Array(SPAN);
        for (const [v] of kept) ok[v] = 1;
        narrowVia({ rec, stat: g.stats[0] }, ok);
      } else {
        const name = pairName(g.stats[0], g.stats[1]);
        const m = new Uint8Array(SPAN * SPAN);
        for (const [x, y] of kept) m[x * SPAN + y] = 1;
        const had = rec.ties[name];
        let pairChanged = !had;
        if (had) {
          for (let i = 0; i < had.length; i++) {
            const next = had[i] & m[i];
            if (next !== had[i]) { had[i] = next; pairChanged = true; }
          }
        } else rec.ties[name] = m;
        if (pairChanged) rec.tieVer = (rec.tieVer || 0) + 1;
      }
      const cut = record ? cutOf(rec, before) : null;
      if (cut) events.push({ turn, what: said, cuts: [cut] });
    }
  }

  // A draw lets either category through and leaves an announcement
  // unresolved. In both cases undo the stat patches even if a hook fails.
  function compareUnder(statPatches, uncertain, run) {
    return guarded(() => {
      const undo = patchAll(statPatches);
      let thrown = false;
      const chance = battle.randomChance;
      const random = battle.random;
      const offChance = override(battle, 'randomChance', function (...a) { thrown = true; return chance.apply(this, a); });
      const offRandom = override(battle, 'random', function (...a) { thrown = true; return random.apply(this, a); });
      try {
        const result = run();
        return thrown ? uncertain : result;
      } finally {
        offRandom();
        offChance();
        undo();
      }
    });
  }

  function readCategory(ord, move, copy, user, foe, reads, want) {
    noTrace('category read');
    const what = `${named(byPokemon.get(user))}'s ${move.name}`;
    // ModifyMove sees the chosen target. The line can name the target
    // *after* redirection, even if the category itself is public.
    // Keep the category for the actual hit, but do not attribute its
    // choice to the stats of the Pokemon the scaffold aimed at.
    if (reads.some(([p]) => p !== user) && battle.findEventHandlers(user, 'RedirectTarget', user).length) {
      note(what, 'the category read the original target before a possible redirection');
      return;
    }
    const groups = comparisonInputs(reads, what);
    if (!groups) return;
    // 0 Physical, 1 Special, 2 either (a die was thrown), 3 anything else.
    const pickFor = statPatches => memo(`cat|${ord}|${statPatches.flatMap(p => Object.values(p.stats)).join(',')}`, () => compareUnder(statPatches, 2, () => {
      const c = cloneMove(copy);
      moveSingle.call(battle, 'ModifyMove', c, null, user, foe, c, c);
      return CATEGORIES.includes(c.category) ? CATEGORIES.indexOf(c.category) : 3;
    }));
    const own = pickFor(comparisonPatches(groups));
    if (own !== 2 && own !== CATEGORIES.indexOf(move.category)) {
      note(what, 'running its category again at its own Stat Points did not pick the one the real run did, so it was not read');
      return;
    }
    projectComparison(groups, `${what} was ${CATEGORIES[want]}`, patches => {
      const code = pickFor(patches);
      return code === want || code === 2;
    });
  }

  function observeStatStart(effect, holder, eventName, run) {
    const reads = [];
    const from = battle.log.length;
    const draws = st.draws;
    const unwatch = watchStats(reads);
    let out;
    try { out = run(); } finally { unwatch(); }
    if (!state.ended && reads.length && st.draws === draws) {
      const ord = statStartOrdinal++;
      independent(() => readStatStart(ord, effect, holder, reads, from, eventName), null);
    }
    return out;
  }

  function readStatStart(ord, effect, holder, reads, from, eventName) {
    const holderRec = byPokemon.get(holder);
    if (!holderRec || couldBeDisguised(holder)) return;
    if (effect?.effectType === 'Ability' && liveSlots().some(s => s.rec === holderRec && s.kind === 'ability')) return;
    const realLines = battleLines(shownLines(battle.log.slice(from)));
    if (!realLines.length) return;
    const firstShown = view.find(e => e.at >= from && e.at < battle.log.length);
    const lastShown = [...view].reverse().find(e => e.at >= from && e.at < battle.log.length);
    let wantSig = null;
    let atCut = false;
    if (prefix.cutoffAt === Infinity || (lastShown && lastShown.at < prefix.cutoffAt)) {
      wantSig = realLines.join('\n');
    } else if (realLines.length === 1 && firstShown && firstShown.at === prefix.cutoffAt && prefix.observedLine
      && /^\|-(boost|unboost|ability|activate)\|/.test(prefix.observedLine)) {
      const realParts = realLines[0].split('|');
      const obsParts = prefix.observedLine.split('|');
      const fromOf = parts => parts.find(p => p.startsWith('[from] ')) || '';
      if (obsParts[1] === realParts[1] && obsParts[2] === realParts[2] && fromOf(obsParts) === fromOf(realParts)) {
        wantSig = prefix.observedLine;
        atCut = true;
      }
    }
    if (!wantSig) return;
    const what = `${named(byPokemon.get(holder))}'s ${effect.name}`;
    const groups = comparisonInputs(reads);
    if (!groups) return;
    const realSig = realLines.join('\n');
    const sigFor = statPatches => memo(`sstart|${ord}|${statPatches.map(p => `${byPokemon.get(p.pokemon)?.id}:${Object.entries(p.stats).map(([k, v]) => `${k}=${v}`).join(',')}`).join(';')}${passKey}`, () => compareUnder(statPatches, null, () => {
      const at = battle.log.length;
      origSingleEvent.call(battle, eventName, effect, { ...holder.abilityState }, holder);
      return battleLines(shownLines(battle.log.slice(at))).join('\n');
    }));
    const own = sigFor(comparisonPatches(groups));
    if (own === null || own !== realSig) return;
    noTrace('switch comparison');
    projectComparison(groups, `${what} chose ${wantSig}`, patches => {
      const sig = sigFor(patches);
      return sig === null || (atCut ? sig.split('\n')[0] === wantSig : sig === wantSig);
    });
    if (atCut) state.ended = true;
  }

  const moveSingle = battle.singleEvent;
  battle.singleEvent = function (eventid, effect, effectState, target, source, ...rest) {
    if (eventid !== 'ModifyMove' || state.dry || state.ended || effect?.effectType !== 'Move' || typeof effect.onModifyMove !== 'function'
      || !byPokemon.has(target) || !source || !byPokemon.has(source)) {
      return moveSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    }
    const copy = cloneMove(effect);
    const reads = [];
    const from = battle.log.length;
    const draws = st.draws;
    const unwatch = watchStats(reads);
    let result;
    try {
      result = moveSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    } finally {
      unwatch();
    }
    const ord = categoryOrdinal++;
    if (state.ended || !reads.length) return result;
    const want = categoryNamed(effect, target, from);
    if (want >= 0) {
      independent(() => readCategory(ord, effect, copy, target, source, reads, want), null);
    } else {
      // getDamage starts after this handler. Patching the stats there cannot
      // change the choice the scaffold already put on the active move.
      const inputs = reads.map(([q, stat]) => [byPokemon.get(q), roomStat(stat)]);
      const open = new Set(inputs.filter(([rec, stat]) => rec?.unpinned && stat !== 'hp' && plain(rec, stat)).map(([rec]) => label(rec)));
      if (open.size || st.draws !== draws || inputs.some(([rec, stat]) => !rec || depOf(rec, stat) !== CONSTANT)) {
        unshownMoveChoices.set(effect, [...open]);
      }
    }
    return result;
  };

  // A move whose `onTryHit` refuses a user on too little HP with `[weak]` -
  // Substitute's quarter, Shed Tail's half - is asked the same way a pinch
  // Berry is: `onTryHit` run dry per surviving max HP, with a bisection for
  // the highest HP at which it prints `[weak]`. Whether the replay printed
  // that line - verified, or at the cutoff where the scaffold's move went
  // through instead, or the other way round - keeps only the HP on that side
  // of the edge, and `wholePaths` carries that back to the hits that left the
  // user there.
  const weakTry = new Map();
  const checksWeak = (effect, eventid) => {
    if (effect?.effectType !== 'Move') return null;
    const fn = effect[`on${eventid}`];
    if (typeof fn !== 'function') return null;
    if (!weakTry.has(fn)) {
      const text = String(fn);
      weakTry.set(fn, eventid === 'TryHit' && /\[weak\]/.test(text) ? 'weak'
        : (eventid === 'Try' || eventid === 'Hit') && MAXHP_CHECK.test(text) && /\breturn\s+false\b/.test(text) ? 'ret' : null);
    }
    return weakTry.get(fn);
  };
  let weakOrdinal = 0;
  const trySingle = battle.singleEvent;
  battle.singleEvent = function (eventid, effect, effectState, target, source, ...rest) {
    const mode = !state.dry && !state.ended && (eventid === 'TryHit' || eventid === 'Try' || eventid === 'Hit')
      ? checksWeak(effect, eventid) : null;
    const selfOk = mode && target && (eventid === 'Try' ? byPokemon.has(target) : target === source);
    const rec = selfOk ? byPokemon.get(target) : null;
    if (!rec || rec.exact) return trySingle.call(this, eventid, effect, effectState, target, source, ...rest);
    sync();
    if (state.ended) return trySingle.call(this, eventid, effect, effectState, target, source, ...rest);
    const ord = weakOrdinal++;
    const from = battle.log.length;
    const M0 = target.maxhp;
    const hpBefore = target.hp;
    const runTry = (M, h, watch = false) => guarded(() => {
      const undo = patchAll([{ pokemon: target, maxhp: M, hp: h }]);
      const reads = [];
      const unwatch = watch ? watchStats(reads) : () => {};
      let thrown = false;
      const chance = battle.randomChance;
      const random = battle.random;
      const offChance = watch ? override(battle, 'randomChance', function (...a) { thrown = true; return chance.apply(this, a); }) : null;
      const offRandom = watch ? override(battle, 'random', function (...a) { thrown = true; return random.apply(this, a); }) : null;
      const at = battle.log.length;
      try {
        const ret = trySingle.call(battle, eventid, effect, {}, target, source, ...rest);
        if (mode === 'ret') {
          return { weak: ret === false ? `|-fail|${target}` : null, bad: thrown || reads.length > 0 };
        }
        const lines = battleLines(shownLines(battle.log.slice(at)));
        const weak = lines.length === 1 && /^\|-fail\|.*\|\[weak\](\||$)/.test(lines[0]) ? lines[0] : null;
        return { weak, bad: thrown || reads.length > 0 };
      } finally {
        offRandom?.();
        offChance?.();
        unwatch();
        undo();
      }
    });
    const edgeOf = M => memo(`weak|${ord}|${M}`, () => {
      const first = runTry(M, 1);
      if (!first.weak) return { edge: 0, line: null };
      if (runTry(M, M).weak) return { edge: M, line: first.weak };
      let lo = 1;
      let hi = M;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (runTry(M, mid).weak) lo = mid; else hi = mid;
      }
      return { edge: lo, line: first.weak };
    });
    const probes = independent(() => {
      const bad = memo(`weakchk|${ord}`, () => runTry(M0, 1, true).bad);
      const own = bad ? null : edgeOf(M0);
      const edge = new Map();
      let weakLine = own?.line ?? null;
      if (!bad) {
        for (const k of rec.chain ? rec.chain.keys() : rec.knKeys) {
          const M = maxHp(rec, KEY_HP[k]);
          if (edge.has(M)) continue;
          const got = edgeOf(M);
          edge.set(M, got.edge);
          weakLine ||= got.line;
        }
      }
      let vi = viewPos;
      while (vi < view.length && (view[vi].at < from || battleLines([view[vi].line])[0] === undefined)) vi++;
      const next = view[vi] || null;
      const pass = mode === 'weak' && !bad && own && hpBefore <= own.edge && next?.at === prefix.cutoffAt && prefix.observedLine
        ? memo(`weakpass|${ord}`, () => guarded(() => {
          const undo = patchAll([{ pokemon: target, maxhp: M0, hp: M0 }]);
          const at = battle.log.length;
          const c = cloneMove(effect);
          try {
            actions.spreadMoveHit([target], source, c, c);
            return battleLines(shownLines(battle.log.slice(at)))[0] ?? null;
          } finally {
            undo();
          }
        })) : null;
      return { bad, own, edge, weakLine, next, pass };
    }, null);
    if (mode === 'ret' && eventid === 'Hit') {
      // `onHit` self-HP moves (Belly Drum) deal their own HP cost inside `trySingle`,
      // so the pre-move HP gate must apply BEFORE `trySingle` alters `rec.chain`.
      let appliedPre = false;
      if (probes && !probes.bad && probes.own && probes.weakLine
        && ![...probes.edge.values()].every(t => t === 0)
        && ![...probes.edge].every(([M, t]) => t === M)) {
        const predWeak = hpBefore <= probes.own.edge;
        const nextLine = probes.next ? battleLines([probes.next.line])[0] : null;
        const nextIsFail = !!nextLine && (nextLine === probes.weakLine || (nextLine.startsWith(`${probes.weakLine}|`) && !nextLine.includes('[from]')));
        if (predWeak === nextIsFail) {
          let wantWeak = null;
          if (predWeak) {
            if (prefix.cutoffAt === Infinity || (probes.next && probes.next.at < prefix.cutoffAt)) wantWeak = true;
          } else if (prefix.cutoffAt === Infinity || (probes.next && probes.next.at < prefix.cutoffAt)) {
            wantWeak = false;
          } else if ((probes.next ? probes.next.at : Infinity) === prefix.cutoffAt
            && (prefix.observedLine === probes.weakLine || (prefix.observedLine?.startsWith(`${probes.weakLine}|`) && !prefix.observedLine.includes('[from]')))) {
            wantWeak = true;
          }
          if (wantWeak !== null) {
            if (!rec.chain) initChain(rec);
            for (const change of rec.pending.splice(0)) apply(rec, change, null);
            apply(rec, {
              same: true, gate: true, turn: battle.turn,
              what: `${named(rec)} had ${wantWeak ? 'too little' : 'the'} HP for ${effect.name}`,
              allow: (M, h) => !probes.edge.has(M) || (h > 0 && (h <= probes.edge.get(M)) === wantWeak),
            }, null);
            appliedPre = true;
            if (wantWeak !== predWeak) {
              state.ended = true;
              return trySingle.call(this, eventid, effect, effectState, target, source, ...rest);
            }
          }
        }
      }
      const result = trySingle.call(this, eventid, effect, effectState, target, source, ...rest);
      if (appliedPre && (hpBefore <= probes.own.edge) !== (result === false)) {
        note(`${effect.name} on ${named(rec)}`, 'its HP check did not match the real run');
      }
      return result;
    }
    const result = trySingle.call(this, eventid, effect, effectState, target, source, ...rest);
    if (!probes) return result;
    const { bad, own, edge, weakLine, next, pass } = probes;
    if (bad) {
      note(`${effect.name} on ${named(rec)}`, 'its HP check read a stat or threw a die, so it was not read');
      return result;
    }
    const realLines = battleLines(shownLines(battle.log.slice(from)));
    const realWeak = mode === 'ret' ? result === false : (realLines.length === 1 && /^\|-fail\|.*\|\[weak\](\||$)/.test(realLines[0]));
    if ((hpBefore <= own.edge) !== realWeak) {
      note(`${effect.name} on ${named(rec)}`, 'asking its HP check again at its own Stat Points did not match the real run, so it was not read');
      return result;
    }
    if (!weakLine || [...edge.values()].every(t => t === 0) || [...edge].every(([M, t]) => t === M)) return result;
    let wantWeak = null;
    if (realWeak) {
      if (prefix.cutoffAt === Infinity || (next && next.at < prefix.cutoffAt)) wantWeak = true;
      else if (pass && sameButHp(pass, prefix.observedLine)) wantWeak = false;
    } else if (prefix.cutoffAt === Infinity || (next && next.at < prefix.cutoffAt)) {
      wantWeak = false;
    } else if ((next ? next.at : Infinity) === prefix.cutoffAt
      && (prefix.observedLine === weakLine || (mode === 'ret' && prefix.observedLine?.startsWith(`${weakLine}|`) && !prefix.observedLine.includes('[from]')))) {
      wantWeak = true;
    }
    if (wantWeak === null) return result;
    if (!rec.chain) initChain(rec);
    for (const change of rec.pending.splice(0)) apply(rec, change, null);
    apply(rec, {
      same: true, gate: true, turn: battle.turn,
      what: `${named(rec)} had ${wantWeak ? 'too little' : 'the'} HP for ${effect.name}`,
      allow: (M, h) => !edge.has(M) || (h > 0 && (h <= edge.get(M)) === wantWeak),
    }, null);
    if (wantWeak !== realWeak) state.ended = true;
    return result;
  };

  // Flavour pinch berries (`Figy`, `Wiki`, `Mago`, `Aguav`, `Iapapa`) read
  // `pokemon.getNature()` inside `onEat` and add `confusion` iff the nature
  // lowers their disliked stat. Ask `onEat` dry under the candidate nature
  // and drop mismatched natures. A hidden item or ability anywhere on the
  // field could stop the confusion silently (Own Tempo does), so then the
  // berry is read as it plays and narrows nothing.
  const eatNatureFns = new Map();
  const checksEatNature = (effect) => {
    const fn = effect?.effectType === 'Item' ? effect.onEat : null;
    if (typeof fn !== 'function') return false;
    if (!eatNatureFns.has(fn)) eatNatureFns.set(fn, /\bgetNature\b/.test(String(fn)));
    return eatNatureFns.get(fn);
  };
  const eatSingle = battle.singleEvent;
  battle.singleEvent = function (eventid, effect, effectState, target, source, ...rest) {
    const rec = eventid === 'Eat' && !state.dry && !state.ended && checksEatNature(effect) && target
      ? byPokemon.get(target) : null;
    if (!rec || rec.kn.known || couldBeDisguised(target)
      || liveSlots().length) {
      return eatSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    }
    if (rec.unpinned && !ev) {
      rec.needsNaturePass = true;
      return eatSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    }
    const candNat = ev ? target.set.nature : rec.kn.nature;
    if (!candNat) return eatSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    readNature(rec, NATURE_ITSELF);
    const targetIdent = String(target);
    const isTargetConf = l => {
      const p = String(l || '').split('|');
      return p[1] === '-start' && p[2] === targetIdent && p[3] === 'confusion';
    };
    const dryEat = (nat) => guarded(() => {
      const savedNat = target.set.nature;
      let thrown = false;
      const chance = battle.randomChance;
      const random = battle.random;
      const at = battle.log.length;
      const alreadyConfused = () => battleLines(shownLines(battle.log.slice(at))).some(isTargetConf);
      const offChance = override(battle, 'randomChance', function (...x) { if (!alreadyConfused()) thrown = true; return chance.apply(this, x); });
      const offRandom = override(battle, 'random', function (...x) { if (!alreadyConfused()) thrown = true; return random.apply(this, x); });
      try {
        target.set.nature = nat;
        eatSingle.call(battle, eventid, effect, { ...(effectState || {}) }, target, source, ...rest);
        const lines = battleLines(shownLines(battle.log.slice(at)));
        return { confused: lines.some(isTargetConf), thrown };
      } finally {
        target.set.nature = savedNat;
        offRandom();
        offChance();
      }
    });
    const ownNat = target.set.nature;
    const dryPair = independent(() => {
      const cand = dryEat(candNat);
      const own = candNat === ownNat ? cand : dryEat(ownNat);
      // EVs share one pass across natures. Only use an absent
      // announcement: a later secondary can also start confusion.
      const refused = new Set();
      if (ev && !hiddenTaint && !own.confused && !own.thrown && prefix.verifiedAll) {
        for (const nature of rec.kn.natures.keys()) {
          const answer = nature === ownNat ? own : dryEat(nature);
          if (!answer.thrown && answer.confused) refused.add(nature);
        }
      }
      return { cand, own, refused };
    }, null);
    const from = battle.log.length;
    const out = eatSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    if (!dryPair || dryPair.cand.thrown || dryPair.own.thrown || state.ended) return out;
    const realLines = battleLines(shownLines(battle.log.slice(from)));
    const realConf = realLines.some(isTargetConf);
    if (dryPair.own.confused !== realConf) return out;
    const confLine = view.find(e => e.at >= from && e.at < battle.log.length && isTargetConf(e.line));
    const nextAfter = view.find(e => e.at >= battle.log.length);
    let wantConf = null;
    let atCut = false;
    if (realConf) {
      if (prefix.cutoffAt === Infinity || (confLine && confLine.at < prefix.cutoffAt)) wantConf = true;
      else if (confLine && confLine.at === prefix.cutoffAt && prefix.observedLine
        && !/^\|(win|tie|-message)\|/.test(prefix.observedLine) && !isTargetConf(prefix.observedLine)) {
        wantConf = false;
        atCut = true;
      }
    } else if (prefix.cutoffAt >= battle.log.length) {
      if (prefix.cutoffAt === Infinity || (nextAfter && nextAfter.at < prefix.cutoffAt)) {
        wantConf = false;
      } else if ((!nextAfter || nextAfter.at === prefix.cutoffAt) && prefix.observedLine && isTargetConf(prefix.observedLine)) {
        wantConf = true;
        atCut = true;
      }
    }
    if (ev) {
      if (!dryPair.refused.size || wantConf !== false || atCut || !nextAfter || isTargetConf(nextAfter.line) ||
          !realLines.some(l => l.startsWith(`|-heal|${targetIdent}|`) && l.endsWith(`|[from] item: ${effect.name}`))) return out;
      // The reaction rules out every HP input of the same nature.
      const masks = rec.natureSupport ||= new Map();
      for (const nature of rec.kn.natures.keys()) {
        if (!masks.has(nature)) masks.set(nature, {});
        const hp = masks.get(nature).hp ||= new Uint8Array(SPAN).fill(1);
        if (dryPair.refused.has(nature)) hp.fill(0);
      }
      return out;
    }
    if (wantConf !== null && dryPair.cand.confused !== wantConf) {
      noTrace('berry confusion');
      sync();
      if (!rec.chain) initChain(rec);
      for (const change of rec.pending.splice(0)) apply(rec, change, null);
      apply(rec, {
        same: true, gate: true, final: true, turn: battle.turn,
        what: `${named(rec)}'s ${effect.name} ${wantConf ? 'confused' : 'did not confuse'} it`,
        allow: () => false,
      }, null);
      if (atCut) state.ended = true;
    }
    return out;
  };

  // Transform and Imposter copy the other Pokemon's stats in `transformInto`,
  // so each copied stat stands on whatever the original stood on: nothing, for
  // one of the known side, and the hidden one's own Stat Points when the known
  // side copies it.
  recs.forEach(watchCopy);
  function watchCopy(rec) {
    const transformInto = rec.pokemon.transformInto;
    override(rec.pokemon, 'transformInto', function (pokemon, ...rest) {
      const from = byPokemon.get(pokemon);
      if (state.dry || state.ended || !from) return transformInto.call(this, pokemon, ...rest);
      if (training && (!rec.kn.known || from.kn.known || from.unmapped.has('spe') || from.deps.spe ||
          pokemon.transformed || couldBeDisguised(pokemon) || couldBeDisguised(this) ||
          liveSlots().some(slot => slot.kind === 'ability' && slot.rec === from))) {
        return transformInto.call(this, pokemon, ...rest);
      }
      const copied = !training && Object.fromEntries(MOVABLE.map(s => [s, depOf(from, s)]));
      const outer = writes;
      writes = [];
      let ok;
      try {
        ok = transformInto.call(this, pokemon, ...rest);
        return ok;
      } finally {
        const written = writes;
        writes = outer;
        // A known copier can give the EV reader an order the original
        // never showed. Follow one direct Speed write only. Any later
        // write sets unmapped again, even if its value is unchanged.
        if (training) {
          for (const [r, s] of written) r.unmapped.add(s);
          if (ok && written.filter(([r, s]) => r === rec && s === 'spe').length === 1 &&
              this.storedStats.spe === pokemon.storedStats.spe) {
            rec.deps.spe = { owner: from, stat: 'spe' };
            rec.unmapped.delete('spe');
          }
        } else for (const [r, s] of written) {
          const dep = r === rec ? copied[s] : null;
          if (r === rec) {
            // What the original's stat stood on, the original among it: an
            // average it took part in is its own Stat Points' too.
            const lent = new Set([...(from.lent[s] || []), from.id]);
            for (const d of dep ? depVars(dep) : []) lent.add(d.owner.id);
            lent.delete(r.id);
            r.lent[s] = lent;
          }
          if (dep && (!depVars(dep).length || ownAt(dep) === r.pokemon.storedStats[s])) {
            r.deps[s] = dep;
            r.unmapped.delete(s);
          } else {
            delete r.deps[s];
            r.unmapped.add(s);
            note(`Transform on ${named(r)}'s ${s}`, 'no one candidate value says what it copied, so what reads it is set aside');
          }
        }
      }
    });
  }

  // A Pokemon's highest stat, which the simulator's `getBestStat` picks for
  // whatever raises it - the boost after a knockout, a Paradox ability's
  // chosen stat - and the line that follows names. Named, it beats each of
  // the other four, and which of two wins is asked of `getBestStat` itself,
  // the other three at nothing, so its own order settles a tie. Each pair is
  // kept to the values that let the named stat win it: a pair tie of two flat
  // stats, a flat stat's values per key against Defence or Special Defence,
  // the keys where those two meet. Named means the scaffold's line, verified,
  // or the replay's own where the scaffold's is the first to differ, and only
  // in the stat; and only while all five stats stand on the Pokemon's own
  // Stat Points. The line must be one the asking effect prints itself, in the
  // same event: a boost already at +6 prints nothing, and a later line about
  // the same stat proves nothing about the pick.
  watchBest();
  function watchBest() {
    const BEST_STOP = /^\|(move|switch|drag|replace|cant|turn|upkeep)\|/;
    const statField = (parts, stat) => parts.findIndex((f, x) => x >= 3 && /^[a-z]+$/.test(f) && f.endsWith(stat));
    // Whether any line still to come, before the next action, names one of
    // its stats: if none does, the pick cannot be read and costs nothing.
    function bestAhead(rec, from) {
      let i = viewPos;
      while (i < view.length && view[i].at < from) i++;
      for (; i < view.length && !BEST_STOP.test(view[i].line); i++) {
        const entry = view[i];
        if (entry.at > prefix.cutoffAt) return false;
        const parts = entry.line.split('|');
        if (parts[2] === String(rec.pokemon) && MOVABLE.some(s => statField(parts, s) >= 0)) return true;
      }
      return false;
    }
    // The stat a line names in place of the scaffold's pick `real`: the pick,
    // verified, or at the cutoff the one stat that turns it into the replay's.
    function bestIn(rec, real, entry) {
      if (entry.at > prefix.cutoffAt) return null;
      const parts = entry.line.split('|');
      if (parts[2] !== String(rec.pokemon)) return null;
      const j = statField(parts, real);
      if (j < 0) return null;
      if (entry.at < prefix.cutoffAt) return real;
      for (const other of MOVABLE) {
        if (other === real) continue;
        const swapped = parts.map((f, x) => (x === j ? f.slice(0, -real.length) + other : f)).join('|');
        if (battleLines([swapped])[0] === prefix.observedLine) return other;
      }
      return null;
    }
    // The pick waiting for its line: read off each line the same event and
    // effect print, until one names it.
    let bestOpen = null;
    const add = battle.add;
    override(battle, 'add', function (...args) {
      const at = battle.log.length;
      const result = add.apply(this, args);
      if (!training && !state.dry && !state.ended && (HP_FIELD[args[0]] === 3 || (HP_FIELD[args[0]] && args[1]?.illusion))) {
        const rec = byPokemon.get(args[1]);
        // The exact and public amounts in a split have different indices.
        if (rec) for (let i = at; i < battle.log.length; i++) {
          printedHp.set(i, { rec, kind: args[0], raw: battle.log[i] });
        }
      }
      if (critAwait && !state.dry && !state.ended && battle.log.length > critAwait.damageAt) sync();
      const open = bestOpen;
      if (!open || battle.event !== open.event || battle.effect !== open.effect || state.dry || state.ended) return result;
      for (let i = viewPos; i < view.length && view[i].at <= at; i++) {
        if (view[i].at < at) continue;
        const best = bestIn(open.rec, open.real, view[i]);
        if (best) { bestOpen = null; open.narrow(best); break; }
      }
      return result;
    });
    let bestCount = 0;
    for (const rec of recs) {
      if (rec.kn.known) continue;
      const getBestStat = rec.pokemon.getBestStat;
      override(rec.pokemon, 'getBestStat', function (unboosted, unmodified) {
        const real = getBestStat.call(this, unboosted, unmodified);
        if (state.dry || state.ended) return real;
        bestOpen = null;
        if (!training) sync();
        if (state.ended) return real;
        const what = `${named(rec)}'s highest stat`;
        // Transforming copies the stats before the copied ability starts and
        // asks this, and says what they stand on only once it returns.
        if (this.transformed || MOVABLE.some(s => !plain(rec, s))) {
          note(what, 'a stat no longer stands on its own Stat Points, so it was not read');
          return real;
        }
        if (!bestAhead(rec, battle.log.length)) return real;
        if (training) {
          if (unmodified) {
            const apply = training.highest(rec, real, unboosted, getBestStat);
            if (apply) bestOpen = { rec, real, event: battle.event, effect: battle.effect,
              narrow: best => best === real && apply() };
          }
          return real;
        }
        if (rec.unpinned) {
          rec.needsNaturePass = true;
          return real;
        }
        // Which of two stats wins, for every pair of their values, asked now,
        // while the Pokemon stands as it did for the pick.
        const ord = bestCount++;
        const pairWins = independent(() => natureMemo(`best|${ord}|${rec.id}${passKey}`, () => guarded(() => {
          const wins = new Map();
          const zero = Object.fromEntries(MOVABLE.map(s => [s, 0]));
          for (const [x, y] of MOVABLE.flatMap((s, i) => MOVABLE.slice(i + 1).map(t => [s, t]))) {
            const w = new Uint8Array(SPAN * SPAN);
            for (let a = 0; a < SPAN; a++) {
              for (let b = 0; b < SPAN; b++) {
                const undo = patchAll([{ pokemon: rec.pokemon, stats: { ...zero, [x]: rec.stat(x, a), [y]: rec.stat(y, b) } }]);
                try { w[a * SPAN + b] = getBestStat.call(rec.pokemon, unboosted, unmodified) === x ? 1 : 0; } finally { undo(); }
              }
            }
            wins.set(`${x} ${y}`, w);
          }
          return wins;
        })), null);
        if (pairWins) bestOpen = { rec, real, event: battle.event, effect: battle.effect, narrow: best => narrowBest(rec, best, pairWins, what) };
        return real;
      });
    }
  }
  function narrowBest(rec, best, pairWins, what) {
    noTrace('highest stat');
    // `best`, worth `a`, beats `o`, worth `b`.
    const winsOver = (o) => {
      const ahead = MOVABLE.indexOf(best) < MOVABLE.indexOf(o);
      const w = pairWins.get(ahead ? `${best} ${o}` : `${o} ${best}`);
      const out = new Uint8Array(SPAN * SPAN);
      for (let a = 0; a < SPAN; a++) for (let b = 0; b < SPAN; b++) out[a * SPAN + b] = ahead ? w[a * SPAN + b] : 1 - w[b * SPAN + a];
      return out;
    };
    const wins = new Map(MOVABLE.filter(o => o !== best).map(o => [o, winsOver(o)]));
    const before = record ? measure(rec) : null;
    // The keys still alive: its HP chain's, or before any change moved its
    // HP, its knowledge's.
    const keys = () => (rec.chain ? [...rec.chain.keys()] : rec.knKeys);
    const dropKeys = (keep) => {
      if (rec.chain) for (const k of [...rec.chain.keys()]) { if (!keep(k)) rec.chain.delete(k); }
      else rec.knKeys = rec.knKeys.filter(keep);
    };
    for (const [o, w] of wins) {
      const won = (a, b) => w[a * SPAN + b] === 1;
      if (FLAT.includes(best) && FLAT.includes(o)) {
        const [x, y] = FLAT.indexOf(best) < FLAT.indexOf(o) ? [best, o] : [o, best];
        const m = new Uint8Array(SPAN * SPAN);
        for (let a = 0; a < SPAN; a++) for (let b = 0; b < SPAN; b++) if (won(a, b)) m[x === best ? a * SPAN + b : b * SPAN + a] = 1;
        const name = pairName(x, y);
        const had = rec.ties[name];
        let pairChanged = !had;
        if (had) {
          for (let i = 0; i < had.length; i++) {
            const next = had[i] & m[i];
            if (next !== had[i]) { had[i] = next; pairChanged = true; }
          }
        } else rec.ties[name] = m;
        if (pairChanged) rec.tieVer = (rec.tieVer || 0) + 1;
      } else if (FLAT.includes(best) || FLAT.includes(o)) {
        const [flat, keyed] = FLAT.includes(best) ? [best, o] : [o, best];
        const vsByD = Array.from({ length: SPAN }, (_, d) => {
          const vs = [];
          for (let v = 0; v < SPAN; v++) if (flat === best ? won(v, d) : won(d, v)) vs.push(v);
          return vs;
        });
        const byKey = new Map();
        const dim = KEY_DIM[keyed];
        for (const k of keys()) byKey.set(k, vsByD[dim[k]]);
        tie(rec, flat, byKey);
      } else {
        dropKeys(k => won(KEY_DIM[best][k], KEY_DIM[o][k]));
      }
    }
    const cut = record ? cutOf(rec, before) : null;
    if (cut) events.push({ turn: battle.turn, what: `${what}: ${best}`, cuts: [cut] });
  }

  // Speed tables in Champions formats depend only on the target's Speed-relevant
  // battle state, active field/side modifiers, active Pokemon abilities/volatiles
  // (e.g. Neutralizing Gas, Cloud Nine, Mega Sol), and live hidden equipment slots.
  // Used as an L2 cache behind per-pass `memo` so repeated turns, duplicate
  // updateSpeed/queue.sort calls, and Stage 2B swap passes reuse exact tables
  // (including `null` for stateful hidden speed effects) without re-running
  // `snapshot(battle)` or hidden probes.
  const MAX_SPEED_CACHE = 8192;
  const speedStateStore = !ev && !readTraining && pureCache
    ? (pureCache.__speedTables ||= new Map()) : null;
  const serEffectState = (obj) => {
    if (!obj) return '';
    for (const k in obj) {
      if (k !== 'id' && k !== 'target' && k !== 'effectOrder' && k !== 'battle') {
        return serState(obj, new Set(), true);
      }
    }
    return obj.id || '';
  };
  const hasOwnAny = (obj) => {
    if (!obj) return false;
    for (const _ in obj) return true;
    return false;
  };
  const speedCache = !speedStateStore ? null : {
    active: () => !checkingHidden && !hiddenTaint,
    get: key => speedStateStore.get(key),
    set: (key, val) => {
      if (checkingHidden || hiddenTaint || val === undefined) return;
      if (!speedStateStore.has(key) && speedStateStore.size >= MAX_SPEED_CACHE) evictOldest(speedStateStore);
      speedStateStore.set(key, val);
    },
    baseKey: (rec, readKind) => {
      const p = rec.pokemon;
      if (p.transformed) return null;
      ownReads++;
      try {
        const own = rec.kn.known ? '' : rec.ownStat('spe', p.species);
        const ivSpe = p.set.ivs?.spe ?? 31;
        if (readKind === 'raw') {
          return `raw|${battle.format.id}|${rec.id}|${p.species.id}|${p.level}|${ivSpe}|${p.storedStats.spe}|${own}`;
        }
        const b = p.boosts;
        const sideConds = hasOwnAny(p.side.sideConditions) ? Object.keys(p.side.sideConditions).sort().join(',') : '';
        const pseudo = hasOwnAny(battle.field.pseudoWeather) ? Object.keys(battle.field.pseudoWeather).sort().join(',') : '';
        const actP = battle.activePokemon;
        const actTag = actP ? `${actP.fullname}:${ownReadAbility(actP)}` : '';
        const eff = battle.effect;
        const effTag = eff ? `${eff.effectType}:${eff.id}` : '';
        const actives = [];
        for (const side of battle.sides) {
          for (const q of side.active) {
            if (!q || q.fainted) continue;
            const qVols = hasOwnAny(q.volatiles) ? Object.keys(q.volatiles).sort().join(',') : '';
            actives.push(
              `${side.id}${q.position}:${q.species.id}:${ownReadAbility(q)}:${ownReadItem(q)}:${q.transformed ? 1 : 0}:${q.abilityState?.[MOVED] ? 1 : 0}:${serEffectState(q.abilityState)}:${qVols}`
            );
          }
        }
        let hTag = 'H0';
        if (hiddenSlots.length) {
          const slots = liveSlotsNow(false);
          hTag = slots.length
            ? `H:${slots.map(s => `${s.rec.id}:${s.kind}:${s.ids.join(',')}`).join(';')}`
            : 'H1';
        }
        const pVols = hasOwnAny(p.volatiles) ? serState(p.volatiles, new Set(), true) : '';
        return [
          'act', battle.format.id, rec.id,
          p.species.id, p.level, ivSpe, p.storedStats.spe, own,
          p.status, `${b.atk},${b.def},${b.spa},${b.spd},${b.spe},${b.accuracy},${b.evasion}`,
          ownReadItem(p), ownReadAbility(p), `${p.isActive ? 1 : 0}${p.fainted ? 1 : 0}`,
          pVols,
          serEffectState(p.abilityState),
          p.abilityState?.[MOVED] ? 1 : 0,
          serEffectState(p.itemState),
          sideConds, battle.field.weather, battle.field.terrain, pseudo,
          actTag, effTag, actives.join('|'), hTag,
        ].join('#');
      } finally {
        ownReads--;
      }
    },
  };

  // Speed and priority under items and abilities the log never showed
  // (`speed.mjs`): each read under every one that bears on it.
  const speed = ev ? null : attachSpeed(battle, {
    state, sync, memo, natureMemo, readNature, guarded, recs, byPokemon, byIdent, view, prefix, record, events, label: named, measure, cutOf, note, depOf, ownValue,
    unmaskedAfter, frames, passKey, hidden: hiddenForSpeed, couldBeDisguised, speedCache, checkRow,
  });
  // The speed orders the last `finish` read, handed on so later rounds keep
  // them between the two Pokemon and not only as bounds on each.
  let speedOrders = [];

  /**
   * Whole-chain consistency across sequential hits on the same Substitute:
   * a holder key and each hit's attacking stat survive together only when some
   * sequence of Substitute remainders starts at `hold`, stays positive after
   * every hit that held and reaches the final hit's outcome.
   */
  function subBackward(cutRecs, keepLinks, scope = null) {
    let moved = false;
    for (const track of allSubTracks) {
      if (track.steps.length < 2) continue;
      const T = track.holder;
      if ((scope && !scope.has(T)) || !T.chain) continue;
      const steps = track.steps;
      const m = steps.length;
      const meta = steps.map((st) => {
        const { hit, change } = st;
        const viaAllow = viaAliveOf(change.via);
        const siMask = sourceMaskOf(change);
        const S = hit.S;
        const sMaxes = hit.sourceHp && S.chain ? new Set([...S.chain.keys()].map(ks => maxHp(S, KEY_HP[ks]))) : null;
        const membersOf = si => (hit.sMembers ? hit.sMembers[si] : [hit.sStates[si]]);
        const sOk = hit.sStates.map((s, si) => {
          if (!s) return true;
          if (siMask && !siMask[si]) return false;
          return membersOf(si).some(mem => !sMaxes || mem[0] === null || sMaxes.has(mem[0]));
        });
        const tExtraIdx = change.sourceStates
          ? (change.extras || []).findIndex(ex => ex.owner === T.id && FLAT.includes(ex.stat))
          : -1;
        const tExtraStat = tExtraIdx >= 0 ? change.extras[tExtraIdx].stat : null;
        const siExtraVals = tExtraStat
          ? change.sourceStates.map((_, si) => [...new Set(membersOf(si).map(tup => tup[2 + tExtraIdx]))])
          : null;
        const heldExtra = tExtraStat ? T.ties[tExtraStat] : null;
        const tied = tiedStat(T, change);
        return {
          viaAllow, sOk, tied, heldTie: tied ? T.ties[tied] : null,
          siExtraVals, heldExtra,
          okVia: change.via ? new Uint8Array(SPAN) : null,
          pairCache: new Map(),
        };
      });
      // Reuse a mask for keys with the same initial remainder and the same
      // damage rows. Key-specific HP reads and ties use the ordinary walk.
      let joint;
      if (keepLinks && !T.unpinned && steps.every(({ hit, change, histIndex }, q) => !hit.targetHp && !change.uncertain
        && !change.unpinned && T.history[histIndex]?.change === change && !meta[q].heldTie && !meta[q].heldExtra)) {
        const ids = steps.map(({ change: { via } }) => via && via.rec !== T && !via.rec.unpinned ? `${via.rec.id}|${jointStat(via)}` : null);
        const repeated = ids.find((id, q) => id && ids.indexOf(id) !== q);
        if (repeated) {
          const first = ids.indexOf(repeated);
          const live = maskOf(meta[first].viaAllow);
          const tracked = ids.map(id => id === repeated);
          const covered = steps.reduce((mask, { hit }, q) => tracked[q]
            ? maskAnd(mask, hit.aVals.reduce((values, v) => maskOr(values, maskBit(v)), 0)) : mask, live);
          if (covered) joint = { via: steps[first].change.via, live, unread: live - covered, tracked, masks: new Map() };
        }
      }
      // When all step pairs are cached by defence, the forward and reverse
      // walks depend only on those defences and the initial remainder. Their
      // contribution to each okVia is a union, so one walk covers the whole
      // group. Still project its verdict and any joint mask to every key.
      const byRemainder = steps.every(({ hit }, q) => !hit.targetHp && !meta[q].heldTie && !meta[q].heldExtra)
        ? new Map() : null;
      const def = track.dims.has('def') ? KEY_DIM.def : null;
      const spd = track.dims.has('spd') ? KEY_DIM.spd : null;
      let jointWork = MAX_SUB_JOINT_WORK;
      const stepPairs = (q, k, hp) => {
        const st = steps[q];
        const { hit } = st;
        const info = meta[q];
        const d = KEY_DIM[hit.def][k];
        const hs = hit.targetHp ? (T.history[st.histIndex]?.pre.get(k) || []) : [null];
        if (!hs.length) return { pairs: [], covered: false };
        const ck = !hit.targetHp && !info.heldTie && !info.heldExtra ? d : null;
        if (ck !== null && info.pairCache.has(ck)) return info.pairCache.get(ck);
        const out = [];
        const seen = new Set();
        let covered = true;
        for (const a of hit.aVals) {
          if (info.viaAllow && !info.viaAllow[a]) continue;
          if (info.heldTie && !tieHas(info.heldTie, k, a)) continue;
          for (let si = 0; si < hit.sStates.length; si++) {
            if (!info.sOk[si]) continue;
            if (info.heldExtra && !info.siExtraVals[si].some(ev => tieHas(info.heldExtra, k, ev))) continue;
            for (const h of hs) {
              const row = hit.rowAt(a, d, hit.targetHp ? hp : null, h, si);
              if (!row) { covered = false; continue; }
              for (const value of row) {
                const x = subDmgOf(value);
                const key = a * HP_BITS + (x === null ? HP_BITS - 1 : Math.min(HP_BITS - 2, x));
                if (seen.has(key)) continue;
                seen.add(key);
                out.push([a, x]);
              }
            }
          }
        }
        const result = { pairs: out, covered };
        if (ck !== null) info.pairCache.set(ck, result);
        return result;
      };
      for (const k of [...T.chain.keys()]) {
        const hp = KEY_HP[k];
        const s0 = track.hold.owner ? track.hold.at(hp) : track.hold.start;
        if (!(s0 > 0)) { T.chain.delete(k); cutRecs.add(T); moved = true; continue; }
        const key = (s0 * SPAN + (def?.[k] ?? 0)) * SPAN + (spd?.[k] ?? 0);
        const earlier = byRemainder?.get(key);
        if (earlier !== undefined && !VERIFY_ROWS) {
          if (earlier === -1) { T.chain.delete(k); cutRecs.add(T); moved = true; }
          else if (joint?.masks.has(earlier)) joint.masks.set(k, joint.masks.get(earlier));
          continue;
        }
        const reach = new Array(m);
        reach[0] = [s0];
        const pairsAt = new Array(m);
        let covered = true;
        let dead = false;
        for (let q = 0; q < m; q++) {
          const row = stepPairs(q, k, hp);
          const pairs = row.pairs;
          covered &&= row.covered;
          pairsAt[q] = pairs;
          if (q < m - 1) {
            const prev = reach[q];
            const mark = new Uint8Array(prev[prev.length - 1] + 1);
            for (const rem of prev) {
              for (const [, x] of pairs) {
                if (x === null) mark[rem] = 1;
                else if (rem - x >= 1) mark[rem - x] = 1;
              }
            }
            const next = [];
            for (let s = 1; s < mark.length; s++) if (mark[s]) next.push(s);
            if (!next.length) { dead = true; break; }
            reach[q + 1] = next;
          } else {
            const broke = steps[q].broke;
            const prev = reach[q];
            const thresh = broke ? prev[0] : prev[prev.length - 1];
            if (!pairs.some(([, x]) => ((x !== null && x >= thresh) === broke))) dead = true;
          }
        }
        if (earlier === undefined) byRemainder?.set(key, dead ? -1 : k);
        else if ((earlier === -1) !== dead) throw new Error('VERIFY_ROWS: substitute path differs within a defence group');
        if (dead) {
          T.chain.delete(k);
          cutRecs.add(T);
          moved = true;
          continue;
        }
        if (joint && covered) {
          let mask = earlier === undefined ? undefined : joint.masks.get(earlier);
          if (earlier === undefined && jointWork > 0) {
            const groupedAt = pairsAt.map((pairs, q) => {
              const byDamage = new Map();
              for (const [v, damage] of pairs) {
                const d = damage ?? 0;
                byDamage.set(d, joint.tracked[q] ? maskOr(byDamage.get(d) || 0, maskBit(v)) : ALL_VALUES);
              }
              return [...byDamage];
            });
            jointWork -= groupedAt.reduce((cost, pairs, q) => cost + pairs.length * reach[q].length, 0);
            if (jointWork >= 0) {
              mask = maskOr(joint.unread, repeatedSubSupport(groupedAt, reach, steps[m - 1].broke, s0));
            }
          }
          if (mask !== undefined && mask !== joint.live) joint.masks.set(k, mask);
        }
        let needBefore = new Uint8Array(s0 + 1);
        {
          const last = steps[m - 1];
          const okVia = meta[m - 1].okVia;
          for (const [a, x] of pairsAt[m - 1]) {
            let fits = false;
            for (const rem of reach[m - 1]) {
              if (((x !== null && x >= rem) === last.broke)) {
                needBefore[rem] = 1;
                fits = true;
              }
            }
            if (fits && okVia) okVia[a] = 1;
          }
        }
        for (let q = m - 2; q >= 0; q--) {
          const needAfter = needBefore;
          needBefore = new Uint8Array(s0 + 1);
          const okVia = meta[q].okVia;
          for (const [a, x] of pairsAt[q]) {
            let fits = false;
            for (const rem of reach[q]) {
              const after = x === null ? rem : rem - x;
              if (after >= 1 && after <= s0 && needAfter[after]) {
                needBefore[rem] = 1;
                fits = true;
              }
            }
            if (fits && okVia) okVia[a] = 1;
          }
        }
      }
      if (joint?.masks.size) subJoints.push({ via: joint.via, holder: T, masks: joint.masks });
      for (let q = 0; q < m; q++) {
        if (meta[q].okVia && narrowVia(steps[q].change.via, meta[q].okVia)) moved = true;
      }
    }
    return moved;
  }

  /** What the backward walk removed, as one event per Pokemon. */
  function wholePaths() {
    // A per-nature pass only uses `natureOf`'s own record and cuts. Restrict
    // the backward walk to the exact undirected component of `natureOf` over
    // cross-Pokemon history and substitute links so unrelated Pokemon are not
    // walked repeatedly on every nature subpass.
    let wholeScope = null;
    if (natureOf !== null && !exact && !keepJoints && !record) {
      const target = byId.get(natureOf);
      if (target) {
        const adj = new Map();
        const link = (a, b) => {
          if (!a || !b || a === b) return;
          let sa = adj.get(a); if (!sa) adj.set(a, sa = new Set()); sa.add(b);
          let sb = adj.get(b); if (!sb) adj.set(b, sb = new Set()); sb.add(a);
        };
        const linkChange = (rec, c) => {
          if (!c) return;
          if (c.via?.rec) link(rec, c.via.rec);
          if (c.spanVictim) link(rec, c.spanVictim);
          if (c.victim) link(rec, c.victim);
          if (c.dealtBy) link(rec, c.dealtBy);
          if (c.pair?.partner) link(rec, c.pair.partner);
          if (c.extras) for (const ex of c.extras) link(rec, byId.get(ex.owner));
          if (c.backSlot) for (const r of recs) if (r.side === c.backSlot[0]) link(rec, r);
          if (c.shareOf) for (const r of recs) link(rec, r);
        };
        for (const rec of recs) for (const { change } of rec.history) linkChange(rec, change);
        for (const track of allSubTracks) {
          if (track.steps.length < 2) continue;
          const T = track.holder;
          for (const st of track.steps) {
            link(T, st.hit?.S);
            linkChange(T, st.change);
          }
        }
        const comp = new Set([target]);
        const q = [target];
        while (q.length) {
          const cur = q.pop();
          for (const nxt of adj.get(cur) || []) {
            if (!comp.has(nxt)) { comp.add(nxt); q.push(nxt); }
          }
        }
        if (recs.some(r => r.history.length && !comp.has(r))) wholeScope = comp;
      }
    }
    const scopedRecs = wholeScope ? recs.filter(r => wholeScope.has(r)) : recs;
    const before = record ? new Map(scopedRecs.filter(recordFor).map(rec => [rec, measure(rec)])) : null;
    for (const rec of scopedRecs) {
      for (const h of rec.history) {
        delete h.backEnterOk;
        delete h.backGroup;
      }
    }
    for (let pass = 0; pass < 16; pass++) {
      if (pass > 0) pruneForward(scopedRecs, allowed, sourceMaskOf, !exact && !VERIFY_TRACE);
      const cutRecs = new Set();
      const subMoved = subBackward(cutRecs, pass === 0 && keepJoints && prefix.verifiedAll, wholeScope);
      const { moved, diedMidway } = backward(scopedRecs, { exact, byId, allowed, narrowVia, sourceMaskOf, VERIFY_TRACE, VERIFY_ROWS });
      for (const rec of scopedRecs) {
        if (!rec.chain) continue;
        if (rec.pathGroups && rec.chain instanceof KeyChain && rec.chain.groups) {
          if (rec.pathGroups.length < rec.chain.groups.length) {
            rec.chain = new KeyChain(rec.pathGroups.map(a => a.root));
            cutRecs.add(rec);
          }
          continue;
        }
        if (!rec.pathKeys) continue;
        for (const k of rec.chain.keys()) {
          if (!rec.pathKeys.has(k)) { rec.chain.delete(k); cutRecs.add(rec); }
        }
      }
      const dimCut = cutRecs.size > 0 && scopedRecs.some(r => r.history.some(({ change }) =>
        (change.via?.dim && cutRecs.has(change.via.rec))
        || (change.spanVictim && cutRecs.has(change.spanVictim))
        || (change.sourceStates && (cutRecs.has(change.dealtBy)
          || (change.extras || []).some(ex => !FLAT.includes(ex.stat) && cutRecs.has(byId.get(ex.owner)))))));
      if (!subMoved && !moved && !diedMidway && !dimCut) break;
    }
    if (!record) return;
    const cuts = scopedRecs.map(rec => cutOf(rec, before.get(rec))).filter(Boolean);
    if (cuts.length) {
      events.push({ turn: battle.turn, what: 'every turn at once - recoil, attacker HP and later displays checked against earlier hits', cuts });
    }
  }

  return {
    state,
    paths: raw => exactPaths(raw, recs, byId, unprovedAt),
    buildTrace(preRaw, prefixObj, out) {
      if (!traceable || !baseKnowledge || allSubTracks.length) return null;
      const cleanSteps = traceSteps.map((s) => {
        if (s.kind === 'init') return s;
        return {
          kind: 'apply',
          recIdx: s.recIdx,
          token: s.token,
          survived: s.survived,
          change: { ...s.change, feedsDealt: !!s.origChange.feedsDealt },
        };
      });
      const recMeta = recs.map((rec, i) => ({
        id: rec.id,
        exact: rec.exact,
        hpTable: rec.hpTable,
        shown: rec.shown.slice(),
        needsNaturePass: out.recs[i].needsNaturePass,
        lent: out.recs[i].lent,
        partners: out.recs[i].partners,
        hitPartners: out.recs[i].hitPartners,
      }));
      return {
        pre: preRaw,
        prefix: prefixObj,
        prefixVerifiedAll: !!prefixObj.verifiedAll,
        prefixCutoff: prefixObj.cutoffAt,
        prefixObserved: prefixObj.observedLine,
        unprovedAt,
        baseKnowledge,
        recMeta,
        traceSteps: cleanSteps,
        orders: out.orders,
        scaffoldOrders: out.scaffoldOrders,
        cutoffSpeeds: out.cutoffSpeeds,
        checks: out.checks,
        cutoff: out.cutoff,
        coupled: out.coupled,
        reach: out.reach,
        hpOnly: out.hpOnly,
        pure: pureCache.__pure,
      };
    },
    finish() {
      sync();
      state.ended = true;
      // A change already settled against a line the log shows stands even when
      // its own Pokemon's display lies past the cutoff.
      for (const rec of recs) {
        const last = rec.pending.findLastIndex(c => c.final);
        for (const c of rec.pending.splice(0, last + 1)) apply(rec, c, null);
      }
      // A lookahead (`lenient`) only steers a guess: the walk back over every
      // turn, which settles what later displays say of earlier hits, is the
      // costliest part of a pass and is left to the passes that prove.
      if (ev) return;
      if (!lenient) wholePaths();
      speedOrders = speed.rules();
      speed.apply(speedOrders);
      for (const rec of recs) {
        if (!rec.chain || !Object.keys(rec.ties).length) continue;
        const sup = supported(rec.chain.keys(), rec.flat, rec.ties);
        if (sup.keys.length < rec.chain.size) {
          const keep = new Uint8Array(KEYS);
          for (let i = 0; i < sup.keys.length; i++) keep[sup.keys[i]] = 1;
          for (const k of [...rec.chain.keys()]) if (!keep[k]) rec.chain.delete(k);
        }
        for (const x of FLAT) rec.flat[x] = sup.dom[x];
      }
    },
    result() {
      state.watchReal('the result');
      // An unresolved question outside a registered proof leaves its
      // dependencies unknown, so there is no evidence to return.
      if (hiddenTaint) {
        count('passes an unshown item or ability bore on');
        return {
          recs: recs.map(rec => ({
            id: rec.id,
            keys: maskKeys(rec.kn.keys),
            flat: rec.kn.known ? rec.flat : { atk: rec.kn.dom.atk.slice(), spa: rec.kn.dom.spa.slice(), spe: rec.kn.dom.spe.slice() },
            ties: Object.fromEntries(Object.entries(rec.kn.ties || {}).map(([x, t]) => [x, t.slice()])),
            seen: !!rec.chain,
            needsNaturePass: false,
            lent: [],
            partners: [],
            hitPartners: [],
          })),
          orders: [],
          scaffoldOrders: [],
          cutoffSpeeds: [],
          events: [],
          checks: [],
          cutoff: prefix.cutoffAt === Infinity ? null : { turn: prefix.turn, observed: prefix.observedLine },
          hiddenTaint: true,
          ...(keepJoints ? { joints: [] } : {}),
        };
      }
      return {
        recs: recs.map(rec => ({
          id: rec.id,
          keys: rec.chain ? (rec.chain instanceof KeyChain ? rec.chain.toKeys() : [...rec.chain.keys()]) : rec.knKeys,
          flat: rec.flat,
          ties: rec.ties,
          seen: !!rec.chain,
          needsNaturePass: !!rec.needsNaturePass,
          ...(rec.natureSupport && { natureSupport: rec.natureSupport }),
          ...(rec.refusedAbilities && { refusedAbilities: rec.refusedAbilities }),
          lent: [...new Set([...Object.values(rec.lent).flatMap(x => [...x]), ...rec.hpLent, ...rec.coupled])],
          partners: [...new Set([...Object.values(rec.lent).flatMap(x => [...x]), ...rec.hpLent, ...rec.coupled, ...rec.partners])],
          hitPartners: [...rec.hitPartners],
        })),
        // In the order they were applied: every HP event as the battle ran, then
        // the whole-path check, then speed order, which needs every turn's sort.
        orders: speedOrders.map(r => ({
          fast: r.fast.id, slow: r.slow.id, tf: packSpeedTable(r.tf), ts: packSpeedTable(r.ts),
          ...(r.actors ? { actors: r.actors } : {}),
          ...(r.tfByNature ? { tfByNature: packNatureTables(r.tfByNature) } : {}),
          ...(r.tsByNature ? { tsByNature: packNatureTables(r.tsByNature) } : {}),
          ...(r.strict ? { strict: true } : {}), turn: r.turn, ...unmark(r.what || ''),
        })),
        // The order the rebuild itself ran in: no evidence, only what a guess must keep for its dice to play again.
        scaffoldOrders: (speed?.scaffold() || []).map(r => ({
          fast: r.fast.id, slow: r.slow.id, tf: packSpeedTable(r.tf), ts: packSpeedTable(r.ts),
          ...(r.tfByNature ? { tfByNature: packNatureTables(r.tfByNature) } : {}),
          ...(r.tsByNature ? { tsByNature: packNatureTables(r.tsByNature) } : {}),
          ...(r.strict ? { strict: true } : {}), turn: r.turn,
        })),
        cutoffSpeeds: speed?.cutoff() || [],
        ...(natureOf !== null && { natureRead }),
        events: events.map(e => ({ ...e, ...unmark(e.what) })),
        checks: checks.map(c => ({ ...c, ...unmark(c.what) })),
        cutoff: prefix.cutoffAt === Infinity ? null : { turn: prefix.turn, observed: prefix.observedLine },
        ...snapshotJointResult(keepJoints, recs, prefix.verifiedAll, allowed, viaAliveOf, sourceMaskOf, subJoints),
      };
    },
  };
}

return { evidencePass, trainingEvidence, replayRaw, NATURE_STATS, NATURE_ITSELF, SURVIVAL };
}
