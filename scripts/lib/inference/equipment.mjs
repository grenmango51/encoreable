/** Observe the simulator's equipment questions in both the trial search and
 * the guarded closed-sheet evidence runs. The latter must see every read. */
import { createRequire } from 'module';
import { rememberEmptyHandlers } from '../reconstruct.mjs';
const { Battle, Pokemon, toID } = createRequire(import.meta.url)('pokemon-showdown');

// Exact items and abilities that Showdown's own `Pokemon#isGrounded`,
// `Pokemon#ignoringItem` and `Battle#suppressingAbility` can read. Verified
// against the pinned simulator's function sources so an upstream change falls
// back to the wildcard `#grounded`.
const GROUNDED_META = (() => {
  const gSrc = String(Pokemon.prototype.isGrounded);
  const iSrc = String(Pokemon.prototype.ignoringItem);
  const sSrc = String(Battle.prototype.suppressingAbility);
  const ok = /item\s*===\s*["']ironball["']/.test(gSrc)
    && /item\s*!==\s*["']airballoon["']/.test(gSrc)
    && !/\b(?:getItem|runEvent|singleEvent)\b/.test(gSrc)
    && (gSrc.match(/\bitem\b/g) || []).length <= 4
    && /hasAbility\s*\(\s*["']klutz["']\s*\)/.test(iSrc)
    && !/\b(?:runEvent|singleEvent)\b/.test(iSrc)
    && /hasItem\s*\(\s*["']Ability Shield["']\s*\)/.test(sSrc)
    && !/\b(?:runEvent|singleEvent)\b/.test(sSrc);
  if (!ok) return null;
  const items = new Set(['ironball', 'airballoon', 'abilityshield', 'heavydutyboots']);
  const abilities = new Set(['klutz']);
  for (const m of gSrc.matchAll(/hasAbility\s*\(\s*(\[[^\]]+\]|["'][^"']+["'])/g)) {
    for (const q of m[1].matchAll(/["']([^"']+)["']/g)) abilities.add(toID(q[1]));
  }
  return { items: [...items], abilities: [...abilities] };
})();

// The direct item read in isGrounded is used only in literal
// comparisons. Account for every use of the local before letting
// the evidence reader replace a wildcard with these names. Nested
// reads in hasType, ignoringItem and other calls stay instrumented.
export const groundingItemReads = (() => {
  if (!GROUNDED_META) return null;
  const src = String(Pokemon.prototype.isGrounded);
  const local = /const item = this\.ignoringItem\(\) \? ["']["'] : this\.item;/;
  if (!local.test(src)) return null;
  const rest = src.replace(local, '').replace(/\bitem (?:===|!==) ["'](\w+)["']/g,
    (test, id) => GROUNDED_META.items.includes(id) ? '' : test);
  return /\bitem\b/.test(rest) ? null : GROUNDED_META.items.map(id => '#item:' + id);
})();

export function rosterIndexOf(pokemon) {
  if (!pokemon?.side) return -1;
  const idx = pokemon.side.team?.indexOf(pokemon.set);
  return idx >= 0 ? idx : pokemon.side.pokemon.indexOf(pokemon);
}

const eventsByEffect = new WeakMap();

// Look at the effect and its condition. Share only the immutable names,
// never a verdict about the events a particular replay asked for.
function eventNames(effect) {
  let names = eventsByEffect.get(effect);
  if (!names) {
    names = [];
    for (const part of [effect, effect.condition]) {
      if (!part) continue;
      for (const key of Object.keys(part)) {
        if (key.startsWith('on') && key.length > 2) names.push(key.slice(2));
      }
    }
    if (Object.isFrozen(effect) && Object.isFrozen(effect.condition)) eventsByEffect.set(effect, names);
  }
  return names;
}

export function effectMatchesLooked(dex, field, val, looked, { direct = false } = {}) {
  if (!looked || !looked.size) return false;
  if (!val) return true;
  const eff = field === 'item' ? dex.items.get(val) : dex.abilities.get(val);
  if (!eff?.exists) return false;
  if (looked.has(`#${field}:${eff.id}`)) return true;
  // A wildcard or groundedness read still demands a trial. Neither
  // singles out a particular item for higher priority.
  if (!direct && (looked.has(`#${field}:*`) || looked.has('#grounded'))) return true;
  for (const name of eventNames(eff)) if (looked.has(name)) return true;
  return false;
}

// The event a handler's name stands for, cut from each name once.
const eventByName = new Map();
function eventOf(name) {
  let event = eventByName.get(name);
  if (event === undefined) {
    const text = String(name || '');
    eventByName.set(name, event = text.startsWith('on') ? text.slice(2) : text);
  }
  return event;
}

/**
 * What Showdown asks each Pokemon's equipment for, recorded through `sink(pid,
 * name)`: every handler looked up for it (by event), every singleEvent on it,
 * `hasItem`/`hasAbility` asks (`#item:<id>`, `#item:*`), groundedness, and a
 * direct read of its item while a move runs outside handler dispatch. One
 * instrumentation for every closed run that reads it: install it on the battle
 * at its start, then hook each Pokemon once the teams are in.
 */
export function installClosedLookups(battle, sink, { exactGrounded = false } = {}) {
  const misses = rememberEmptyHandlers(battle, !!globalThis.process?.env?.ENCOREABLE_VERIFY_PROBES);
  let inMove = 0;
  let dispatching = 0;
  const wrapDispatch = fn => function (...args) {
    dispatching++;
    try { return fn.apply(this, args); } finally { dispatching--; }
  };
  const origUseMove = battle.actions.useMove;
  battle.actions.useMove = function (...args) {
    inMove++;
    try { return origUseMove.apply(this, args); } finally { inMove--; }
  };
  const looked = (pokemon, callbackName) => {
    if (!pokemon?.side) return;
    const idx = rosterIndexOf(pokemon);
    if (idx < 0) return;
    const pid = `${pokemon.side.id}:${idx}`;
    sink(pid, eventOf(callbackName));
    if (callbackName === 'onSwitchIn') sink(pid, 'Start');
  };
  misses.skipped = looked;
  const origFind = battle.findPokemonEventHandlers;
  battle.findPokemonEventHandlers = function (pokemon, callbackName, getKey) {
    looked(pokemon, callbackName);
    dispatching++;
    try { return origFind.call(this, pokemon, callbackName, getKey); } finally { dispatching--; }
  };
  battle.findEventHandlers = wrapDispatch(battle.findEventHandlers);
  battle.getCallback = wrapDispatch(battle.getCallback);
  const origSingle = battle.singleEvent;
  battle.singleEvent = function (eventid, effect, ...rest) {
    const holder = rest[1]?.side ? rest[1] : rest[0]?.target;
    if (holder?.side) {
      const idx = rosterIndexOf(holder);
      if (idx >= 0) sink(`${holder.side.id}:${idx}`, eventid);
    }
    return origSingle.call(this, eventid, effect, ...rest);
  };
  const hookMon = (mon, pid) => {
    mon.ignoringItem = wrapDispatch(mon.ignoringItem);
    const origHasItem = mon.hasItem;
    mon.hasItem = function (item) {
      if (Array.isArray(item)) for (const x of item) sink(pid, `#item:${toID(x)}`);
      else if (item) sink(pid, `#item:${toID(item)}`);
      else sink(pid, '#item:*');
      dispatching++;
      try { return origHasItem.call(this, item); } finally { dispatching--; }
    };
    const origHasAbil = mon.hasAbility;
    mon.hasAbility = function (ability) {
      if (Array.isArray(ability)) for (const x of ability) sink(pid, `#ability:${toID(x)}`);
      else if (ability) sink(pid, `#ability:${toID(ability)}`);
      else sink(pid, '#ability:*');
      dispatching++;
      try { return origHasAbil.call(this, ability); } finally { dispatching--; }
    };
    const origGrounded = mon.isGrounded;
    mon.isGrounded = function (neg = false) {
      dispatching++;
      let res;
      try { res = origGrounded.call(this, neg); } finally { dispatching--; }
      const ungroundedByVarEquip = !res && (this.item === 'airballoon'
        || ((this.ability === 'levitate' || this.ability === 'eelevate')
          && Object.keys(this.species?.abilities || {}).length > 1));
      if (exactGrounded && GROUNDED_META && !ungroundedByVarEquip) {
        for (let i = 0; i < GROUNDED_META.items.length; i++) sink(pid, `#item:${GROUNDED_META.items[i]}`);
        for (let i = 0; i < GROUNDED_META.abilities.length; i++) sink(pid, `#ability:${GROUNDED_META.abilities[i]}`);
      } else {
        sink(pid, '#grounded');
      }
      return res;
    };
    const itemDesc = Object.getOwnPropertyDescriptor(mon, 'item');
    if (itemDesc && 'value' in itemDesc) {
      let curItem = itemDesc.value;
      Object.defineProperty(mon, 'item', {
        configurable: true, enumerable: itemDesc.enumerable,
        get() {
          if (inMove > 0 && dispatching === 0) sink(pid, '#item:*');
          return curItem;
        },
        set(v) { curItem = v; },
      });
    }
  };
  // A read of the closed run's own, which Showdown did not ask for.
  const quietly = fn => {
    dispatching++;
    try { return fn(); } finally { dispatching--; }
  };
  return { hookMon, quietly };
}

const ITEM_EQUIV_IGNORE = new Set([
  'id', 'name', 'num', 'gen', 'desc', 'shortDesc', 'exists', 'effectType',
  'fullname', 'spritenum', 'isNonstandard', 'rating', 'tags',
]);
const ITEM_EQUIV_UNSAFE = /\b(?:add|useItem|eatItem|setItem|addVolatile|effect|effectState|item\.id|item\.name)\b/;
const ITEM_EQUIV_CACHE = new WeakMap();

/**
 * Group items that Showdown's own dex gives identical mechanics: every
 * handler and non-cosmetic property (including Fling, Natural Gift and
 * priorities) matches byte for byte, with no condition object and no handler
 * that prints, consumes, mutates state or reads item identity. Returns
 * Map<itemId, equivKey> containing only groups of size >= 2.
 */
export function itemEquivMap(dex) {
  let out = ITEM_EQUIV_CACHE.get(dex);
  if (out) return out;
  const bySig = new Map();
  for (const item of dex.items.all()) {
    if (!item?.exists) continue;
    const keys = Object.keys(item).filter(k => !ITEM_EQUIV_IGNORE.has(k)).sort();
    if (!keys.some(k => k.startsWith('on') && item[k] != null)) continue;
    let unsafe = false;
    const parts = [];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = item[k];
      if (v === undefined || v === false || v === '') continue;
      if (typeof v === 'function') {
        const s = String(v);
        if (ITEM_EQUIV_UNSAFE.test(s)) { unsafe = true; break; }
        parts.push([k, s]);
      } else if (k === 'condition' && v && typeof v === 'object') {
        unsafe = true;
        break;
      } else {
        parts.push([k, v]);
      }
    }
    if (unsafe) continue;
    const sig = JSON.stringify(parts);
    let ids = bySig.get(sig);
    if (!ids) { ids = []; bySig.set(sig, ids); }
    ids.push(item.id);
  }
  out = new Map();
  let groupId = 0;
  for (const ids of bySig.values()) {
    if (ids.length < 2) continue;
    const key = ++groupId;
    for (let i = 0; i < ids.length; i++) out.set(ids[i], key);
  }
  ITEM_EQUIV_CACHE.set(dex, out);
  return out;
}
