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

import { battleLines, firstDivergence } from '../protocol.mjs';
import { install } from '../rng-control.mjs';
import {
  HP_FIELD, ROLLS, SOFT_PRETURN, cloneMove, couldDisguise, hpRank, identName, identSide, override, restoreItems as restoreItemsAsTaken,
  restoreMove, sameButHp, saveLog, snapItems as snapItemsAsTaken, setsIllusion, splitTurns, withDice,
} from '../reconstruct.mjs';
import {
  FLAT, KEYS, KEY_DIM, KEY_HP, SPAN, STAT_IDS, aliveOf, fullEvs, maskKeys, newTie, orderSpeeds, packBits, pairName, rangesOfValues, spreadCount,
  supported, tieHas, tieWords, valuesOf,
} from './knowledge.mjs';
import { attachSpeed } from './speed.mjs';
import { bigHit, count, costing, damageReading, eventsNow } from './census.mjs';

const require = createRequire(import.meta.url);
const { BattleStream, Side, toID } = require('pokemon-showdown');

// The simulator asks of every Pokemon on the field whether it has HP left -
// `Side.allies` keeps those that do - at nearly every event it runs. That says
// nothing about how much: a read of HP made inside it is not counted as a damage
// calculation reading HP, for every HP state a row is handed is at least 1
// (one that is not is never merged with another).
let livenessDepth = 0;
{
  const allies = Side.prototype.allies;
  Side.prototype.allies = function (all, ...rest) {
    if (all) return allies.call(this, all, ...rest);
    livenessDepth++;
    try { return allies.call(this, all, ...rest); } finally { livenessDepth--; }
  };
}

const HP_BITS = 4096;
const INV_SPAN = 1 / SPAN;
let zeroBuf = new Uint8Array(65536);
const zeroBytes = (n) => {
  if (n > zeroBuf.length) zeroBuf = new Uint8Array(Math.max(n, zeroBuf.length * 2));
  return zeroBuf.subarray(0, n);
};
// A check of the memoised damage rows, never a verdict (`dryRow`'s callers).
const VERIFY_ROWS = !!globalThis.process?.env?.ENCOREABLE_VERIFY_ROWS;
// The hidden items and abilities a dry run is being asked under right now
// (`withHidden`): putting a Pokemon's items back as a snapshot took them puts
// the one asked under back, fresh, not the rebuild's.
const hiddenInForce = [];
// Reads of a Pokemon's item or ability made here, not by the simulator: never
// counted as the simulator asking it (`attachInference`'s read watch).
let ownReads = 0;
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
// under the scaffold's set. Keep their answers in separate caches.
const HIDDEN_CACHE = Symbol('hidden evidence');
const UNRESOLVED_DRY = Symbol('dry answer depends on hidden equipment');
// A check of the hidden alternatives' shortcut, never a verdict: every row read
// under the alternatives that bore on it is checked to hold what each item and
// ability that could have been there, one slot at a time, deals.
const verifyHidden = () => !!globalThis.process?.env?.ENCOREABLE_VERIFY_HIDDEN;
// A check of trace-replayed passes against a full BattleStream pass.
const VERIFY_TRACE = !!globalThis.process?.env?.ENCOREABLE_VERIFY_TRACE;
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

// Dedicated scratch for decodeRow / decodeSourceRow so they never alias callers' hpStamp.
const drHpStamp = new Uint32Array(HP_BITS);
const drHpSlot = new Int32Array(HP_BITS);
let drHStamp = 0;
const drH2 = new Int32Array(HP_BITS);
const drVLo = new Uint32Array(HP_BITS);
const drVHi = new Uint8Array(HP_BITS);
const rawH2List = new Int32Array(HP_BITS);
const rawH2Lo = new Uint32Array(HP_BITS);
const rawH2Hi = new Uint8Array(HP_BITS);
const ONE_ZERO_SI = new Int32Array([0]);
let srSiCounts = new Int32Array(256);
let srSiToSlot = new Int32Array(256);
let srCsrCursor = new Int32Array(256);
let srSiOf = new Int32Array(4096);
let srGrouped = new Int32Array(4096);
let srOutH2 = new Int32Array(4096);
let srOutLo = new Uint32Array(4096);
let srOutHi = new Uint8Array(4096);

function decodeRowExtra(packs, row) {
  if (row._extra) return row._extra;
  const n = packs.length;
  const after = new Int32Array(n);
  const at = new Int32Array(n);
  const uAfter = new Int32Array(n);
  const uAt = new Int32Array(n);
  let u = 0;
  if (++stamp >= 0xffffffff) { pairStamp.fill(0); stamp = 1; }
  for (let j = 0; j < n; j++) {
    const p = packs[j];
    const h2 = p & 4095;
    const tag = p >>> 12;
    const v = tag < SPAN ? tag : tag % SPAN;
    after[j] = h2;
    at[j] = v;
    const pair = h2 * SPAN + v;
    if (pairStamp[pair] === stamp) continue;
    pairStamp[pair] = stamp;
    uAfter[u] = h2;
    uAt[u++] = v;
  }
  const ex = { after, at, uAfter: uAfter.subarray(0, u), uAt: uAt.subarray(0, u) };
  row._extra = ex;
  return ex;
}

/**
 * Decode a packed `(v * HP_BITS + h2)` transition table row once: `h2`-grouped
 * 33-bit `v` masks (`h2s`, `vLo`, `vHi`) so walks test all 33 attacker values
 * for one HP in two bitwise ops, with lazy raw/unique arrays only when needed.
 */
function decodeRow(packs) {
  const n = packs.length;
  let nh = 0;
  if (++drHStamp >= 0xffffffff) { drHpStamp.fill(0); drHStamp = 1; }
  for (let j = 0; j < n; j++) {
    const p = packs[j];
    const h2 = p & 4095;
    const tag = p >>> 12;
    const v = tag < SPAN ? tag : tag % SPAN;
    let slot;
    if (drHpStamp[h2] !== drHStamp) {
      drHpStamp[h2] = drHStamp;
      slot = nh++;
      drHpSlot[h2] = slot;
      drH2[slot] = h2;
      drVLo[slot] = 0;
      drVHi[slot] = 0;
    } else {
      slot = drHpSlot[h2];
    }
    if (v < 32) drVLo[slot] |= (1 << v);
    else drVHi[slot] = 1;
  }
  const row = {
    h2s: drH2.slice(0, nh),
    vLo: drVLo.slice(0, nh),
    vHi: drVHi.slice(0, nh),
    _extra: null,
    get after() { return decodeRowExtra(packs, this).after; },
    get at() { return decodeRowExtra(packs, this).at; },
    get uAfter() { return decodeRowExtra(packs, this).uAfter; },
    get uAt() { return decodeRowExtra(packs, this).uAt; },
  };
  return row;
}
const EMPTY_DECODED_ROW = decodeRow(new Int32Array(0));
const decodedRowCache = new WeakMap();
function decodeRowCached(packs) {
  if (!packs || !packs.length) return EMPTY_DECODED_ROW;
  let row = decodedRowCache.get(packs);
  if (!row) {
    row = decodeRow(packs);
    decodedRowCache.set(packs, row);
  }
  return row;
}

const EMPTY_SOURCE_ROW = {
  sis: new Int32Array(0),
  siOff: new Int32Array([0]),
  h2s: new Int32Array(0),
  vLo: new Uint32Array(0),
  vHi: new Uint8Array(0),
};
const decodedSourceRowCache = new WeakMap();
/**
 * Decode a packed `((si * SPAN + v) * HP_BITS + h2)` row grouped by `si`,
 * collapsing all duplicate damage rolls and packing all 33 `v` values per
 * `(si, h2)` into a 33-bit `(vLo, vHi)` mask.
 */
function decodeSourceRowCached(packs) {
  if (!packs || !packs.length) return EMPTY_SOURCE_ROW;
  let sr = decodedSourceRowCache.get(packs);
  if (sr) return sr;
  const n = packs.length;
  if (n > srSiOf.length) srSiOf = new Int32Array(Math.max(n, srSiOf.length * 2));
  let maxSi = 0;
  let lastTag = -1;
  let lastSi = 0;
  for (let j = 0; j < n; j++) {
    const tag = packs[j] >>> 12;
    let si;
    if (tag === lastTag) {
      si = lastSi;
    } else {
      lastTag = tag;
      si = tag < SPAN ? 0 : (tag * INV_SPAN) | 0;
      lastSi = si;
      if (si > maxSi) maxSi = si;
    }
    srSiOf[j] = si;
  }
  if (maxSi === 0) {
    const r = decodeRowCached(packs);
    sr = { sis: ONE_ZERO_SI, siOff: new Int32Array([0, r.h2s.length]), h2s: r.h2s, vLo: r.vLo, vHi: r.vHi };
    decodedSourceRowCache.set(packs, sr);
    return sr;
  }
  if (maxSi >= srSiCounts.length) {
    const sz = Math.max(maxSi + 1, srSiCounts.length * 2);
    srSiCounts = new Int32Array(sz);
    srSiToSlot = new Int32Array(sz);
    srCsrCursor = new Int32Array(sz);
  } else {
    srSiCounts.fill(0, 0, maxSi + 1);
  }
  for (let j = 0; j < n; j++) srSiCounts[srSiOf[j]]++;
  let nSi = 0;
  for (let si = 0; si <= maxSi; si++) if (srSiCounts[si]) nSi++;
  const sis = new Int32Array(nSi);
  const csrOff = new Int32Array(nSi + 1);
  let pos = 0;
  let q = 0;
  for (let si = 0; si <= maxSi; si++) {
    const c = srSiCounts[si];
    if (!c) continue;
    sis[q] = si;
    srSiToSlot[si] = q;
    csrOff[q] = pos;
    srCsrCursor[q] = pos;
    pos += c;
    q++;
  }
  csrOff[nSi] = pos;
  if (n > srGrouped.length) srGrouped = new Int32Array(Math.max(n, srGrouped.length * 2));
  for (let j = 0; j < n; j++) {
    const slot = srSiToSlot[srSiOf[j]];
    srGrouped[srCsrCursor[slot]++] = packs[j];
  }
  const siOff = new Int32Array(nSi + 1);
  let totalH = 0;
  for (let qi = 0; qi < nSi; qi++) {
    const si = sis[qi];
    const tagBase = si * SPAN;
    const start = csrOff[qi];
    const end = csrOff[qi + 1];
    const maxNeed = totalH + Math.min(HP_BITS, end - start);
    if (maxNeed > srOutH2.length) {
      const sz = Math.max(maxNeed, srOutH2.length * 2);
      const nh2 = new Int32Array(sz); nh2.set(srOutH2.subarray(0, totalH)); srOutH2 = nh2;
      const nlo = new Uint32Array(sz); nlo.set(srOutLo.subarray(0, totalH)); srOutLo = nlo;
      const nhi = new Uint8Array(sz); nhi.set(srOutHi.subarray(0, totalH)); srOutHi = nhi;
    }
    if (++drHStamp >= 0xffffffff) { drHpStamp.fill(0); drHStamp = 1; }
    for (let p = start; p < end; p++) {
      const packed = srGrouped[p];
      const h2 = packed & 4095;
      const v = (packed >>> 12) - tagBase;
      let slot;
      if (drHpStamp[h2] !== drHStamp) {
        drHpStamp[h2] = drHStamp;
        slot = totalH++;
        drHpSlot[h2] = slot;
        srOutH2[slot] = h2;
        srOutLo[slot] = 0;
        srOutHi[slot] = 0;
      } else {
        slot = drHpSlot[h2];
      }
      if (v < 32) srOutLo[slot] |= (1 << v);
      else srOutHi[slot] = 1;
    }
    siOff[qi + 1] = totalH;
  }
  sr = {
    sis,
    siOff,
    h2s: srOutH2.slice(0, totalH),
    vLo: srOutLo.slice(0, totalH),
    vHi: srOutHi.slice(0, totalH),
  };
  decodedSourceRowCache.set(packs, sr);
  return sr;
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
 * Dense integer-keyed (0..KEYS-1) replacement for 35,937-entry Maps in
 * applyStep / pruneForward / backward. Avoids JS Map hashing, rehashing, and
 * `[k, v]` iterator tuple allocations while keeping the Map API for callers.
 */
class FlatKeyMap {
  constructor(cap = 256) {
    this.vals = new Array(KEYS);
    this.ks = new Int32Array(Math.min(KEYS, Math.max(64, cap)));
    this.len = 0;
    this._size = 0;
    this._ver = 0;
  }
  get size() { return this._size; }
  has(k) { return this.vals[k] !== undefined; }
  get(k) { return this.vals[k]; }
  set(k, v) {
    if (this.vals[k] === undefined) {
      if (this.len === this.ks.length) {
        const grown = new Int32Array(Math.min(KEYS, this.ks.length * 2));
        grown.set(this.ks);
        this.ks = grown;
      }
      this.ks[this.len++] = k;
      this._size++;
    }
    this.vals[k] = v;
    this._ver++;
  }
  delete(k) {
    if (this.vals[k] === undefined) return false;
    this.vals[k] = undefined;
    this._size--;
    this._ver++;
    return true;
  }
  toKeys() {
    const out = new Int32Array(this._size);
    const vals = this.vals;
    const ks = this.ks;
    let p = 0;
    for (let i = 0; i < this.len; i++) {
      const k = ks[i];
      if (vals[k] !== undefined) out[p++] = k;
    }
    return out;
  }
  *keys() {
    const vals = this.vals;
    const ks = this.ks;
    for (let i = 0; i < this.len; i++) {
      const k = ks[i];
      if (vals[k] !== undefined) yield k;
    }
  }
  *[Symbol.iterator]() {
    const vals = this.vals;
    const ks = this.ks;
    for (let i = 0; i < this.len; i++) {
      const k = ks[i];
      const v = vals[k];
      if (v !== undefined) yield [k, v];
    }
  }
}

// Reusable ping-pong buffers for non-grouped backwardTrace / backward walks
// (strictly single-rec synchronous; always cleared in `finally` on exit).
const bwValsA = new Array(KEYS);
const bwKsA = new Int32Array(KEYS);
const bwValsB = new Array(KEYS);
const bwKsB = new Int32Array(KEYS);
const tieFlatVals = new Array(KEYS);
const tieFlatKs = new Int32Array(KEYS);
const tieFlatExtraVals = new Array(KEYS);
const tieFlatExtraKs = new Int32Array(KEYS);
const EMPTY_LINES = Object.freeze([]);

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
  const xs = [...later.keys()].sort((a, b) => a - b);
  const loFixed = allow ? Math.max(0, allow[0]) : 0;
  const hiFixed = allow ? Math.min(M, allow[1]) : M;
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
export const SURVIVAL = /^\|(-enditem|-ability|-activate)\|(p[1-4])[a-d]: ([^|]+)\|(Focus Sash|item: Focus Band|Sturdy|ability: Sturdy|move: Endure)$/;
const survivor = (line) => {
  const m = SURVIVAL.exec(String(line || ''));
  return m ? `${m[2]}:${m[3]}` : null;
};

// -------------------------------------------------------- one evidence pass

async function replayRaw(lines) {
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
  for (const line of lines) await stream.write(line);
  const raw = [...stream.battle.log];
  stream.destroy?.();
  await Promise.race([drain, Promise.resolve()]);
  return raw;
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
export async function evidencePass(options) {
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
        visitRow(step, k, gk, h, later, allow, h2 => {
          const support = continuation.get(h2);
          if (support === undefined) unknown = true;
          else mask = maskOr(mask, support);
        });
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
      for (const [M] of members) masks[si] = maskOr(masks[si], hpByMax.get(M) || 0);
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
  const canFastSr = !fatal && !amounts && !tagAllow && !dealtVictimOk && !dealtOk && !hasDealtByHp && !needTags && !needAmt;
  let row;
  if (canFastSr && !needSis) {
    const sr = decodeSourceRowCached(packs);
    let viaLo = -1;
    let viaHi = 1;
    if (viaAllow) {
      viaLo = 0; viaHi = 0;
      for (let v = 0; v < 32; v++) if (viaAllow[v]) viaLo |= (1 << v);
      if (viaAllow[32]) viaHi = 1;
    }
    const { sis: srSis, siOff, h2s, vLo, vHi } = sr;
    let nh = 0;
    if (++hStamp >= 0xffffffff) { hpStamp.fill(0); hStamp = 1; }
    for (let qi = 0; qi < srSis.length; qi++) {
      if (siOk && !siOk[srSis[qi]]) continue;
      for (let p = siOff[qi], end = siOff[qi + 1]; p < end; p++) {
        const lo = vLo[p] & viaLo;
        const hi = vHi[p] & viaHi;
        if (!(lo | hi)) continue;
        const h2 = h2s[p];
        if (hpStamp[h2] !== hStamp) {
          hpStamp[h2] = hStamp;
          rawH2List[nh++] = h2;
          rawH2Lo[h2] = lo;
          rawH2Hi[h2] = hi;
        } else {
          rawH2Lo[h2] |= lo;
          rawH2Hi[h2] |= hi;
        }
      }
    }
    let np = 0;
    for (let i = 0; i < nh; i++) {
      const h2 = rawH2List[i];
      let lo = rawH2Lo[h2];
      while (lo) {
        const bit = lo & -lo;
        pAfter[np] = h2;
        pAt[np] = 31 - Math.clz32(bit);
        np++;
        lo ^= bit;
      }
      if (rawH2Hi[h2]) {
        pAfter[np] = h2;
        pAt[np] = 32;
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
  } else if (canFastSr && needSis) {
    const sr = decodeSourceRowCached(packs);
    let viaLo = -1;
    let viaHi = 1;
    if (viaAllow) {
      viaLo = 0; viaHi = 0;
      for (let v = 0; v < 32; v++) if (viaAllow[v]) viaLo |= (1 << v);
      if (viaAllow[32]) viaHi = 1;
    }
    const { sis: srSis, siOff, h2s, vLo, vHi } = sr;
    const sis = rawScratch(4, packs.length);
    const pairOf = rawScratch(5, packs.length);
    let u = 0;
    let np = 0;
    if (++stamp >= 0xffffffff) { pairStamp.fill(0); stamp = 1; }
    for (let qi = 0; qi < srSis.length; qi++) {
      const si = srSis[qi];
      if (siOk && !siOk[si]) continue;
      for (let p = siOff[qi], end = siOff[qi + 1]; p < end; p++) {
        let lo = vLo[p] & viaLo;
        const hi = vHi[p] & viaHi;
        if (!(lo | hi)) continue;
        const h2 = h2s[p];
        const pairBase = h2 * SPAN;
        while (lo) {
          const bit = lo & -lo;
          const v = 31 - Math.clz32(bit);
          const pair = pairBase + v;
          let slot;
          if (pairStamp[pair] !== stamp) {
            pairStamp[pair] = stamp;
            slot = np++;
            pairSlot[pair] = slot;
            pAfter[slot] = h2;
            pAt[slot] = v;
          } else {
            slot = pairSlot[pair];
          }
          pairOf[u] = slot;
          sis[u] = si;
          u++;
          lo ^= bit;
        }
        if (hi) {
          const pair = pairBase + 32;
          let slot;
          if (pairStamp[pair] !== stamp) {
            pairStamp[pair] = stamp;
            slot = np++;
            pairSlot[pair] = slot;
            pAfter[slot] = h2;
            pAt[slot] = 32;
          } else {
            slot = pairSlot[pair];
          }
          pairOf[u] = slot;
          sis[u] = si;
          u++;
        }
      }
    }
    if (u === 0) {
      row = EMPTY_RAW_ROW;
    } else {
      const pStart = new Int32Array(np + 1);
      for (let j = 0; j < u; j++) pStart[pairOf[j] + 1]++;
      for (let q = 0; q < np; q++) pStart[q + 1] += pStart[q];
      const fill = rawScratch(8, np);
      for (let q = 0; q < np; q++) fill[q] = pStart[q];
      const pSis = new Int32Array(u);
      for (let j = 0; j < u; j++) pSis[fill[pairOf[j]]++] = sis[j];
      row = {
        pAfter: pAfter.slice(0, np),
        pAt: pAt.slice(0, np),
        pStart,
        pTags: null,
        pAmt: null,
        pSis,
        pDone: new Uint8Array(np),
      };
    }
  } else if (!needPayload) {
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
    if (had) for (let i = 0; i < had.length; i++) had[i] &= m[i];
    else S.ties[name] = m;
    if (bumpTieVer) S.tieVer = (S.tieVer || 0) + 1;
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

/**
 * Replay a recorded evidence trace against a strictly narrower `knowledge`
 * without starting a Showdown BattleStream. Returns null if any cached display
 * interval is missing, letting the caller fall back to a full pass.
 */
function replayEvidenceTrace(trace, { knowledge, cache, exact = false, beforeTurn = Infinity, joints = false }) {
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
  const maxHp = (rec, hp) => rec.hpTable[hp];
  let seq = 0;
  let intervalMiss = false;
  const allowed = (rec, M, token, survived) => {
    const key = `show|${rec.exact ? 'x' : 's'}|${M}|${token}`;
    if (!cache.has(key)) { intervalMiss = true; return null; }
    const band = cache.get(key);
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
  const tiedStat = (rec, change) => (change.table && change.via && change.via.rec === rec && !change.via.dim ? change.via.stat : null);
  const tieFlat = (rec, stat, ks, vals, n) => {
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
      for (let i = 0; i < n; i++) {
        const k = ks[i];
        const [lo, hi] = wordsOf(vals[i]);
        t[2 * k] = lo;
        t[2 * k + 1] = hi;
      }
      return true;
    }
    let changed = false;
    for (let i = 0; i < n; i++) {
      const k = ks[i];
      const [lo, hi] = wordsOf(vals[i]);
      const nlo = (t[2 * k] & lo) >>> 0;
      const nhi = (t[2 * k + 1] & hi) >>> 0;
      if (nlo !== t[2 * k] || nhi !== t[2 * k + 1]) {
        t[2 * k] = nlo;
        t[2 * k + 1] = nhi;
        changed = true;
      }
    }
    return changed;
  };
  const tie = (rec, stat, byKey) => {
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
    return changed;
  };
  const viaAliveOf = (via) => {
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
  };
  const narrowVia = (via, ok) => {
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
      for (const k of A.chain.keys()) if (!ok[dim[k]]) { A.chain.delete(k); changed = true; }
      return changed;
    }
    const dom = via.rec.flat[via.stat];
    for (let v = 0; v < SPAN; v++) if (dom[v] && !ok[v]) { dom[v] = 0; changed = true; }
    return changed;
  };
  const shrinkDealtOk = (vChange, ok) => {
    const had = vChange.dealtOk;
    if (!had) { vChange.dealtOk = ok; return true; }
    const next = new Set();
    for (const x of had) if (ok.has(x)) next.add(x);
    if (next.size === had.size) return false;
    vChange.dealtOk = next;
    return true;
  };
  const shrinkDealtByHp = (vChange, byHp) => {
    const had = vChange.dealtByHp;
    if (!had) { vChange.dealtByHp = byHp; return true; }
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
  const narrowDealt = (V, vChange, ok) => {
    const entry = V?.history.at(-1);
    if (!entry || entry.change !== vChange || !vChange.table) return;
    if (entry.pre instanceof KeyChain && entry.pre.groups && V.chain instanceof KeyChain && V.chain.groups
      && V.chain.groups.every(g => g.parent && g.parentChainId === entry.pre.id && (!vChange.dim || g[vChange.dim] >= 0))) {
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
          for (let hi = 0; hi < hs.length; hi++) {
            const h = hs[hi];
            const g = gk * HP_BITS + h;
            const fatal = entry.survived ? vChange.lethal?.get(g) : null;
            const pairs = vChange.table.get(g) || [];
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
      return;
    }
    const next = new Map();
    for (const [k, hs] of entry.pre) {
      const now = V.chain.get(k);
      if (!now) continue;
      const left = new Set(now);
      const hp = KEY_HP[k];
      const gk = KEY_HP[k] * SPAN + (vChange.dim ? KEY_DIM[vChange.dim][k] : 0);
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
  };
  const stillSince = (V, change) => {
    const at = V.history.findLastIndex(e => e.change === change);
    return at >= 0 && V.history.slice(at + 1).every(e => e.change.same);
  };
  const sourceMaskOf = (change, liveAtApply = false) => {
    if (!change.sourceStates) return null;
    const exMasks = (change.extras || []).map((ex) => {
      const X = byId.get(ex.owner);
      if (!X) return null;
      if (FLAT.includes(ex.stat)) return X.flat[ex.stat];
      const ok = new Uint8Array(SPAN);
      for (const xk of X.chain ? X.chain.keys() : X.knKeys) ok[KEY_DIM[ex.stat][xk]] = 1;
      return ok;
    });
    let liveHpSet = null;
    if (liveAtApply && change.sourceStates[0]?.[0] !== null) {
      const S = change.dealtBy;
      liveHpSet = new Set();
      if (S.chain instanceof KeyChain && S.chain.groups) {
        for (const g of S.chain.groups) {
          const M = maxHp(S, g.hp);
          for (const h of g.val) liveHpSet.add(M * HP_BITS + h);
        }
      } else if (S.chain) {
        for (const [k, hs] of S.chain) {
          const M = maxHp(S, KEY_HP[k]);
          for (const h of hs) liveHpSet.add(M * HP_BITS + h);
        }
      }
    }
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
  };
  const applyStep = (rec, change, token, survived, filterTags = null) => {
    let next = new Map();
    const supportedArr = change.via ? new Uint8Array(SPAN) : null;
    const viaOk = change.table && change.via ? viaAliveOf(change.via) : null;
    const siLive = change.table && change.sourceStates ? sourceMaskOf(change, true) : null;
    const vDealt = change.dealtOf && change.victim ? change.victim._replayedDealt : null;
    const vOk = change.dealtOf && change.victim ? change.victim.dealtOk : null;
    const dealt = change.feedsDealt && change.dealtBy && token !== null && !change.noDealt ? new Map() : null;
    const dealtByV = dealt ? new Array(SPAN) : null;
    const dealtOk = change.dealtOf && token !== null ? new Set() : null;
    const sourceOk = change.sourceStates && token !== null ? new Uint8Array(change.sourceStates.length) : null;
    const passed = change.after && token !== null ? new Set() : null;
    const trackSourceTied = !!(sourceOk && change.via && change.via.rec === change.dealtBy && change.via.rec !== rec && !change.via.dim);
    const sourceTiedLo = trackSourceTied ? new Uint32Array(change.sourceStates.length) : null;
    const sourceTiedHi = trackSourceTied ? new Uint8Array(change.sourceStates.length) : null;
    const membersOf = change.sourceStates
      ? si => (change.sourceMembers ? change.sourceMembers[si] : [change.sourceStates[si]])
      : null;
    const done = new Map();
    const allowAt = new Map();
    const tied = tiedStat(rec, change);
    const held = tied ? rec.ties[tied] : null;
    const byKey = tied && token !== null ? new Map() : null;
    const shared = new Map();
    let viaLo = 0xffffffff >>> 0;
    let viaHi = 1;
    if (viaOk) {
      viaLo = 0;
      viaHi = 0;
      for (let v = 0; v < 32; v++) if (viaOk[v]) viaLo |= (1 << v);
      if (viaOk[32]) viaHi = 1;
    }
    const fastDecode = !!(change.table && !change.dealtOf && !survived
      && !sourceOk && !passed && !filterTags && !siLive);
    const fastSourceDecode = !fastDecode && !!(change.table && !change.dealtOf && !survived && !filterTags);
    const evalDone = (g, h, M, allow) => {
      let res = done.get(g);
      if (!res) {
        res = { hs: [], via: [], pv: null, h2s: null, vLo: null, vHi: null };
        if (change.same) {
          const fits = (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h));
          if (fits && (!allow || (h >= allow[0] && h <= allow[1]))) res.hs.push(h);
        } else if (change.band) {
          let lo = change.band === 'up' ? h : 0;
          let hi = change.band === 'down' ? h : M;
          if (allow) { lo = Math.max(lo, allow[0]); hi = Math.min(hi, allow[1]); }
          for (let x = lo; x <= hi; x++) res.hs.push(x);
        } else if (fastDecode) {
          let row = change._sharedRows?.get(g);
          if (!row) {
            row = decodeRowCached(change.table.get(g));
            change._sharedRows?.set(g, row);
          }
          const { h2s, vLo, vHi } = row;
          const aLo = allow ? allow[0] : 0;
          const aHi = allow ? allow[1] : HP_BITS;
          let sLo = 0;
          let sHi = 0;
          const hs = [];
          const pH2s = tied ? [] : null;
          const pLo = tied ? [] : null;
          const pHi = tied ? [] : null;
          for (let j = 0; j < h2s.length; j++) {
            const h2 = h2s[j];
            if (h2 < aLo || h2 > aHi) continue;
            const lo = vLo[j] & viaLo;
            const hi = vHi[j] & viaHi;
            if (lo | hi) {
              hs.push(h2);
              if (tied) { pH2s.push(h2); pLo.push(lo); pHi.push(hi); }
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
          if (tied) { res.h2s = pH2s; res.vLo = pLo; res.vHi = pHi; }
          if (supportedArr && !tied) {
            const via = [];
            if (sLo) for (let v = 0; v < 32; v++) if (sLo & (1 << v)) via.push(v);
            if (sHi) via.push(32);
            res.via = via;
          }
        } else if (fastSourceDecode) {
          const sr = decodeSourceRowCached(change.table.get(g));
          const { sis: srSis, siOff, h2s, vLo, vHi } = sr;
          if (srSis.length) {
            const aLo = allow ? allow[0] : 0;
            const aHi = allow ? allow[1] : HP_BITS;
            const hs = [];
            let sLo = 0;
            let sHi = 0;
            const pLo = tied ? [] : null;
            const pHi = tied ? [] : null;
            if (++hStamp >= 0xffffffff) { hpStamp.fill(0); hStamp = 1; }
            for (let qi = 0; qi < srSis.length; qi++) {
              const si = srSis[qi];
              if (siLive && !siLive[si]) continue;
              const tagBase = passed ? si * SPAN : 0;
              let siHit = false;
              let stLo = 0;
              let stHi = 0;
              for (let p = siOff[qi], end = siOff[qi + 1]; p < end; p++) {
                const h2 = h2s[p];
                if (h2 < aLo || h2 > aHi) continue;
                const lo = vLo[p] & viaLo;
                const hi = vHi[p] & viaHi;
                if (!(lo | hi)) continue;
                siHit = true;
                stLo |= lo;
                stHi |= hi;
                sLo |= lo;
                sHi |= hi;
                let slot;
                if (hpStamp[h2] !== hStamp) {
                  hpStamp[h2] = hStamp;
                  slot = hs.length;
                  hpSlot[h2] = slot;
                  hs.push(h2);
                  if (pLo) { pLo.push(lo); pHi.push(hi); }
                } else if (pLo) {
                  slot = hpSlot[h2];
                  pLo[slot] |= lo;
                  pHi[slot] |= hi;
                }
                if (passed || dealtByV) {
                  const d = h - h2;
                  let b = lo;
                  while (b) {
                    const bit = b & -b;
                    const v = 31 - Math.clz32(bit);
                    if (passed) passed.add(tagBase + v);
                    if (dealtByV) {
                      let s = dealtByV[v];
                      if (!s) s = dealtByV[v] = new Set();
                      s.add(d);
                    }
                    b ^= bit;
                  }
                  if (hi) {
                    if (passed) passed.add(tagBase + 32);
                    if (dealtByV) {
                      let s = dealtByV[32];
                      if (!s) s = dealtByV[32] = new Set();
                      s.add(d);
                    }
                  }
                }
              }
              if (siHit) {
                if (sourceOk) sourceOk[si] = 1;
                if (sourceTiedLo) {
                  sourceTiedLo[si] |= stLo;
                  sourceTiedHi[si] |= stHi;
                }
              }
            }
            res.hs = hs;
            if (tied) { res.h2s = hs; res.vLo = pLo; res.vHi = pHi; }
            if (supportedArr && !tied) {
              const via = [];
              if (sLo) for (let v = 0; v < 32; v++) if (sLo & (1 << v)) via.push(v);
              if (sHi) via.push(32);
              res.via = via;
            }
          }
        } else {
          const pairs = change.table.get(g);
          if (pairs && pairs.length) {
            const amounts = change.dealtOf ? change.dealtOf.get(g) : null;
            const fatal = survived ? change.lethal?.get(g) : null;
            const aLo = allow ? allow[0] : 0;
            const aHi = allow ? allow[1] : HP_BITS;
            const hs = [];
            let sLo = 0;
            let sHi = 0;
            const pLo = tied ? [] : null;
            const pHi = tied ? [] : null;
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
              if (siLive && !siLive[si]) continue;
              if (filterTags && !filterTags.has(tag)) continue;
              if (amounts) {
                const d = amounts[j];
                if (vDealt && !vDealt.get(v)?.has(d)) continue;
                if (vOk && !vOk.has(v * HP_BITS + d)) continue;
                if (dealtOk) dealtOk.add(v * HP_BITS + d);
              }
              if (sourceOk) sourceOk[si] = 1;
              if (sourceTiedLo) {
                if (v < 32) sourceTiedLo[si] |= (1 << v);
                else sourceTiedHi[si] = 1;
              }
              if (passed) passed.add(tag);
              let slot;
              if (hpStamp[h2] !== hStamp) {
                hpStamp[h2] = hStamp;
                slot = hs.length;
                hpSlot[h2] = slot;
                hs.push(h2);
                if (pLo) { pLo.push(0); pHi.push(0); }
              } else {
                slot = hpSlot[h2];
              }
              if (v < 32) {
                const bit = 1 << v;
                sLo |= bit;
                if (pLo) pLo[slot] |= bit;
              } else {
                sHi = 1;
                if (pHi) pHi[slot] = 1;
              }
              if (dealtByV) {
                let s = dealtByV[v];
                if (!s) s = dealtByV[v] = new Set();
                s.add(h - h2);
              }
            }
            res.hs = hs;
            if (tied) { res.h2s = hs; res.vLo = pLo; res.vHi = pHi; }
            if (supportedArr && !tied) {
              const via = [];
              if (sLo) for (let v = 0; v < 32; v++) if (sLo & (1 << v)) via.push(v);
              if (sHi) via.push(32);
              res.via = via;
            }
          }
        }
        done.set(g, res);
      }
      return res;
    };
    // A gate that keeps only some values of a key dimension (`allowDims`: what
    // an extra candidate's values were at the hit) goes key by key, as in the
    // full pass (`dimAllowed`).
    if (rec.chain instanceof KeyChain && rec.chain.groups && !held && !change.allowDims) {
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
          const res = evalDone(gk * HP_BITS + h, h, M, allow);
          if (tied && res.h2s) {
            const rh2s = res.h2s;
            const rvLo = res.vLo;
            const rvHi = res.vHi;
            let vsLo = 0;
            let vsHi = 0;
            for (let j = 0; j < rh2s.length; j++) {
              const h2 = rh2s[j];
              if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
              vsLo |= rvLo[j];
              vsHi |= rvHi[j];
            }
            if (vsLo | vsHi) {
              let b = vsLo;
              while (b) {
                const bit = b & -b;
                const v = 31 - Math.clz32(bit);
                if (vs) vs.add(v);
                if (supportedArr) supportedArr[v] = 1;
                b ^= bit;
              }
              if (vsHi) {
                if (vs) vs.add(32);
                if (supportedArr) supportedArr[32] = 1;
              }
            }
          } else {
            const rhs = res.hs;
            for (let j = 0; j < rhs.length; j++) {
              const h2 = rhs[j];
              if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
            }
            if (supportedArr) for (let j = 0; j < res.via.length; j++) supportedArr[res.via[j]] = 1;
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
              if (byKey) for (let j = 0; j < subKeys.length; j++) byKey.set(subKeys[j], ans.vs);
            }
          }
        }
      }
      next = new KeyChain(nextGroups);
    } else {
      next = new FlatKeyMap(rec.chain.size);
      const useFlatTie = !!byKey;
      let tieN = 0;
      const dimArr = change.dim ? KEY_DIM[change.dim] : null;
      const allowDimArr = change.allowDims ? KEY_DIM[change.allowDims.dim] : null;
      const allowDimSet = change.allowDims ? change.allowDims.values : null;
      let lastHs = null;
      let lastGKey = -1;
      let lastHad = undefined;
      const stepKey = (k, hs) => {
        if (allowDimArr && !allowDimSet.has(allowDimArr[k])) return;
        const hp = KEY_HP[k];
        const M = maxHp(rec, hp);
        let allow = null;
        if (token !== null) {
          if (!allowAt.has(M)) allowAt.set(M, allowed(rec, M, token, survived));
          allow = allowAt.get(M);
          if (!allow) return;
        }
        const gk = hp * SPAN + (dimArr ? dimArr[k] : 0);
        const gKey = held ? tieMask(held, k) * (SPAN * SPAN) + gk : gk;
        if (hs === lastHs && gKey === lastGKey) {
          if (lastHad) {
            next.set(k, lastHad.list);
            if (useFlatTie) { tieFlatKs[tieN] = k; tieFlatVals[tieN] = lastHad.vs; tieN++; }
          }
          return;
        }
        let group = shared.get(hs);
        if (!group) { group = new Map(); shared.set(hs, group); }
        const had = group.get(gKey);
        if (had !== undefined) {
          lastHs = hs; lastGKey = gKey; lastHad = had;
          if (had) {
            next.set(k, had.list);
            if (useFlatTie) { tieFlatKs[tieN] = k; tieFlatVals[tieN] = had.vs; tieN++; }
          }
          return;
        }
        const out = [];
        if (++gStamp >= 0xffffffff) { grpHpStamp.fill(0); gStamp = 1; }
        const vs = useFlatTie ? new Set() : null;
        const hLo = held ? (held[2 * k] | 0) : -1;
        const hHi = held ? (held[2 * k + 1] & 1) : 1;
        let vsLo = 0;
        let vsHi = 0;
        for (let hi = 0; hi < hs.length; hi++) {
          const h = hs[hi];
          const res = evalDone(gk * HP_BITS + h, h, M, allow);
          if (tied && res.h2s) {
            const rh2s = res.h2s;
            const rvLo = res.vLo;
            const rvHi = res.vHi;
            for (let j = 0; j < rh2s.length; j++) {
              const lo = rvLo[j] & hLo;
              const hi2 = rvHi[j] & hHi;
              if (lo | hi2) {
                const h2 = rh2s[j];
                if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
                vsLo |= lo;
                vsHi |= hi2;
              }
            }
          } else {
            const rhs = res.hs;
            for (let j = 0; j < rhs.length; j++) {
              const h2 = rhs[j];
              if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
            }
            if (supportedArr) for (let j = 0; j < res.via.length; j++) supportedArr[res.via[j]] = 1;
          }
        }
        if (vsLo | vsHi) {
          let b = vsLo;
          while (b) {
            const bit = b & -b;
            const v = 31 - Math.clz32(bit);
            if (vs) vs.add(v);
            if (supportedArr) supportedArr[v] = 1;
            b ^= bit;
          }
          if (vsHi) {
            if (vs) vs.add(32);
            if (supportedArr) supportedArr[32] = 1;
          }
        }
        const entry = out.length ? { list: out, vs } : null;
        group.set(gKey, entry);
        lastHs = hs; lastGKey = gKey; lastHad = entry;
        if (entry) {
          next.set(k, out);
          if (useFlatTie) { tieFlatKs[tieN] = k; tieFlatVals[tieN] = vs; tieN++; }
        }
      };
      if (rec.chain instanceof KeyChain && rec.chain.groups) {
        const gs = rec.chain.groups;
        for (let gi = 0; gi < gs.length; gi++) {
          const g = gs[gi];
          const ks = g.keys;
          const hs = g.val;
          for (let ki = 0; ki < ks.length; ki++) stepKey(ks[ki], hs);
        }
      } else if (rec.chain instanceof FlatKeyMap) {
        const cks = rec.chain.ks;
        const cvals = rec.chain.vals;
        const clen = rec.chain.len;
        for (let ci = 0; ci < clen; ci++) {
          const k = cks[ci];
          const hs = cvals[k];
          if (hs !== undefined) stepKey(k, hs);
        }
      } else {
        for (const [k, hs] of rec.chain) stepKey(k, hs);
      }
      if (useFlatTie) {
        tieFlat(rec, tied, tieFlatKs, tieFlatVals, tieN);
        for (let i = 0; i < tieN; i++) tieFlatVals[i] = undefined;
      }
    }
    if (byKey && byKey.size) tie(rec, tied, byKey);
    if (passed) change.after(passed);
    if (dealtOk) {
      shrinkDealtOk(change.victim, dealtOk);
      narrowDealt(change.hurt, change.victim, change.victim.dealtOk);
    }
    rec.history.push({ change, token, survived, pre: rec.chain, seq: seq++ });
    rec.chain = next;
    if (dealtByV) {
      for (let v = 0; v < SPAN; v++) if (dealtByV[v]) dealt.set(v, dealtByV[v]);
      change._replayedDealt = dealt;
    }
    if (supportedArr && token !== null) narrowVia(change.via, supportedArr);
    if (sourceOk) {
      const S = change.dealtBy;
      const states = [];
      for (let si = 0; si < sourceOk.length; si++) if (sourceOk[si]) states.push(...membersOf(si));
      const allowSet = change.sourceStates[0][0] === null ? null : new Set(states.map(([M, h]) => M * HP_BITS + h));
      const exList = (change.extras || []).map((ex, m) => ({
        rec: byId.get(ex.owner), stat: ex.stat, dim: !FLAT.includes(ex.stat), col: 2 + m,
      }));
      const sDimEx = exList.find(ex => ex.rec === S && ex.dim) || null;
      const sAllowDims = sDimEx ? { dim: sDimEx.stat, values: new Set(states.map(s => s[sDimEx.col])) } : null;
      const narrow = (R, c) => {
        if (!R.chain) initChain(R);
        const gate = { same: true, ...c, turn: change.turn };
        applyStep(R, gate, null, false);
        return gate;
      };
      if (allowSet || sDimEx) {
        const gate = narrow(S, { allowSet, allowDims: sAllowDims });
        if (allowSet) change.sourceGate = gate;
      }
      if (sourceTiedLo && S.chain && (allowSet || exList.some(ex => ex.rec === S))) {
        applySourceTiedBits(S, change.via.stat, sourceTiedLo, sourceTiedHi, membersOf, allowSet, sDimEx, exList, false);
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
        if (had) for (let i = 0; i < had.length; i++) had[i] &= m[i];
        else R.ties[name] = m;
        R.tieVer = (R.tieVer || 0) + 1;
      }
      for (const ex of exList) {
        if (ex.dim && ex.rec !== S) {
          narrow(ex.rec, { allowDims: { dim: ex.stat, values: new Set(states.map(s => s[ex.col])) } });
        } else if (!ex.dim) {
          const ok = new Uint8Array(SPAN);
          for (const s of states) ok[s[ex.col]] = 1;
          narrowVia({ rec: ex.rec, stat: ex.stat }, ok);
        }
      }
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
        let span = null;
        if (V && spanFirst && stillSince(V, hits.at(-1))) {
          const firstIdx = V.history.findLastIndex(e => e.change === spanFirst);
          if (firstIdx >= 0) {
            let nextH = 0;
            let clean = true;
            for (let hi = firstIdx; hi < V.history.length; hi++) {
              const c = V.history[hi].change;
              if (c === hits[nextH]) nextH++;
              else if (!c.same) { clean = false; break; }
            }
            if (clean && nextH === hits.length) span = V.history[firstIdx].pre;
          }
        }
        const perA = ti.perA;
        const rest = ti.rest;
        const off = ti.off;
        const totals = ti.totals;
        const index = ti.index;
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
        const byA = new Map();
        let overflow = false;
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
            if (!sums) { overflow = true; break; }
            byA.set(a, sums);
          }
        }
        for (const [a, sums] of byA) if (!sums.size) byA.delete(a);
        if (overflow || !byA.size) {
          change = { band: ti.fallbackBand, turn: sc.turn };
        } else {
          filterTags = new Set();
          for (const [a, sums] of byA) {
            for (const t of sums) {
              const tid = index.get(t);
              if (tid !== undefined) filterTags.add(a + SPAN * tid);
            }
          }
          const allowedTags = () => {
            const tags = new Set();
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
                    if (all.has(d) && (!byHp || byHp.has(d))) {
                      const tid = index.get(t);
                      if (tid !== undefined) tags.add(hp + SPAN * tid);
                    }
                  }
                }
                return tags;
              }
              const sums = sumOf(lasts.map(l => liveAmountsOf(l, null)));
              for (const [hp, set] of byA) {
                if (!liveHps.has(hp)) continue;
                for (const t of set) if (!sums || sums.has(t)) {
                  const tid = index.get(t);
                  if (tid !== undefined) tags.add(hp + SPAN * tid);
                }
              }
              return tags;
            }
            for (const [a, set] of byA) {
              if (perA && !S.flat[off][a]) continue;
              const sums = sumOf(lasts.map(l => liveAmountsOf(l, a)));
              for (const t of sums || set) {
                const tid = index.get(t);
                if (tid !== undefined) tags.add(a + SPAN * tid);
              }
            }
            return tags;
          };
          const narrowPassed = (passedSet, forward) => {
            let changed = false;
            const fits = new Map();
            for (const x of passedSet) {
              const a = x % SPAN;
              if (!fits.has(a)) fits.set(a, new Set());
              fits.get(a).add(totals[Math.floor(x / SPAN)]);
            }
            const all = new Set([...fits.values()].flatMap(set => [...set]));
            if (span && stillSince(V, lasts.at(-1).change)) {
              const next = new Map();
              for (const [k, hs] of V.chain) {
                const want = fits.get(KEY_HP[k]);
                const was = span.get(k);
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

  // Whole-path backward + pruneForward fixpoint (with cached rowOf + fast !track path).
  const shrinkSet = (target, keep) => {
    let shrank = false;
    for (const x of [...target]) if (!keep.has(x)) { target.delete(x); shrank = true; }
    return shrank;
  };
  const pruneForwardTrace = () => {
    for (const rec of recs) {
      if (!rec.history.length || !rec.chain) continue;
      const lastProven = rec.history.findLastIndex(e => e.token !== null || e.change.gate || e.change.final || e.change.noDealt);
      if (lastProven < 0) continue;
      const hLen = rec.history.length;
      let chainOk = rec.chain instanceof KeyChain && !!rec.chain.groups;
      const lineage = chainOk ? rec.chain.groups.map(() => new Array(hLen + 1)) : null;
      if (chainOk) {
        for (let gi = 0; gi < rec.chain.groups.length; gi++) {
          let g = rec.chain.groups[gi];
          lineage[gi][hLen] = g;
          for (let i = hLen - 1; i >= 0; i--) {
            const pre = rec.history[i].pre;
            if (!(pre instanceof KeyChain) || !pre.groups || !g.parent || g.parentChainId !== pre.id) {
              chainOk = false;
              break;
            }
            g = g.parent;
            lineage[gi][i] = g;
          }
          if (!chainOk) break;
        }
        if (chainOk) {
          for (let i = 0; i <= lastProven; i++) {
            const c = rec.history[i].change;
            const tStat = tiedStat(rec, c);
            if (c.allowDims || (tStat && rec.ties[tStat]) || (c.dim && rec.chain.groups.some(g => g[c.dim] < 0))) {
              chainOk = false;
              break;
            }
          }
        }
      }
      if (chainOk) {
        let curGroups = rec.chain.groups.map((g, gi) => ({
          hp: g.hp, def: g.def, spd: g.spd, val: lineage[gi][0].val, keys: g.keys, parent: null, parentChainId: 0, _gi: gi,
        }));
        for (let i = 0; i < hLen; i++) {
          const entry = rec.history[i];
          const proven = i <= lastProven;
          const curChain = new KeyChain(curGroups);
          entry.pre = curChain;
          const { change, token, survived } = entry;
          if (!proven) {
            curGroups = curGroups.map(grp => ({
              hp: grp.hp, def: grp.def, spd: grp.spd, val: lineage[grp._gi][i + 1].val, keys: grp.keys,
              parent: grp, parentChainId: curChain.id, _gi: grp._gi,
            }));
            continue;
          }
          const viaOk = viaAliveOf(change.via);
          const validTags = change.allowedTags ? change.allowedTags() : null;
          const rawSiOk = sourceMaskOf(change);
          const siOk = rawSiOk && rawSiOk.includes(0) ? rawSiOk : null;
          const shared = new Map();
          const done = new Map();
          const allowAt = new Map();
          const interMemo = new Map();
          const nextGroups = [];
          let viaLo = 0xffffffff >>> 0;
          let viaHi = 1;
          if (viaOk) {
            viaLo = 0; viaHi = 0;
            for (let v = 0; v < 32; v++) if (viaOk[v]) viaLo |= (1 << v);
            if (viaOk[32]) viaHi = 1;
          }
          const fastPrune = !!(change.table && !change.dealtOf && !survived
            && !change.dealtOk && !change.dealtByHp && !validTags && !siOk);
          const fastSourcePrune = !fastPrune && !!(change.table && !change.dealtOf && !survived
            && !change.dealtOk && !change.dealtByHp && !validTags);
          for (let gi = 0; gi < curGroups.length; gi++) {
            const grp = curGroups[gi];
            const hs = grp.val;
            const oldHs = lineage[grp._gi][i + 1].val;
            const hp = grp.hp;
            const M = maxHp(rec, hp);
            let allow = null;
            if (token !== null) {
              if (!allowAt.has(M)) allowAt.set(M, allowed(rec, M, token, survived));
              allow = allowAt.get(M);
              if (!allow) continue;
            }
            const gk = hp * SPAN + (change.dim ? grp[change.dim] : 0);
            let group = shared.get(hs);
            if (!group) { group = new Map(); shared.set(hs, group); }
            let list = group.get(gk);
            if (list === undefined) {
              const out = [];
              if (++gStamp >= 0xffffffff) { grpHpStamp.fill(0); gStamp = 1; }
              for (let hi = 0; hi < hs.length; hi++) {
                const h = hs[hi];
                const g = gk * HP_BITS + h;
                let res = done.get(g);
                if (!res) {
                  res = [];
                  if (change.same) {
                    const fits = (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h));
                    if (fits && (!allow || (h >= allow[0] && h <= allow[1]))) res.push(h);
                  } else if (change.band) {
                    let lo = change.band === 'up' ? h : 0;
                    let hi2 = change.band === 'down' ? h : M;
                    if (allow) { lo = Math.max(lo, allow[0]); hi2 = Math.min(hi2, allow[1]); }
                    for (let x = lo; x <= hi2; x++) res.push(x);
                  } else if (fastPrune) {
                    let row = change._sharedRows?.get(g);
                    if (!row) {
                      row = decodeRowCached(change.table.get(g));
                      change._sharedRows?.set(g, row);
                    }
                    const { h2s, vLo, vHi } = row;
                    const aLo = allow ? allow[0] : 0;
                    const aHi = allow ? allow[1] : HP_BITS;
                    for (let j = 0; j < h2s.length; j++) {
                      const h2 = h2s[j];
                      if (h2 < aLo || h2 > aHi) continue;
                      if ((vLo[j] & viaLo) | (vHi[j] & viaHi)) res.push(h2);
                    }
                  } else if (fastSourcePrune) {
                    const sr = decodeSourceRowCached(change.table.get(g));
                    const { sis: srSis, siOff, h2s, vLo, vHi } = sr;
                    const aLo = allow ? allow[0] : 0;
                    const aHi = allow ? allow[1] : HP_BITS;
                    if (++hStamp >= 0xffffffff) { hpStamp.fill(0); hStamp = 1; }
                    for (let qi = 0; qi < srSis.length; qi++) {
                      if (siOk && !siOk[srSis[qi]]) continue;
                      for (let p = siOff[qi], end = siOff[qi + 1]; p < end; p++) {
                        const h2 = h2s[p];
                        if (h2 < aLo || h2 > aHi || hpStamp[h2] === hStamp) continue;
                        if ((vLo[p] & viaLo) | (vHi[p] & viaHi)) {
                          hpStamp[h2] = hStamp;
                          res.push(h2);
                        }
                      }
                    }
                  } else {
                    const pairs = change.table.get(g);
                    if (pairs && pairs.length) {
                      const amounts = change.dealtOf ? change.dealtOf.get(g) : null;
                      const byHpSet = change.dealtByHp ? change.dealtByHp.get(hp) : undefined;
                      const fatal = survived ? change.lethal?.get(g) : null;
                      const aLo = allow ? allow[0] : 0;
                      const aHi = allow ? allow[1] : HP_BITS;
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
                        if (hpStamp[h2] !== hStamp) { hpStamp[h2] = hStamp; res.push(h2); }
                      }
                    }
                  }
                  done.set(g, res);
                }
                for (let j = 0; j < res.length; j++) {
                  const h2 = res[j];
                  if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
                }
              }
              list = out.length ? out : null;
              group.set(gk, list);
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
            if (keptHs) {
              nextGroups.push({
                hp, def: grp.def, spd: grp.spd, val: keptHs, keys: grp.keys,
                parent: grp, parentChainId: curChain.id, _gi: grp._gi,
              });
            }
          }
          curGroups = nextGroups;
        }
        rec.chain = new KeyChain(curGroups);
        continue;
      }
      let cur = new FlatKeyMap(rec.chain.size);
      const firstPre = rec.history[0].pre;
      if (firstPre instanceof KeyChain && firstPre.groups) {
        for (const g of firstPre.groups) {
          const ks = g.keys;
          const hs = g.val;
          for (let j = 0; j < ks.length; j++) if (rec.chain.has(ks[j])) cur.set(ks[j], hs);
        }
      } else if (firstPre instanceof FlatKeyMap) {
        for (let j = 0; j < firstPre.len; j++) {
          const k = firstPre.ks[j];
          const hs = firstPre.vals[k];
          if (hs !== undefined && rec.chain.has(k)) cur.set(k, hs);
        }
      } else {
        for (const [k, hs] of firstPre) if (rec.chain.has(k)) cur.set(k, hs);
      }
      for (let i = 0; i < rec.history.length; i++) {
        const entry = rec.history[i];
        const proven = i <= lastProven;
        entry.pre = cur;
        const { change, token, survived } = entry;
        const afterMap = i + 1 < rec.history.length ? rec.history[i + 1].pre : rec.chain;
        if (!proven) {
          const next = new FlatKeyMap(cur.size);
          if (afterMap instanceof KeyChain && afterMap.groups) {
            for (const g of afterMap.groups) {
              const ks = g.keys;
              const oldHs = g.val;
              for (let j = 0; j < ks.length; j++) if (cur.vals[ks[j]] !== undefined) next.set(ks[j], oldHs);
            }
          } else if (afterMap instanceof FlatKeyMap) {
            for (let j = 0; j < afterMap.len; j++) {
              const k = afterMap.ks[j];
              const oldHs = afterMap.vals[k];
              if (oldHs !== undefined && cur.vals[k] !== undefined) next.set(k, oldHs);
            }
          } else {
            for (const [k, oldHs] of afterMap) if (cur.vals[k] !== undefined) next.set(k, oldHs);
          }
          cur = next;
          continue;
        }
        const viaOk = viaAliveOf(change.via);
        const validTags = change.allowedTags ? change.allowedTags() : null;
        const rawSiOk = sourceMaskOf(change);
        const siOk = rawSiOk && rawSiOk.includes(0) ? rawSiOk : null;
        const tied = tiedStat(rec, change);
        const held = tied ? rec.ties[tied] : null;
        const shared = new Map();
        const done = new Map();
        const allowAt = new Map();
        const interMemo = new Map();
        const next = new FlatKeyMap(cur.size);
        const afterVals = afterMap instanceof FlatKeyMap ? afterMap.vals
          : afterMap instanceof KeyChain ? afterMap._ensureMap() : null;
        let viaLo = 0xffffffff >>> 0;
        let viaHi = 1;
        if (viaOk) {
          viaLo = 0; viaHi = 0;
          for (let v = 0; v < 32; v++) if (viaOk[v]) viaLo |= (1 << v);
          if (viaOk[32]) viaHi = 1;
        }
        const fastPrune = !!(change.table && !change.dealtOf && !survived
          && !change.dealtOk && !change.dealtByHp && !validTags && !siOk);
        const fastSourcePrune = !fastPrune && !!(change.table && !change.dealtOf && !survived
          && !change.dealtOk && !change.dealtByHp && !validTags);
        const dimArr = change.dim ? KEY_DIM[change.dim] : null;
        const allowDimArr = change.allowDims ? KEY_DIM[change.allowDims.dim] : null;
        const allowDimSet = change.allowDims ? change.allowDims.values : null;
        let lastHs = null;
        let lastGKey = -1;
        let lastList = undefined;
        let lastInterList = null;
        let lastInterOld = null;
        let lastKeptHs = undefined;
        const cks = cur.ks;
        const cvals = cur.vals;
        const clen = cur.len;
        for (let ci = 0; ci < clen; ci++) {
          const k = cks[ci];
          const hs = cvals[k];
          if (hs === undefined) continue;
          const oldHs = afterVals ? afterVals[k] : afterMap.get(k);
          if (!oldHs) continue;
          const hp = KEY_HP[k];
          const M = maxHp(rec, hp);
          let allow = null;
          if (token !== null) {
            if (!allowAt.has(M)) allowAt.set(M, allowed(rec, M, token, survived));
            allow = allowAt.get(M);
            if (!allow) continue;
          }
          if (allowDimArr && !allowDimSet.has(allowDimArr[k])) continue;
          const gk = hp * SPAN + (dimArr ? dimArr[k] : 0);
          const gKey = held ? tieMask(held, k) * (SPAN * SPAN) + gk : gk;
          let list;
          if (hs === lastHs && gKey === lastGKey) {
            list = lastList;
          } else {
            let group = shared.get(hs);
            if (!group) { group = new Map(); shared.set(hs, group); }
            list = group.get(gKey);
            if (list === undefined) {
              const out = [];
              if (++gStamp >= 0xffffffff) { grpHpStamp.fill(0); gStamp = 1; }
              const hLo = held ? (held[2 * k] | 0) : -1;
              const hHi = held ? (held[2 * k + 1] & 1) : 1;
              for (let hi = 0; hi < hs.length; hi++) {
                const h = hs[hi];
                const g = gk * HP_BITS + h;
                let res = done.get(g);
                if (!res) {
                  res = { hs: [], pv: null, h2s: null, vLo: null, vHi: null };
                  if (change.same) {
                    const fits = (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h));
                    if (fits && (!allow || (h >= allow[0] && h <= allow[1]))) res.hs.push(h);
                  } else if (change.band) {
                    let lo = change.band === 'up' ? h : 0;
                    let hi2 = change.band === 'down' ? h : M;
                    if (allow) { lo = Math.max(lo, allow[0]); hi2 = Math.min(hi2, allow[1]); }
                    for (let x = lo; x <= hi2; x++) res.hs.push(x);
                  } else if (fastPrune) {
                    let row = change._sharedRows?.get(g);
                    if (!row) {
                      row = decodeRowCached(change.table.get(g));
                      change._sharedRows?.set(g, row);
                    }
                    const { h2s, vLo, vHi } = row;
                    const aLo = allow ? allow[0] : 0;
                    const aHi = allow ? allow[1] : HP_BITS;
                    const rhs = [];
                    const pH2s = tied ? [] : null;
                    const pLo = tied ? [] : null;
                    const pHi = tied ? [] : null;
                    for (let j = 0; j < h2s.length; j++) {
                      const h2 = h2s[j];
                      if (h2 < aLo || h2 > aHi) continue;
                      const lo = vLo[j] & viaLo;
                      const hi2 = vHi[j] & viaHi;
                      if (lo | hi2) {
                        rhs.push(h2);
                        if (tied) { pH2s.push(h2); pLo.push(lo); pHi.push(hi2); }
                      }
                    }
                    res.hs = rhs;
                    if (tied) { res.h2s = pH2s; res.vLo = pLo; res.vHi = pHi; }
                  } else if (fastSourcePrune) {
                    const sr = decodeSourceRowCached(change.table.get(g));
                    const { sis: srSis, siOff, h2s, vLo, vHi } = sr;
                    const aLo = allow ? allow[0] : 0;
                    const aHi = allow ? allow[1] : HP_BITS;
                    const rhs = [];
                    const pLo = tied ? [] : null;
                    const pHi = tied ? [] : null;
                    if (++hStamp >= 0xffffffff) { hpStamp.fill(0); hStamp = 1; }
                    for (let qi = 0; qi < srSis.length; qi++) {
                      if (siOk && !siOk[srSis[qi]]) continue;
                      for (let p = siOff[qi], end = siOff[qi + 1]; p < end; p++) {
                        const h2 = h2s[p];
                        if (h2 < aLo || h2 > aHi) continue;
                        if (!pLo && hpStamp[h2] === hStamp) continue;
                        const lo = vLo[p] & viaLo;
                        const hi2 = vHi[p] & viaHi;
                        if (!(lo | hi2)) continue;
                        if (hpStamp[h2] !== hStamp) {
                          hpStamp[h2] = hStamp;
                          const slot = rhs.length;
                          hpSlot[h2] = slot;
                          rhs.push(h2);
                          if (pLo) { pLo.push(lo); pHi.push(hi2); }
                        } else if (pLo) {
                          const slot = hpSlot[h2];
                          pLo[slot] |= lo;
                          pHi[slot] |= hi2;
                        }
                      }
                    }
                    res.hs = rhs;
                    if (tied) { res.h2s = rhs; res.vLo = pLo; res.vHi = pHi; }
                  } else {
                    const pairs = change.table.get(g);
                    if (pairs && pairs.length) {
                      const amounts = change.dealtOf ? change.dealtOf.get(g) : null;
                      const byHpSet = change.dealtByHp ? change.dealtByHp.get(hp) : undefined;
                      const fatal = survived ? change.lethal?.get(g) : null;
                      const aLo = allow ? allow[0] : 0;
                      const aHi = allow ? allow[1] : HP_BITS;
                      const rhs = [];
                      const pLo = tied ? [] : null;
                      const pHi = tied ? [] : null;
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
                        let slot;
                        if (hpStamp[h2] !== hStamp) {
                          hpStamp[h2] = hStamp;
                          slot = rhs.length;
                          hpSlot[h2] = slot;
                          rhs.push(h2);
                          if (pLo) { pLo.push(0); pHi.push(0); }
                        } else {
                          slot = hpSlot[h2];
                        }
                        if (pLo) {
                          if (v < 32) pLo[slot] |= (1 << v);
                          else pHi[slot] = 1;
                        }
                      }
                      res.hs = rhs;
                      if (tied) { res.h2s = rhs; res.vLo = pLo; res.vHi = pHi; }
                    }
                  }
                  done.set(g, res);
                }
                if (tied && res.h2s) {
                  const rh2s = res.h2s;
                  const rvLo = res.vLo;
                  const rvHi = res.vHi;
                  for (let j = 0; j < rh2s.length; j++) {
                    if ((rvLo[j] & hLo) | (rvHi[j] & hHi)) {
                      const h2 = rh2s[j];
                      if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
                    }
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
              group.set(gKey, list);
            }
            lastHs = hs; lastGKey = gKey; lastList = list;
          }
          if (!list) continue;
          let keptHs;
          if (list === lastInterList && oldHs === lastInterOld) {
            keptHs = lastKeptHs;
          } else {
            let byOld = interMemo.get(list);
            if (!byOld) { byOld = new Map(); interMemo.set(list, byOld); }
            keptHs = byOld.get(oldHs);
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
            lastInterList = list; lastInterOld = oldHs; lastKeptHs = keptHs;
          }
          if (keptHs) next.set(k, keptHs);
        }
        cur = next;
      }
      rec.chain = cur;
    }
  };
  const backwardTrace = () => {
    let moved = false;
    let diedMidway = false;
    for (const rec of recs) {
      if (!rec.history.length) continue;
      let topAlive = -1;
      const lastProven = rec.history.findLastIndex(e => e.token !== null || e.change.gate || e.change.final || e.change.noDealt);
      const reads = new Map();
      for (const { change } of rec.history) {
        const s = tiedStat(rec, change);
        if (s) reads.set(s, (reads.get(s) || 0) + 1);
      }
      const track = [...reads].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      const full = track ? maskOf(rec.flat[track]) : ALL_VALUES;
      let aliveVals = null;
      let aliveKs = null;
      let aliveLen = 0;
      let prevVals = null;
      let prevKs = null;
      let prevLen = 0;
      let aliveGroups = null;
      let aliveIsArr = false;
      const starts = new Map();
      const initFlatAlive = () => {
        aliveVals = bwValsA;
        aliveKs = bwKsA;
        aliveLen = 0;
        prevVals = bwValsB;
        prevKs = bwKsB;
        prevLen = 0;
      };
      if (!exact && !(track && rec.ties[track]) && rec.chain instanceof KeyChain && rec.chain.groups) {
        aliveGroups = [];
        if (full) {
          const groups = rec.chain.groups;
          if (!track) {
            aliveIsArr = true;
            for (let gi = 0; gi < groups.length; gi++) {
              const g = groups[gi];
              aliveGroups.push({ hp: g.hp, def: g.def, spd: g.spd, val: g.val, keys: g.keys, src: g, root: g });
            }
          } else {
            for (let gi = 0; gi < groups.length; gi++) {
              const g = groups[gi];
              const hs = g.val;
              let mMap = starts.get(hs);
              if (!mMap) { mMap = new Map(hs.map(h => [h, full])); starts.set(hs, mMap); }
              aliveGroups.push({ hp: g.hp, def: g.def, spd: g.spd, val: mMap, keys: g.keys, src: g, root: g });
            }
          }
        }
      } else {
        initFlatAlive();
        const tTie = track ? rec.ties[track] : null;
        const addStart = (k, hs) => {
          const m = tTie ? maskAnd(full, tieMask(tTie, k)) : full;
          if (!m) return;
          let byMask = starts.get(hs);
          if (!byMask) { byMask = new Map(); starts.set(hs, byMask); }
          let sm = byMask.get(m);
          if (!sm) { sm = new Map(hs.map(h => [h, m])); byMask.set(m, sm); }
          aliveVals[k] = sm;
          aliveKs[aliveLen++] = k;
        };
        if (rec.chain instanceof KeyChain && rec.chain.groups) {
          const gs = rec.chain.groups;
          for (let gi = 0; gi < gs.length; gi++) {
            const g = gs[gi];
            const ks = g.keys;
            const hs = g.val;
            for (let ki = 0; ki < ks.length; ki++) addStart(ks[ki], hs);
          }
        } else if (rec.chain instanceof FlatKeyMap) {
          const cks = rec.chain.ks;
          const cvals = rec.chain.vals;
          const clen = rec.chain.len;
          for (let ci = 0; ci < clen; ci++) {
            const k = cks[ci];
            const hs = cvals[k];
            if (hs !== undefined) addStart(k, hs);
          }
        } else {
          for (const [k, hs] of rec.chain) addStart(k, hs);
        }
      }
      const materializeAlive = () => {
        initFlatAlive();
        const conv = aliveIsArr ? new Map() : null;
        for (let gi = 0; gi < aliveGroups.length; gi++) {
          const a = aliveGroups[gi];
          const ks = a.keys;
          let v = a.val;
          if (conv) {
            let m = conv.get(v);
            if (!m) { m = new Map(v.map(h => [h, full])); conv.set(v, m); }
            v = m;
          }
          for (let j = 0; j < ks.length; j++) {
            const k = ks[j];
            aliveVals[k] = v;
            aliveKs[aliveLen++] = k;
          }
        }
        aliveGroups = null;
        aliveIsArr = false;
      };
      rec.alive = exact ? [] : null;
      try {
      for (let i = rec.history.length - 1; i >= 0; i--) {
        if (exact) {
          const stateKeys = new Map();
          const map = new Map();
          for (let ai = 0; ai < aliveLen; ai++) {
            const k = aliveKs[ai];
            const states = aliveVals[k];
            let ks = stateKeys.get(states);
            if (!ks) { ks = [...states.keys()]; stateKeys.set(states, ks); }
            map.set(k, ks);
          }
          rec.alive[i] = map;
        }
        const { change, token, survived, pre } = rec.history[i];
        const proven = i <= lastProven;
        const seen = change.via && token !== null ? new Uint8Array(SPAN) : null;
        const viaAllow = proven ? viaAliveOf(change.via) : null;
        const siOk = proven ? sourceMaskOf(change) : null;
        const siSeen = proven && token !== null && change.sourceGate?.allowSet ? new Uint8Array(change.sourceStates.length) : null;
        const sameSeen = proven && change.same && change.allowSet ? new Set() : null;
        const membersOf = change.sourceStates
          ? si => (change.sourceMembers ? change.sourceMembers[si] : [change.sourceStates[si]])
          : null;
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
        const rawLoop = !!(passed || dealtPassed || tagAllow || dealtVictimOk || dealtSeen || change.dealtByHp || siOk || siOut);
        const tied = tiedStat(rec, change);
        const follows = tied !== null && tied === track;
        const held = tied && !follows ? rec.ties[tied] : null;
        const wantByKey = !!(tied && !follows && token !== null);
        const byKey = wantByKey && aliveGroups !== null ? new Map() : null;
        let flatTieN = 0;
        const allowAt = new Map();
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
        const rawSig = rawLoop && !tagAllow && !dealtVictimOk && !change.dealtOk && !change.dealtByHp
          ? `${passed ? 1 : 0}${dealtPassed ? 1 : 0}${siOut ? 1 : 0}|${maskSig(viaAllow)}|${maskSig(siOk)}` : null;
        const rawRowOf = (g, hp, h) => {
          let row = rawRows.get(g);
          if (!row) {
            row = buildRawRow(
              change.table.get(g),
              fatalOf?.get(g),
              change.dealtOf ? change.dealtOf.get(g) : null,
              change.dealtByHp ? change.dealtByHp.get(hp) : undefined,
              h, viaAllow, siOk, tagAllow, dealtVictimOk, change.dealtOk, !!change.dealtByHp,
              !!passed, !!dealtPassed, !!siOut, rawSig, VERIFY_TRACE,
            );
            rawRows.set(g, row);
          }
          return row;
        };
        const shareable = !sameSeen;
        const shared = shareable ? new Map() : null;
        const canGroupStep = aliveGroups !== null && pre instanceof KeyChain && pre.groups
          && shareable && !held && !change.allowDims
          && aliveGroups.every(a => a.src && a.src.parentChainId === pre.id && (!change.dim || a[change.dim] >= 0));
        let prevKeyCount = 0;
        let prevGroups = null;
        if (canGroupStep && aliveIsArr) {
          prevGroups = [];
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
            const M = maxHp(rec, hp);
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
                  ok = !!byHpBool[h] && (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h));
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
                    const { h2s, vLo, vHi } = row;
                    if (seen) {
                      for (let j = 0; j < h2s.length; j++) {
                        if (!byHpBool[h2s[j]]) continue;
                        const lo = vLo[j] & allowLo;
                        const hi = vHi[j] & allowHi;
                        if (lo | hi) { ok = true; seenLo |= lo; seenHi |= hi; }
                      }
                    } else {
                      for (let j = 0; j < h2s.length; j++) {
                        if (!byHpBool[h2s[j]]) continue;
                        if ((vLo[j] & allowLo) | (vHi[j] & allowHi)) { ok = true; break; }
                      }
                    }
                  } else {
                    const after = fatal ? row.after : row.uAfter;
                    const at = fatal ? row.at : row.uAt;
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
              prevKeyCount += a.keys.length;
            }
          }
          if (seen) {
            if (seenLo) for (let v = 0; v < 32; v++) if (seenLo & (1 << v)) seen[v] = 1;
            if (seenHi) seen[32] = 1;
          }
        } else if (canGroupStep) {
          prevGroups = [];
          const noTrack = !track;
          for (let gi = 0; gi < aliveGroups.length; gi++) {
            const a = aliveGroups[gi];
            const p = a.src.parent;
            const hs = p.val;
            const later = a.val;
            const hp = a.hp;
            const M = maxHp(rec, hp);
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
                  if (later.has(h) && (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h))) {
                    m = later.get(h);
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
                    m = noTrack ? full : maskOr(m, follows ? maskBit(v) : mx);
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
                  const after = fatal ? row.after : row.uAfter;
                  const at = fatal ? row.at : row.uAt;
                  if (noTrack && !vs && !follows && !fatal && !change.dealtOk) {
                    if (seen) {
                      for (let j = 0; j < after.length; j++) {
                        const h2 = after[j];
                        if (!(h2 <= M + 1 ? byHp[h2] : later.get(h2))) continue;
                        const v = at[j];
                        if (viaAllow && !viaAllow[v]) continue;
                        m = full;
                        seen[v] = 1;
                      }
                    } else {
                      for (let j = 0; j < after.length; j++) {
                        const h2 = after[j];
                        if (!(h2 <= M + 1 ? byHp[h2] : later.get(h2))) continue;
                        if (viaAllow && !viaAllow[at[j]]) continue;
                        m = full;
                        break;
                      }
                    }
                  } else {
                    for (let j = 0; j < after.length; j++) {
                      if (fatal && !fatal[j]) continue;
                      const h2 = fatal ? 1 : after[j];
                      const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                      if (!mx) continue;
                      const v = at[j];
                      if (viaAllow && !viaAllow[v]) continue;
                      if (change.dealtOk && !change.dealtOk.has(v * HP_BITS + h - h2)) continue;
                      if (follows && !maskHas(mx, v)) continue;
                      m = noTrack ? full : maskOr(m, follows ? maskBit(v) : mx);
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
              prevKeyCount += a.keys.length;
              if (byKey) for (let j = 0; j < a.keys.length; j++) byKey.set(a.keys[j], had.vs);
            }
          }
        } else {
          if (aliveGroups !== null) materializeAlive();
          prevLen = 0;
          let viaLo = 0xffffffff | 0;
          let viaHi = 1;
          if (viaAllow) {
            viaLo = 0; viaHi = 0;
            for (let v = 0; v < 32; v++) if (viaAllow[v]) viaLo |= (1 << v);
            if (viaAllow[32]) viaHi = 1;
          }
          const fullLo = full | 0;
          const fullHi = full >= WORD ? 1 : 0;
          let seenLoAll = 0;
          let seenHiAll = 0;
          const dimArr = change.dim ? KEY_DIM[change.dim] : null;
          const allowDimArr = change.allowDims ? KEY_DIM[change.allowDims.dim] : null;
          const allowDimSet = change.allowDims ? change.allowDims.values : null;
          let lastHs = null;
          let lastLater = null;
          let lastGroup = null;
          let lastGKey = -1;
          let lastHad = undefined;
          const stepBackKey = (k, hs) => {
            const later = aliveVals[k];
            if (!later) return;
            if (allowDimArr && !allowDimSet.has(allowDimArr[k])) return;
            const hp = KEY_HP[k];
            const M = maxHp(rec, hp);
            let allow = null;
            if (token !== null) {
              if (!allowAt.has(M)) allowAt.set(M, allowed(rec, M, token, survived));
              allow = allowAt.get(M);
              if (!allow) return;
            }
            const gk = hp * SPAN + (dimArr ? dimArr[k] : 0);
            const gKey = held ? tieMask(held, k) * (SPAN * SPAN) + gk : gk;
            let group = null;
            if (shared) {
              if (hs === lastHs && later === lastLater) {
                if (gKey === lastGKey) {
                  if (lastHad) {
                    prevVals[k] = lastHad.keep;
                    prevKs[prevLen++] = k;
                    if (wantByKey) { tieFlatKs[flatTieN] = k; tieFlatVals[flatTieN] = lastHad.vs; flatTieN++; }
                  }
                  return;
                }
                group = lastGroup;
              } else {
                let byLater = shared.get(hs);
                if (!byLater) { byLater = new Map(); shared.set(hs, byLater); }
                group = byLater.get(later);
                if (!group) { group = new Map(); byLater.set(later, group); }
                lastHs = hs; lastLater = later; lastGroup = group; lastGKey = -1;
              }
              const had = group.get(gKey);
              if (had !== undefined) {
                lastGKey = gKey; lastHad = had;
                if (had) {
                  prevVals[k] = had.keep;
                  prevKs[prevLen++] = k;
                  if (wantByKey) { tieFlatKs[flatTieN] = k; tieFlatVals[flatTieN] = had.vs; flatTieN++; }
                }
                return;
              }
            }
            const keep = new Map();
            const vs = wantByKey ? new Set() : null;
            let vsLo = 0;
            let vsHi = 0;
            const aLo = held ? (viaLo & held[2 * k]) : viaLo;
            const aHi = held ? (viaHi & (held[2 * k + 1] & 1)) : viaHi;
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
                if (later.has(h) && (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h))) {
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
                  if (held && !tieHas(held, k, v)) continue;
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
                if (!fatal && !change.dealtOk) {
                  const { h2s, vLo, vHi } = row;
                  if (!track) {
                    if (seen || vs) {
                      let sLo = 0;
                      let sHi = 0;
                      for (let j = 0; j < h2s.length; j++) {
                        const h2 = h2s[j];
                        if (!(h2 <= M + 1 ? byHp[h2] : later.get(h2))) continue;
                        const lo = vLo[j] & aLo;
                        const hi2 = vHi[j] & aHi;
                        if (lo | hi2) { m = full; sLo |= lo; sHi |= hi2; }
                      }
                      if (seen) { seenLoAll |= sLo; seenHiAll |= sHi; }
                      if (vs) { vsLo |= sLo; vsHi |= sHi; }
                    } else {
                      for (let j = 0; j < h2s.length; j++) {
                        const h2 = h2s[j];
                        if (!(h2 <= M + 1 ? byHp[h2] : later.get(h2))) continue;
                        if ((vLo[j] & aLo) | (vHi[j] & aHi)) { m = full; break; }
                      }
                    }
                  } else if (follows) {
                    let mLo = 0;
                    let mHi = 0;
                    for (let j = 0; j < h2s.length; j++) {
                      const h2 = h2s[j];
                      const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                      if (!mx) continue;
                      const lo = vLo[j] & aLo & (mx | 0);
                      const hi2 = vHi[j] & aHi & (mx >= WORD ? 1 : 0);
                      if (lo | hi2) {
                        mLo |= lo;
                        mHi |= hi2;
                        if (!seen && !vs && mLo === fullLo && mHi === fullHi) break;
                      }
                    }
                    if (mLo | mHi) {
                      m = ((mLo >>> 0) + (mHi ? WORD : 0));
                      if (seen) { seenLoAll |= mLo; seenHiAll |= mHi; }
                      if (vs) { vsLo |= mLo; vsHi |= mHi; }
                    }
                  } else {
                    let mLo = 0;
                    let mHi = 0;
                    let sLo = 0;
                    let sHi = 0;
                    for (let j = 0; j < h2s.length; j++) {
                      const h2 = h2s[j];
                      const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                      if (!mx) continue;
                      const lo = vLo[j] & aLo;
                      const hi2 = vHi[j] & aHi;
                      if (lo | hi2) {
                        mLo |= (mx | 0);
                        mHi |= (mx >= WORD ? 1 : 0);
                        sLo |= lo;
                        sHi |= hi2;
                        if (!seen && !vs && mLo === fullLo && mHi === fullHi) break;
                      }
                    }
                    if (mLo | mHi) {
                      m = ((mLo >>> 0) + (mHi ? WORD : 0));
                      if (seen) { seenLoAll |= sLo; seenHiAll |= sHi; }
                      if (vs) { vsLo |= sLo; vsHi |= sHi; }
                    }
                  }
                } else {
                  const after = fatal ? row.after : row.uAfter;
                  const at = fatal ? row.at : row.uAt;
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
            if (vs && (vsLo | vsHi)) {
              let b = vsLo;
              while (b) {
                const bit = b & -b;
                vs.add(31 - Math.clz32(bit));
                b ^= bit;
              }
              if (vsHi) vs.add(32);
            }
            if (byHp) for (const x of later.keys()) if (x <= M + 1) byHp[x] = 0;
            const entry = keep.size ? { keep, vs } : null;
            if (group) {
              group.set(gKey, entry);
              lastGKey = gKey; lastHad = entry;
            }
            if (entry) {
              prevVals[k] = keep;
              prevKs[prevLen++] = k;
              if (wantByKey) { tieFlatKs[flatTieN] = k; tieFlatVals[flatTieN] = vs; flatTieN++; }
            }
          };
          if (pre instanceof KeyChain && pre.groups) {
            const gs = pre.groups;
            for (let gi = 0; gi < gs.length; gi++) {
              const g = gs[gi];
              const ks = g.keys;
              const hs = g.val;
              for (let ki = 0; ki < ks.length; ki++) stepBackKey(ks[ki], hs);
            }
          } else if (pre instanceof FlatKeyMap) {
            const pks = pre.ks;
            const pvals = pre.vals;
            const plen = pre.len;
            for (let pi = 0; pi < plen; pi++) {
              const k = pks[pi];
              const hs = pvals[k];
              if (hs !== undefined) stepBackKey(k, hs);
            }
          } else {
            for (const [k, hs] of pre) stepBackKey(k, hs);
          }
          if (seen && (seenLoAll | seenHiAll)) {
            let b = seenLoAll;
            while (b) {
              const bit = b & -b;
              seen[31 - Math.clz32(bit)] = 1;
              b ^= bit;
            }
            if (seenHiAll) seen[32] = 1;
          }
        }
        if (wantByKey) {
          if (byKey && byKey.size) {
            if (tie(rec, tied, byKey)) moved = true;
          } else if (flatTieN > 0) {
            if (tieFlat(rec, tied, tieFlatKs, tieFlatVals, flatTieN)) moved = true;
            for (let ti = 0; ti < flatTieN; ti++) tieFlatVals[ti] = undefined;
          }
        }
        if (sameSeen && shrinkSet(change.allowSet, sameSeen)) moved = true;
        if (siSeen) {
          const keepPairs = new Set();
          for (let si = 0; si < siSeen.length; si++) {
            if (!siSeen[si]) continue;
            for (const [sM, sH] of membersOf(si)) if (sM !== null) keepPairs.add(sM * HP_BITS + sH);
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
          if (topAlive < 0) topAlive = prevKeyCount;
          aliveGroups = prevGroups;
        } else {
          if (topAlive < 0) topAlive = prevLen;
          for (let ai = 0; ai < aliveLen; ai++) aliveVals[aliveKs[ai]] = undefined;
          const tv = aliveVals; aliveVals = prevVals; prevVals = tv;
          const tk = aliveKs; aliveKs = prevKs; prevKs = tk;
          aliveLen = prevLen;
          prevLen = 0;
        }
      }
      if (aliveGroups !== null) {
        let finalCount = 0;
        for (let gi = 0; gi < aliveGroups.length; gi++) finalCount += aliveGroups[gi].keys.length;
        if (topAlive >= 0 && finalCount < topAlive) diedMidway = true;
        if (track) {
          let tn = 0;
          const valsMemo = new Map();
          for (let gi = 0; gi < aliveGroups.length; gi++) {
            const states = aliveGroups[gi].val;
            let vs = valsMemo.get(states);
            if (!vs) {
              let m = 0;
              for (const x of states.values()) m = maskOr(m, x);
              vs = maskValues(m);
              valsMemo.set(states, vs);
            }
            const ks = aliveGroups[gi].keys;
            for (let j = 0; j < ks.length; j++) { tieFlatKs[tn] = ks[j]; tieFlatVals[tn] = vs; tn++; }
          }
          if (tieFlat(rec, track, tieFlatKs, tieFlatVals, tn)) moved = true;
          for (let ti = 0; ti < tn; ti++) tieFlatVals[ti] = undefined;
        }
        rec.pathGroups = aliveGroups;
        rec.pathMask = null;
      } else {
        if (topAlive >= 0 && aliveLen < topAlive) diedMidway = true;
        if (track) {
          const valsMemo = new Map();
          for (let ai = 0; ai < aliveLen; ai++) {
            const k = aliveKs[ai];
            const states = aliveVals[k];
            let vs = valsMemo.get(states);
            if (!vs) {
              let m = 0;
              for (const x of states.values()) m = maskOr(m, x);
              vs = maskValues(m);
              valsMemo.set(states, vs);
            }
            tieFlatKs[ai] = k;
            tieFlatVals[ai] = vs;
          }
          if (tieFlat(rec, track, tieFlatKs, tieFlatVals, aliveLen)) moved = true;
          for (let ti = 0; ti < aliveLen; ti++) tieFlatVals[ti] = undefined;
        }
        const pathMask = new Uint8Array(KEYS);
        for (let ai = 0; ai < aliveLen; ai++) pathMask[aliveKs[ai]] = 1;
        rec.pathMask = pathMask;
        rec.pathGroups = null;
      }
      } finally {
        if (aliveVals) for (let ai = 0; ai < aliveLen; ai++) aliveVals[aliveKs[ai]] = undefined;
        if (prevVals) for (let pi = 0; pi < prevLen; pi++) prevVals[prevKs[pi]] = undefined;
      }
    }
    return { moved, diedMidway };
  };

  for (let pass = 0; pass < 16; pass++) {
    if (pass > 0) pruneForwardTrace();
    if (intervalMiss) return null;
    const cutRecs = new Set();
    const { moved, diedMidway } = backwardTrace();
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
      if (!rec.pathMask) continue;
      const pm = rec.pathMask;
      const cks = rec.chain instanceof KeyChain || rec.chain instanceof FlatKeyMap ? rec.chain.toKeys() : [...rec.chain.keys()];
      for (let ci = 0; ci < cks.length; ci++) {
        const k = cks[ci];
        if (!pm[k]) { rec.chain.delete(k); cutRecs.add(rec); }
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
    const cks = rec.chain instanceof KeyChain || rec.chain instanceof FlatKeyMap ? rec.chain.toKeys() : [...rec.chain.keys()];
    const sup = supported(cks, rec.flat, rec.ties);
    const keepMask = new Uint8Array(KEYS);
    for (let si = 0; si < sup.keys.length; si++) keepMask[sup.keys[si]] = 1;
    for (let ci = 0; ci < cks.length; ci++) if (!keepMask[cks[ci]]) rec.chain.delete(cks[ci]);
    for (const x of FLAT) rec.flat[x] = sup.dom[x];
  }

  let outExact = null;
  let outRolls = null;
  let outCoupled = coupled;
  if (exact) {
    const entries = [];
    for (const rec of recs) for (const [i, e] of rec.history.entries()) entries.push({ rec, i, e });
    entries.sort((x, y) => x.e.seq - y.e.seq);
    const cur = new Map();
    const chosen = new Map(recs.map(rec => [rec, []]));
    const rollsMap = new Map();
    const dealtBy = new Map();
    let pCoupled = Infinity;
    let cutAt = unprovedAt;
    let stopAt = Infinity;
    const unproved = new Set();
    const secretAt = new Map();
    const omniAt = new Map();
    for (const rec of recs) {
      for (const { at, hist } of rec.shown) {
        const split = !rec.exact && at >= 2 && /^\|split\|/.test(tracePre[at - 2] || '');
        const exactAt = split && tracePre[at] !== tracePre[at - 1] ? at - 1 : at;
        secretAt.set(`${rec.id}|${hist}`, exactAt);
        omniAt.set(`${rec.id}|${hist}`, split ? at - 1 : at);
      }
    }
    const scaffoldHp = (rec, hist) => {
      const at = secretAt.get(`${rec.id}|${hist}`);
      const m = at === undefined ? null : /^(\d+)\//.exec(String(hpLine(tracePre[at])?.token || ''));
      return m ? Number(m[1]) : null;
    };
    const entryOfChange = new Map();
    const lastEntryOfRec = new Map();
    const prevOfEntry = new Int32Array(entries.length).fill(-1);
    const lastBefore = entries.map(() => new Map());
    for (let idx = 0; idx < entries.length; idx++) {
      const { rec, e } = entries[idx];
      entryOfChange.set(e.change, idx);
      if (lastEntryOfRec.has(rec)) prevOfEntry[idx] = lastEntryOfRec.get(rec);
      for (const [r, prevIdx] of lastEntryOfRec) lastBefore[idx].set(r, prevIdx);
      lastEntryOfRec.set(rec, idx);
    }
    const depsOf = (idx) => {
      const { e } = entries[idx];
      const out = new Set();
      if (prevOfEntry[idx] >= 0) out.add(prevOfEntry[idx]);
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
      return out;
    };
    const liveRecs = new Array(entries.length);
    const liveDealt = new Array(entries.length);
    {
      const seenRecs = new Set();
      const neededDealt = new Set();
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
        neededDealt.delete(idx);
        liveRecs[idx] = [...seenRecs];
        liveDealt[idx] = [...neededDealt];
      }
    }
    const nogood = new Map();
    let pathSteps = 4096;
    const step = (idx) => {
      if (idx === entries.length) return true;
      const stateKey = `${idx}|${liveRecs[idx].map(r => `${cur.get(r)?.[0] ?? -1}:${cur.get(r)?.[1] ?? -1}`).join(',')}|${liveDealt[idx].map((u) => {
        const d = dealtBy.get(entries[u].e.change);
        return d ? `${d.amount}:${d.v}` : '';
      }).join(',')}`;
      if (nogood.has(stateKey)) return nogood.get(stateKey);
      if (--pathSteps < 0) return new Set();
      const { rec, i, e } = entries[idx];
      const aliveMap = rec.alive?.[i];
      if (!aliveMap) return new Set();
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
      const later = aliveMap.get(k) || [];
      const hp = KEY_HP[k];
      const M = maxHp(rec, hp);
      const realFace = e.change.realFace;
      const candidates = [];
      if (e.change.same) {
        if (later.includes(h) && (!e.change.allowDims || e.change.allowDims.values.has(KEY_DIM[e.change.allowDims.dim][k]))
          && (!e.change.allowSet || e.change.allowSet.has(M * HP_BITS + h)) && (!e.change.allow || e.change.allow(M, h))) {
          candidates.push({ h2: h, v: null, roll: undefined });
        }
      } else if (e.change.band) {
        const lo = e.change.band === 'up' ? h : 0;
        const hi = e.change.band === 'down' ? h : M;
        for (const x of later) if (x >= lo && x <= hi) candidates.push({ h2: x, v: null, roll: undefined });
      } else {
        const attacker = e.change.sourceStates ? cur.get(e.change.dealtBy) : null;
        const dimExtras = e.change.sourceStates
          ? (e.change.extras || []).map((ex, m) => (!FLAT.includes(ex.stat) ? { col: 2 + m, stat: ex.stat, cur: cur.get(byId.get(ex.owner)) } : null)).filter(x => x?.cur)
          : [];
        const stepTied = tiedStat(rec, e.change);
        const stepHeld = stepTied ? rec.ties[stepTied] : null;
        const stepVia = viaAliveOf(e.change.via);
        const g = (hp * SPAN + (e.change.dim ? KEY_DIM[e.change.dim][k] : 0)) * HP_BITS + h;
        const packs = e.change.table.get(g) || [];
        const rs = e.change.rolls?.get(g);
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
        const addCand = (h2, v, roll) => {
          const candKey = `${h2}|${v}`;
          const prev = byCandKey.get(candKey);
          if (!prev) {
            const c = { h2, v, roll };
            byCandKey.set(candKey, c);
            candidates.push(c);
          } else if (realFace !== null && realFace !== undefined && roll === realFace) {
            prev.roll = roll;
          } else if (roll !== undefined && roll < ROLLS
            && (prev.roll === undefined || prev.roll >= ROLLS || roll === e.change.realRoll)) {
            prev.roll = roll;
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
          addCand(h2, v, rs ? rs[j] : undefined);
        }
      }
      if (!candidates.length) {
        const outDeps = depsOf(idx);
        if (pathSteps >= 0) nogood.set(stateKey, outDeps);
        return outDeps;
      }
      const own = e.token !== null ? scaffoldHp(rec, i) : null;
      if (candidates.length > 1 && (own !== null || e.change.backUncertain)) {
        const rankCand = (c) => {
          const ownRoll = !e.change.backUncertain || (c.roll !== undefined && c.roll < ROLLS);
          const matchesOwn = own !== null && c.h2 === own;
          return (ownRoll ? 2 : 0) + (matchesOwn ? 1 : 0);
        };
        candidates.sort((a, b) => rankCand(b) - rankCand(a));
      }
      const ownDeps = depsOf(idx);
      const accConflict = new Set();
      const prevCur = cur.get(rec);
      const prevCoupled = pCoupled;
      const prevCutAt = cutAt;
      const prevStopAt = stopAt;
      const hasRollSlot = e.change.rollAt !== null && e.change.rollAt !== undefined;
      const hadRoll = hasRollSlot && rollsMap.has(e.change.rollAt);
      const prevRoll = hadRoll ? rollsMap.get(e.change.rollAt) : undefined;
      const hadDealt = dealtBy.has(e.change);
      const prevDealt = dealtBy.get(e.change);
      const lineAt = omniAt.get(`${rec.id}|${i}`);
      const hadUnproved = lineAt !== undefined && unproved.has(lineAt);
      for (const cand of candidates) {
        const { h2 } = cand;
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
        if (cand.v !== null) dealtBy.set(e.change, { amount: h - h2, v: cand.v });
        if (hasRollSlot) {
          if (cand.roll !== undefined && cand.roll < ROLLS) rollsMap.set(e.change.rollAt, cand.roll);
          else rollsMap.delete(e.change.rollAt);
        }
        const res = step(idx + 1);
        if (res === true) return true;
        if (prevCur !== undefined) cur.set(rec, prevCur); else cur.delete(rec);
        chosen.get(rec)[i] = undefined;
        pCoupled = prevCoupled;
        cutAt = prevCutAt;
        stopAt = prevStopAt;
        if (lineAt !== undefined && !hadUnproved) unproved.delete(lineAt);
        if (hadDealt) dealtBy.set(e.change, prevDealt); else dealtBy.delete(e.change);
        if (hasRollSlot) { if (hadRoll) rollsMap.set(e.change.rollAt, prevRoll); else rollsMap.delete(e.change.rollAt); }
        if (pathSteps < 0 || !res.has(idx)) return res;
        for (const dIdx of res) if (dIdx !== idx) accConflict.add(dIdx);
        for (const dIdx of ownDeps) accConflict.add(dIdx);
      }
      if (pathSteps >= 0) nogood.set(stateKey, accConflict);
      return accConflict;
    };
    let found = null;
    if (step(0) === true) {
      const tokens = new Map();
      let okTok = true;
      for (const rec of recs) {
        if (rec.exact) continue;
        const k = cur.get(rec)?.[0];
        if (k === undefined) continue;
        for (const { hist, ahead } of rec.shown) {
          if (ahead) continue;
          const h = chosen.get(rec)[hist];
          if (h === undefined) { okTok = false; break; }
          tokens.set(secretAt.get(`${rec.id}|${hist}`), h ? `${h}/${maxHp(rec, KEY_HP[k])}` : '0');
        }
        if (!okTok) break;
      }
      if (okTok) found = { tokens, rolls: rollsMap, coupled: pCoupled, cutAt, stopAt, unproved };
    }
    outCoupled = Math.min(coupled, found?.coupled ?? Infinity, beforeTurn);
    outExact = found && exactTurns(tracePre, found.tokens, tracePrefix, outCoupled, found.cutAt, found.stopAt, found.unproved);
    outRolls = found?.rolls || null;
  }

  return {
    recs: recs.map((rec, i) => ({
      id: rec.id,
      keys: rec.chain ? (rec.chain instanceof KeyChain || rec.chain instanceof FlatKeyMap ? rec.chain.toKeys() : [...rec.chain.keys()]) : rec.knKeys,
      flat: rec.flat,
      ties: rec.ties,
      seen: !!rec.chain,
      needsNaturePass: recMeta[i].needsNaturePass,
      lent: recMeta[i].lent,
      partners: recMeta[i].partners,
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

async function evidencePassOnce({ inputLog, observed, channel, knowledge, cache, simCache = cache, record, exact = false, truth = null, beforeTurn = Infinity, lenient = false, fixedParty = false, joints = false, traceOnly = false, hidden = null, natureHits = false, disguiseCandidates = null }) {
  // The reads under every hidden item and ability have no trace: a pass with
  // any is never replayed from one, nor records one.
  const hiddenAny = !!hidden && Object.keys(hidden).length > 0;
  if (lenient && (exact || record)) throw new Error('a lenient pass is a lookahead: it proves nothing and records nothing');
  if (fixedParty && !lenient) throw new Error('a fixed party is only a guess for the lookahead');
  const traceKey = `trace|${channel}|${beforeTurn}`;
  if (traceOnly && (record || lenient || truth || hiddenAny || !cache.has(traceKey) || !cache.has('raw'))) return null;
  const lines = (Array.isArray(inputLog) ? inputLog : String(inputLog).split('\n'))
    .map(l => String(l).trimEnd())
    .filter(l => l.startsWith('>'));
  let pre = cache.get('raw');
  if (!pre) { pre = await replayRaw(lines); cache.set('raw', pre); }
  const view = channelView(pre, channel);
  const hitKeys = !lenient && !exact && [...knowledge.values()].some(kn => kn.natures || kn.nature) ? new Map() : null;
  const prefix = verifiedPrefix(view, observed, beforeTurn, lenient, hitKeys);
  if (!record && !lenient && !truth && !hiddenAny) {
    const trace = cache.get(traceKey);
    if (trace && trace.pre === pre && trace.prefixCutoff === prefix.cutoffAt && trace.prefixObserved === prefix.observedLine
      && trace.prefixVerifiedAll === !!prefix.verifiedAll && isSubsetKnowledge(knowledge, trace.baseKnowledge)) {
      const replayed = replayEvidenceTrace(trace, { knowledge, cache, exact, beforeTurn, joints });
      if (replayed) {
        count('evidence passes replayed from trace');
        // Feedback uses the already recorded trace even under verification.
        // Ordinary joint passes exercise the full comparison.
        if (!VERIFY_TRACE || traceOnly) return replayed;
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
  const recordTrace = !lenient && !truth && !hiddenAny && !cache.has(traceKey);
  return evidencePassFull({
    lines, pre, view, prefix, observed, channel, knowledge, cache, simCache,
    record, exact, truth, beforeTurn, lenient, fixedParty, recordTrace, traceKey, joints, hidden, hitKeys, natureHits, disguiseCandidates,
  });
}

/** EV formats use the same verified stream, hidden-equipment alternatives
 * and order reader. They project the simulator's distinct stored stats to
 * EV/IV pairs instead of allocating a joint Stat Point table. */
export async function trainingEvidence({ inputLog, observed, channel, knowledge, hidden, readTraining }) {
  const lines = inputLog.filter(l => l.startsWith('>'));
  const pre = await replayRaw(lines);
  const view = channelView(pre, channel);
  const prefix = verifiedPrefix(view, observed, Infinity, false);
  if (!prefix.verifiedAll) return null;
  return evidencePassFull({
    lines, pre, view, prefix, observed, channel, knowledge, cache: new Map(), simCache: new Map(),
    record: true, exact: false, beforeTurn: Infinity, hidden, readTraining,
  });
}

async function evidencePassFull({ lines, pre, view, prefix, observed, channel, knowledge, cache, simCache, record, exact, truth, beforeTurn, lenient, fixedParty = false, recordTrace, traceKey, joints = false, hidden = null, hitKeys, natureHits, disguiseCandidates, readTraining }) {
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
        const hiddenKey = hidden ? Object.keys(hidden).sort().map(k => {
          const e = hidden[k];
          return `${k}|${e?.items ? e.items.join(',') : ''}|${e?.abilities ? e.abilities.join(',') : ''}`;
        }).join(';') : '';
        const closedCache = c => {
          if (!hidden) return c;
          const byEquipment = (c[HIDDEN_CACHE] ||= new Map());
          if (!byEquipment.has(hiddenKey)) byEquipment.set(hiddenKey, new Map());
          return byEquipment.get(hiddenKey);
        };
        const rawSim = simCache === cache ? closedCache(simCache) : simCache;
        ctx = attachInference(stream.battle, {
          view, prefix, channel, knowledge, cache: closedCache(cache), simCache: closedCache(simCache), rawSimCache: rawSim,
          record, exact, truth, observed, lenient, fixedParty, recordTrace, joints, hidden, hitKeys, natureHits, disguiseCandidates, readTraining,
        });
      }
      await stream.write(line);
      // Draw ordinals count from installation, and `playThrough` installs right
      // after `>start`, so a roll found here is addressed the way a pin is.
      if (line.startsWith('>start')) install(stream.battle);
      if (ctx?.state.ended || (ctx && stream.battle.turn >= beforeTurn)) break;
    }
    if (thrown) throw thrown;
    if (!ctx) throw new Error('the input log makes no choices, so there is nothing to infer from');
    ctx.finish();
    if (exact) {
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
    if (tr) cache.set(traceKey, tr);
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
const EMPTY_SUBS = [];
function keepNow(obj, depth, shallow) {
  let subs = null;
  if (Array.isArray(obj)) {
    const vals = obj.slice();
    if (depth > 0) {
      for (let i = 0; i < vals.length; i++) {
        if (isPlain(vals[i])) {
          if (!subs) subs = [];
          subs.push(keepNow(vals[i], depth - 1, null));
        }
      }
    }
    return { obj, keys: null, vals, subs: subs || EMPTY_SUBS, keySet: null };
  }
  const keys = Object.keys(obj);
  const vals = new Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = obj[k];
    vals[i] = v;
    if (depth > 0 && isPlain(v) && !shallow?.has(k)) {
      if (!subs) subs = [];
      subs.push(keepNow(v, depth - 1, null));
    }
  }
  return { obj, keys, vals, subs: subs || EMPTY_SUBS, keySet: null };
}

function putBack(kept) {
  ownReads++;
  try { putBackNow(kept); } finally { ownReads--; }
}
function putBackNow(kept) {
  const { obj, keys, vals, subs } = kept;
  if (!keys) {
    if (obj.length !== vals.length) obj.length = vals.length;
    for (let i = 0; i < vals.length; i++) if (obj[i] !== vals[i]) obj[i] = vals[i];
  } else {
    const nKeys = keys.length;
    const now = Object.keys(obj);
    let same = now.length === nKeys;
    if (same) {
      for (let i = 0; i < nKeys; i++) {
        const k = keys[i];
        if (now[i] !== k) { same = false; break; }
        if (obj[k] !== vals[i]) obj[k] = vals[i];
      }
    }
    if (!same) {
      let had = kept.keySet;
      if (!had) kept.keySet = had = new Set(keys);
      for (let i = 0; i < now.length; i++) if (!had.has(now[i])) delete obj[now[i]];
      for (let i = 0; i < nKeys; i++) {
        const k = keys[i];
        if (obj[k] !== vals[i]) obj[k] = vals[i];
      }
    }
  }
  for (let i = 0; i < subs.length; i++) putBackNow(subs[i]);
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
    if (x.subs.length !== y.subs.length) return `${path}: ${x.subs.length} / ${y.subs.length} parts`;
    for (let i = 0; i < x.subs.length; i++) {
      const d = diff(x.subs[i], y.subs[i], `${path}>${i}`);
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
function watchProp(p, prop, onGet) {
  const desc = Object.getOwnPropertyDescriptor(p, prop);
  if (!desc) return null;
  if (!('value' in desc)) {
    Object.defineProperty(p, prop, {
      configurable: true, enumerable: desc.enumerable,
      get() { onGet(); return desc.get.call(this); },
      set(v) { desc.set.call(this, v); },
    });
    return () => Object.defineProperty(p, prop, desc);
  }
  let cur = desc.value;
  Object.defineProperty(p, prop, {
    configurable: true, enumerable: desc.enumerable,
    get() { onGet(); return cur; },
    set(v) { cur = v; },
  });
  return () => Object.defineProperty(p, prop, { ...desc, value: cur });
}

function attachInference(battle, { view, prefix, channel, knowledge, cache, simCache = cache, rawSimCache = simCache, record, exact = false, truth = null, observed = null, lenient = false, fixedParty = false, recordTrace = false, joints: keepJoints = false, hidden = null, hitKeys, natureHits, disguiseCandidates, readTraining }) {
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
  let viewPos = 0;
  let hitOrdinal = 0;
  // Inside the simulator's own damage calculation of a dry row, not the
  // snapshot `guarded` takes around it, which reads every field of everyone.
  let calculating = 0;
  // A run of class rows, while its rows are computed: the snapshot the first
  // took (`guarded`).
  let rowRun = null;
  let changeOrdinal = 0;
  let seq = 0;

  // An unanswered dry question aborts the proof currently under construction.
  // Evidence already applied and the real battle's state are outside that scope.
  let hiddenTaint = false;
  // What readied the move of the hit being read (`prepLooked`), by Pokemon.
  let hitPrep = null;
  let hiddenSafe = 0;
  let dryProof = false;
  let checkingHidden = 0;
  const taint = () => {
    if (dryProof || checkingHidden) throw UNRESOLVED_DRY;
    hiddenTaint = true;
  };
  const independent = (read, fallback) => {
    if (!hiddenSlots.length || dryProof) return read();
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
  const memo = (key, make) => {
    if (checkingHidden) return make();
    let value = cache.get(key);
    if (value === undefined) {
      value = make();
      if (!hiddenTaint) cache.set(key, value);
    }
    return value;
  };
  const MAX_SIM_SIGS = 2048;
  const MAX_SIM_CACHE = 131072;
  const internHitSig = (sig, targetCache = simCache) => {
    if (targetCache === cache) return sig;
    const ids = (targetCache.__sigIds ||= new Map());
    let id = ids.get(sig);
    if (id === undefined) {
      if (ids.size >= MAX_SIM_SIGS) ids.delete(ids.keys().next().value);
      id = (targetCache.__nextSigId = (targetCache.__nextSigId || 0) + 1);
      ids.set(sig, id);
    }
    return id;
  };
  const simMemoIn = (targetCache, key, make) => {
    if (checkingHidden) return make();
    let value = targetCache.get(key);
    if (value !== undefined) return value;
    value = make();
    if (targetCache !== cache && targetCache.size >= MAX_SIM_CACHE) {
      let drop = MAX_SIM_CACHE >> 2;
      for (const oldKey of targetCache.keys()) {
        targetCache.delete(oldKey);
        if (--drop <= 0) break;
      }
    }
    if (!hiddenTaint) targetCache.set(key, value);
    return value;
  };
  const simMemo = (key, make) => simMemoIn(simCache, key, make);
  const rawSimMemo = (key, make) => simMemoIn(rawSimCache, key, make);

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
  const noTrace = () => { traceable = false; };
  const traceSteps = [];
  const baseKnowledge = traceable ? new Map([...knowledge].map(([id, kn]) => [id, {
    known: !!kn.known,
    keys: kn.known ? null : kn.keys.slice(),
    dom: kn.known ? null : { atk: kn.dom.atk.slice(), spa: kn.dom.spa.slice(), spe: kn.dom.spe.slice() },
    ties: kn.known ? {} : Object.fromEntries(Object.entries(kn.ties || {}).map(([x, t]) => [x, t.slice()])),
  }])) : null;

  const NATURE_BIT = { atk: 1, def: 2, spa: 4, spd: 8, spe: 16 };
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
      const hpSpecies = pokemon.species;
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
        natureReadMask: 0,
        natureReadExact: false,
        knKeys: readTraining ? null : maskKeys(kn.keys),
        exact: channel === -1 || side.id === `p${channel}`,
        chain: null,
        flat: readTraining ? null : { atk: kn.dom.atk.slice(), spa: kn.dom.spa.slice(), spe: kn.dom.spe.slice() },
        ties: Object.fromEntries(Object.entries(kn.ties || {}).map(([x, t]) => [x, t.slice()])),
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
            table = memo(`stbl|${key}`, () => {
              const t = {};
              const baseEvs = fullEvs(pokemon.set.evs);
              for (const s of STAT_IDS) {
                t[s] = Int32Array.from({ length: SPAN }, (_, v) => battle.statModify(
                  species.baseStats, { ...pokemon.set, nature: natureName, evs: { ...baseEvs, [s]: v } }, s));
              }
              return t;
            });
            byForme.set(key, table);
          }
          byNature.set(natureName || '', table);
          return table[stat][sp];
        },
        ownStat(stat, forme = pokemon.species) {
          return this.statFor(pokemon.set.nature, stat, fullEvs(pokemon.set.evs)[stat], forme);
        },
        // A stat as the simulator computes it for this Pokemon's current forme,
        // or for the forme it had when another Pokemon copied the stat.
        stat(stat, sp, forme = pokemon.species) {
          if (stat !== 'hp') this.natureReadMask |= NATURE_BIT[stat] || 0;
          return this.statFor(candidateNature, stat, sp, forme);
        },
      };
      recs.push(rec);
      byPokemon.set(pokemon, rec);
      byIdent.set(`${side.id}:${pokemon.name}`, rec);

      // A max HP its own Stat Points do not give - a species with a fixed HP -
      // says nothing about its HP Stat Points.
      if (!readTraining && rec.stat('hp', fullEvs(pokemon.set.evs).hp) !== pokemon.baseMaxhp) {
        rec.fixedHp = pokemon.baseMaxhp;
        note(`${pokemon.species.name}'s max HP`, 'is not the one its Stat Points give, so HP lines say nothing about them');
      }
      if (!readTraining) rec.hpTable = Int32Array.from({ length: SPAN }, (_, v) => rec.fixedHp ?? rec.stat('hp', v));
      if (!readTraining && pokemon.updateMaxHp) {
        const update = pokemon.updateMaxHp;
        override(pokemon, 'updateMaxHp', function (...args) {
          const before = this.baseMaxhp;
          const result = update.apply(this, args);
          if (!state.dry && !state.ended && before !== this.baseMaxhp) {
            noTrace();
            state.coupled = Math.min(state.coupled, battle.turn);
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
  const maxHp = (rec, hp) => rec.hpTable[hp];
  const byId = new Map(recs.map(rec => [rec.id, rec]));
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
    if (stat !== 'hp') rec.natureReadMask |= NATURE_BIT[stat] || 0;
    // The forme it is now: a copy Transform kept stays what it was when
    // copied after the original Mega Evolves or changes forme.
    const forme = rec.pokemon.species;
    return { owner: rec, stat, own: rec.ownStat(stat, forme), at: v => rec.stat(stat, v, forme) };
  }
  const depVars = dep => (dep.deps || (dep.owner ? [dep] : []));
  const ownValue = dep => fullEvs(dep.owner.pokemon.set.evs)[dep.stat];
  const ownAt = dep => (dep.own !== undefined ? dep.own : dep.deps ? dep.at(ownValue(dep.deps[0]), ownValue(dep.deps[1])) : dep.at(ownValue(dep)));
  const damageStats = new Map();
  // A nature subpass names the Pokemon whose nature it fixed: it reads across
  // the others' natures only the hits that read a stat of that one, since no
  // other hit can narrow it.
  // An equipment pass asks for the stat support of its holder, or of
  // every holder when the whole team is being settled.
  const projectNature = natureHits?.project;
  const natureFocus = typeof natureHits === 'string' ? natureHits : null;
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
  const countOf = (rec, keys = null) => {
    const ks = keys || (rec.chain ? (rec.chain instanceof KeyChain || rec.chain instanceof FlatKeyMap ? rec.chain.toKeys() : [...rec.chain.keys()]) : rec.knKeys);
    const count = spreadCount(ks, rec.flat, rec.ties);
    return rec.kn.spent ? count.spent : count.total;
  };

  // What an event did to one Pokemon: the spread count before and after, each
  // stat's range after, which of those ranges it moved, and - where it read
  // HP, Defence and Special Defence together - which HP goes with which
  // Defence and which Special Defence after it.
  const flatMask33 = (arr) => {
    let lo = 0;
    for (let i = 0; i < 32; i++) if (arr[i]) lo |= (1 << i);
    return ((lo >>> 0) + (arr[32] ? WORD : 0));
  };
  const measure = (rec) => {
    const chain = rec.chain;
    const chainVer = chain ? (chain._ver !== undefined ? chain._ver : chain.size) : -1;
    const tieVer = rec.tieVer || 0;
    const aM = flatMask33(rec.flat.atk);
    const sM = flatMask33(rec.flat.spa);
    const pM = flatMask33(rec.flat.spe);
    const mc = rec._mCache;
    if (mc && mc.chain === chain && mc.chainVer === chainVer && mc.tieVer === tieVer
      && mc.aM === aM && mc.sM === sM && mc.pM === pM) {
      return mc.res;
    }
    const keys = chain ? (chain instanceof KeyChain || chain instanceof FlatKeyMap ? chain.toKeys() : [...chain.keys()]) : rec.knKeys;
    const { values, grids } = valuesOf(keys, rec.flat, rec.kn.spent, rec.ties);
    const res = { count: countOf(rec, keys), keyCount: keys.length, stats: rangesOfValues(values), grids, real: holdsReal(rec) };
    rec._mCache = { chain, chainVer, tieVer, aM, sM, pM, res };
    return res;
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
    return memo(`show|${rec.exact ? 'x' : 's'}|${M}|${token}`, () => {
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
    const undo = override(battle, 'random', (m, n) => (m === 16 && n === undefined ? roll : (n === undefined ? 0 : m)));
    const prevDry = st.dry;
    st.dry = { roll, draws: draws ? draws.map(d => ({ ...d, used: false })) : null };
    try { return fn(); } finally { st.dry = prevDry; undo(); }
  }

  function patchAll(patches) {
    const n = patches.length;
    if (n === 1) {
      const { pokemon, stats, hp, maxhp, set } = patches[0];
      const ss = pokemon.storedStats;
      const sAtk = ss.atk, sDef = ss.def, sSpa = ss.spa, sSpd = ss.spd, sSpe = ss.spe;
      const savedSet = pokemon.set;
      const savedHp = pokemon.hp, savedMax = pokemon.maxhp, savedBase = pokemon.baseMaxhp;
      const hasEvs = maxhp !== undefined && savedSet?.evs && typeof savedSet.evs.hp === 'number';
      const hpEv = hasEvs ? savedSet.evs.hp : 0;
      if (set !== undefined) pokemon.set = set;
      if (stats) {
        if (stats.atk !== undefined) ss.atk = stats.atk;
        if (stats.def !== undefined) ss.def = stats.def;
        if (stats.spa !== undefined) ss.spa = stats.spa;
        if (stats.spd !== undefined) ss.spd = stats.spd;
        if (stats.spe !== undefined) ss.spe = stats.spe;
      }
      if (maxhp !== undefined) {
        if (hasEvs) savedSet.evs.hp = hpEv + maxhp - savedBase;
        pokemon.maxhp = maxhp;
        pokemon.baseMaxhp = maxhp;
      }
      if (hp !== undefined) pokemon.hp = hp;
      return () => {
        if (set !== undefined) pokemon.set = savedSet;
        ss.atk = sAtk; ss.def = sDef; ss.spa = sSpa; ss.spd = sSpd; ss.spe = sSpe;
        pokemon.hp = savedHp;
        pokemon.maxhp = savedMax;
        pokemon.baseMaxhp = savedBase;
        if (hasEvs) savedSet.evs.hp = hpEv;
      };
    }
    const savedList = new Array(n);
    for (let i = 0; i < n; i++) {
      const { pokemon, stats, hp, maxhp, set } = patches[i];
      const ss = pokemon.storedStats;
      const savedSet = pokemon.set;
      const hasEvs = maxhp !== undefined && savedSet?.evs && typeof savedSet.evs.hp === 'number';
      const hpEv = hasEvs ? savedSet.evs.hp : 0;
      savedList[i] = {
        pokemon, ss, set, savedSet, hasEvs, hpEv,
        sAtk: ss.atk, sDef: ss.def, sSpa: ss.spa, sSpd: ss.spd, sSpe: ss.spe,
        hp: pokemon.hp, maxhp: pokemon.maxhp, baseMaxhp: pokemon.baseMaxhp,
      };
      if (set !== undefined) pokemon.set = set;
      if (stats) {
        if (stats.atk !== undefined) ss.atk = stats.atk;
        if (stats.def !== undefined) ss.def = stats.def;
        if (stats.spa !== undefined) ss.spa = stats.spa;
        if (stats.spd !== undefined) ss.spd = stats.spd;
        if (stats.spe !== undefined) ss.spe = stats.spe;
      }
      if (maxhp !== undefined) {
        if (hasEvs) savedSet.evs.hp = hpEv + maxhp - pokemon.baseMaxhp;
        pokemon.maxhp = maxhp;
        pokemon.baseMaxhp = maxhp;
      }
      if (hp !== undefined) pokemon.hp = hp;
    }
    return () => {
      for (let i = n - 1; i >= 0; i--) {
        const s = savedList[i];
        if (s.set !== undefined) s.pokemon.set = s.savedSet;
        const ss = s.ss;
        ss.atk = s.sAtk; ss.def = s.sDef; ss.spa = s.sSpa; ss.spd = s.sSpd; ss.spe = s.sSpe;
        s.pokemon.hp = s.hp;
        s.pokemon.maxhp = s.maxhp;
        s.pokemon.baseMaxhp = s.baseMaxhp;
        if (s.hasEvs) s.savedSet.evs.hp = s.hpEv;
      }
    };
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
  for (const rec of recs) {
    const h = hidden?.[rec.id];
    if (!h) continue;
    if (h.items?.length > 1) hiddenSlots.push({ rec, kind: 'item', ids: [...new Set(h.items.map(x => toID(x)))] });
    if (h.abilities?.length > 1) hiddenSlots.push({ rec, kind: 'ability', ids: [...new Set(h.abilities.map(x => toID(x)))] });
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
    const out = hiddenSlots.flatMap((slot) => {
      const p = slot.rec.pokemon;
      if (!includeInactive && (!p.isActive || p.fainted)) return [];
      if (slot.kind === 'item') return toID(p.item) === toID(p.set.item) ? [slot] : [];
      if (moved(p) || toID(p.ability) !== toID(p.set.ability)) return [];
      const now = new Set(Object.values(p.species.abilities || {}).map(a => toID(a)));
      const ids = slot.ids.filter(a => now.has(a));
      return ids.length > 1 ? [{ ...slot, ids }] : [];
    });
    for (const side of battle.sides) {
      for (const p of side.active) {
        if (!p || p.fainted || !moved(p)) continue;
        const ids = new Set();
        for (const slot of hiddenSlots) {
          if (slot.kind === 'ability' && toID(slot.rec.pokemon.set.ability) === toID(p.ability)) {
            for (const id of slot.ids) ids.add(id);
          }
        }
        if (ids.size > 1) out.push({ rec: byPokemon.get(p) || { pokemon: p, id: `${side.id}: ${p.name}` }, kind: 'ability', ids: [...ids] });
      }
    }
    return out;
  };
  // What each run looked up: per Pokemon, the handler names asked of it.
  let lookups = null;
  // The same, in the real battle, while a move is used up to its first damage
  // calculation (`useMove`): what readied the move - its type, its flags, its
  // hits - which a hit's dry rows, starting from the readied move, never ask.
  let prepLooked = null;
  // The handler a recorded name resolves to on an effect, as the simulator
  // resolves it (`onSwitchIn` is an item's or ability's `onStart`).
  let resolveCallback = (p, effect, name) => effect[name];
  const lookupsNow = () => lookups || (prepLooked && !prepLooked.frozen && !state.dry ? prepLooked.names : null);
  if (hiddenSlots.length) {
    // The simulator's own look-ups of a handler or a name, each recorded as
    // what it asked: the item or ability it read on the way is not a read of
    // its own. Any other read (Acrobatics' `pokemon.item`, Iron Ball in
    // `isGrounded`, `getItem()` in a move) could tell any two apart: `#item:*`.
    let dispatching = 0;
    let checkingIgnore = false;
    // A read made by this program's own code (a snapshot, a slot's id) is
    // bookkeeping, told by where it was made; one that cannot be placed counts.
    const readHere = (getter) => {
      if (!OWN_DIR || typeof Error.captureStackTrace !== 'function') return false;
      const limit = Error.stackTraceLimit;
      const at = {};
      Error.stackTraceLimit = 1;
      try { Error.captureStackTrace(at, getter); } finally { Error.stackTraceLimit = limit; }
      const frame = typeof at.stack === 'string' ? at.stack.split('\n')[1] || '' : '';
      return OWN_DIR.some(dir => frame.includes(dir));
    };
    const rawFindPokemonEventHandlers = battle.findPokemonEventHandlers;
    battle.findPokemonEventHandlers = function (pokemon, eventName, getKey) {
      if (!lookups && (!prepLooked || prepLooked.frozen || state.dry)) {
        return rawFindPokemonEventHandlers.call(this, pokemon, eventName, getKey);
      }
      dispatching++;
      try { return rawFindPokemonEventHandlers.call(this, pokemon, eventName, getKey); } finally { dispatching--; }
    };
    const rawGetCallback = battle.getCallback;
    resolveCallback = (p, effect, name) => rawGetCallback.call(battle, p, effect, name);
    battle.getCallback = function (target, effect, callbackName) {
      const into = lookups || (prepLooked && !prepLooked.frozen && !state.dry ? prepLooked.names : null);
      if (!into) return rawGetCallback.call(this, target, effect, callbackName);
      if (target && typeof target === 'object') {
        let names = into.get(target);
        if (!names) into.set(target, names = new Set());
        names.add(callbackName);
      }
      dispatching++;
      try { return rawGetCallback.call(this, target, effect, callbackName); } finally { dispatching--; }
    };
    const singleEvent = battle.singleEvent;
    battle.singleEvent = function (eventid, effect, effectState, target, source, sourceEffect, relayVar, customCallback) {
      const into = lookups || (prepLooked && !prepLooked.frozen && !state.dry ? prepLooked.names : null);
      if (into && target && typeof target === 'object' && (effect?.effectType === 'Item' || effect?.effectType === 'Ability')) {
        let names = into.get(target);
        if (!names) into.set(target, names = new Set());
        names.add(`on${eventid}`);
      }
      return singleEvent.call(this, eventid, effect, effectState, target, source, sourceEffect, relayVar, customCallback);
    };
    // A check of an item or ability by name (`hasItem`, `hasAbility`, Klutz
    // in `ignoringItem`) asks no handler: it is recorded as one, `#item:<id>`.
    // `ignoringAbility` asks whether any active Pokemon holds Neutralizing
    // Gas, and the asker's own ability only once something could suppress it.
    const asked = (p, name) => {
      const into = lookups || (prepLooked && !prepLooked.frozen && !state.dry ? prepLooked.names : null);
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
          Object.defineProperty(p, prop, {
            configurable: true, enumerable: desc.enumerable,
            get: function get() {
              if (!dispatching && !ownReads && (lookups || (prepLooked && !prepLooked.frozen && !state.dry)) && !readHere(get)) asked(this, `#${kind}:*`);
              return cur;
            },
            set(v) { cur = v; },
          });
        }
        const origIgnoringItem = p.ignoringItem;
        p.ignoringItem = function () {
          if (!lookups && (!prepLooked || prepLooked.frozen || state.dry)) return origIgnoringItem.call(this);
          dispatching++;
          try { return origIgnoringItem.call(this); } finally { dispatching--; }
        };
        for (const [method, kind] of [['hasItem', 'item'], ['hasAbility', 'ability']]) {
          const orig = p[method];
          p[method] = function (what) {
            if (!lookups && (!prepLooked || prepLooked.frozen || state.dry)) return orig.call(this, what);
            if (Array.isArray(what)) for (let i = 0; i < what.length; i++) asked(this, `#${kind}:${toID(what[i])}`);
            else asked(this, `#${kind}:${toID(what)}`);
            dispatching++;
            try { return orig.call(this, what); } finally { dispatching--; }
          };
        }
        const ignoringAbility = p.ignoringAbility;
        p.ignoringAbility = function () {
          if (!lookups && (!prepLooked || prepLooked.frozen || state.dry)) return ignoringAbility.call(this);
          const watching = lookupsNow() && this.isActive;
          let own = false;
          if (watching) {
            const active = battle.getAllActive();
            for (const q of active) asked(q, '#ability:neutralizinggas');
            own = !!(this.transformed || this.volatiles['gastroacid'] || active.some(q => q.ability === 'neutralizinggas'));
            if (own) asked(this, '#ability:*');
          }
          dispatching++;
          try {
            const out = ignoringAbility.call(this);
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
                for (const slot of [...active, ...liveSlots()]) {
                  if (slot.kind !== 'ability') continue;
                  for (const id of slot.ids) {
                    if (id === 'neutralizinggas' || (own && slot.rec.pokemon === this)) continue;
                    const again = withHidden([[slot, id]], () => ignoringAbility.call(this));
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
    const useMove = actions.useMove;
    actions.useMove = function (move, pokemon, options) {
      if (state.dry) return useMove.call(this, move, pokemon, options);
      const outer = prepLooked;
      const prep = { names: new Map(), frozen: false, hits: 0, spreads: 0 };
      prepLooked = prep;
      try {
        const slots = natureHits && !outer && battle.dex.moves.get(move).category !== 'Status' ? liveSlots() : [];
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
      }
    };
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
  const STATEFUL = /\b(?:effectState|abilityState|itemState)(?!\.target\b)/;
  const ADDS = /\.add(?:Volatile|SideCondition|SlotCondition|PseudoWeather)\(\s*(?:(['"])([^'"]+)\1)?/g;
  const isPureBeforeMoveVeto = (c) => {
    const fn = c?.onBeforeMove;
    if (typeof fn !== 'function') return false;
    return !/\b(?:chainModify|modify|damage|heal|boost|sethp|setStatus|addVolatile|random|randomChance)\b|\bmove\.\w+\s*=/.test(String(fn));
  };
  const isPublicStart = (c) => {
    const fn = c?.onStart;
    if (typeof fn !== 'function') return false;
    const s = String(fn);
    return /this\.add\(\s*['"]-start['"]/.test(s) && !/\[silent\]/.test(s) && !/\bif\s*\([^)]*\)\s*(?:return\b|\{[^}]*return\b)/.test(s);
  };
  const isPureLockModifyMove = (fn) => {
    if (typeof fn !== 'function') return false;
    const m = /^\s*onModifyMove\s*\([^)]*\)\s*\{\s*\w+\.addVolatile\(\s*['"]([^'"]+)['"]\s*\)\s*;?\s*\}$/.exec(String(fn));
    return !!(m && isPureBeforeMoveVeto(battle.dex.conditions.get(m[1])));
  };
  const effectInfo = new Map();
  const infoOf = (kind, id) => {
    const key = `${kind}:${id}`;
    let info = effectInfo.get(key);
    if (info) return info;
    const effect = kind === 'item' ? battle.dex.items.get(id) : battle.dex.abilities.get(id);
    const conds = new Set();
    let unknownCond = false;
    for (const v of Object.values(effect)) {
      if (typeof v !== 'function') continue;
      for (const m of String(v).matchAll(ADDS)) {
        if (m[2]) conds.add(battle.dex.conditions.get(m[2])); else unknownCond = true;
      }
    }
    info = { effect, conds: [...conds], unknownCond };
    effectInfo.set(key, info);
    return info;
  };
  // 0: never asked in the run; 1: asked, and asked again dry it answers as it
  // would have; 2: asked, and it would have answered from a state it builds up.
  const bearing = (slot, id, looked, forPrepared = false) => {
    const names = looked.get(slot.rec.pokemon);
    if (!names || !id) return 0;
    const info = infoOf(slot.kind, id);
    let b = 0;
    if (names.has(`#${slot.kind}:${id}`) || names.has(`#${slot.kind}:*`)) b = 1;
    for (const name of names) {
      // A handler is any value the simulator would take for one: a function,
      // or a constant it uses as the answer (Stall's fractional priority).
      const fn = resolveCallback(slot.rec.pokemon, info.effect, name);
      if (fn !== undefined && fn !== null) {
        if (forPrepared && name === 'onModifyMove' && isPureLockModifyMove(fn)) {
          // Only locks a choice volatile without touching `move`; its stat
          // modifiers are read directly during `getDamage`.
        } else {
          if (typeof fn === 'function' && STATEFUL.test(String(fn))) return 2;
          b = 1;
        }
      }
      if (info.conds.some(c => c?.[name] != null
        && !(forPrepared && name === 'onBeforeMove' && isPureBeforeMoveVeto(c))
        && !(isPublicStart(c) && !slot.rec.pokemon.volatiles?.[c.id]))) return 2;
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
  const readsMore = (hit, alts, goingIn, getAltSigId = null, goingInSig = '') => {
    const { source, target } = hit;
    const held = [[target, hit.targetHp], [source, hit.sourceHp]].filter(([, h]) => !h).map(([p]) => p);
    const heldMask = (hit.targetHp ? 0 : 1) | (hit.sourceHp ? 0 : 2);
    const reading = () => {
      const stats = [];
      let hpAny = false;
      const undo = [];
      for (const p of new Set([source, target])) {
        for (const m of ['calculateStat', 'getStat']) {
          const orig = p[m];
          undo.push(override(p, m, function (stat, ...rest) { stats.push([p === source ? 'source' : 'target', toID(stat)]); return orig.call(this, stat, ...rest); }));
        }
      }
      for (const p of held) {
        for (const prop of ['hp', 'maxhp', 'baseMaxhp']) {
          const u = watchProp(p, prop, () => { if (calculating && !livenessDepth) hpAny = true; });
          if (u) undo.push(u);
        }
      }
      try { dryRow(hit, goingIn, new Map()); } finally { for (const u of undo.reverse()) u(); }
      return { stats, hpAny };
    };
    hiddenSafe++;
    try {
      return alts.some(alt => {
        const altKey = alt.map(([sl, id]) => `${sl.rec.id}:${sl.kind}:${id}`).join(';');
        const cKey = `rm|${hit.ord}|${heldMask}|${altKey}`;
        let res = checkingHidden ? undefined : cache.get(cKey);
        if (res === undefined) {
          const runOne = () => withHidden(alt, reading);
          const altSigId = !checkingHidden && getAltSigId ? getAltSigId(alt, altKey) : null;
          if (altSigId !== null) {
            res = rawSimMemo(`rm|${altSigId}|${goingInSig}|${heldMask}`, runOne);
          } else {
            res = runOne();
          }
          if (!checkingHidden && !hiddenTaint) cache.set(cKey, res);
        }
        if (res.hpAny) return true;
        for (const [who, id] of res.stats) {
          const key = roomStat(id);
          if (hit.readers.some(r => r.who === who && r.key === key)) continue;
          const p = who === 'source' ? source : target;
          const dep = depOf(byPokemon.get(p), key);
          if (!dep || depVars(dep).length) return true;
        }
        return false;
      });
    } finally {
      hiddenSafe--;
    }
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
  function hiddenAlternatives(run, slots = liveSlots(), ask = (assign, run) => withHidden(assign, run), forPrepared = false) {
    if (!slots.length) return null;
    const rel = slots.map(() => new Set());
    const seen = new Set();
    hiddenSafe++;
    try {
      for (;;) {
        const combos = product(slots.map((_, k) => ['', ...rel[k]]));
        if (!combos) return false;
        let grew = false;
        for (const combo of combos) {
          if (!itemClauseOk(slots, combo)) continue;
          const sig = combo.join('|');
          if (seen.has(sig)) continue;
          seen.add(sig);
          const { looked } = recording(() => ask(slots.map((sl, k) => [sl, combo[k]]), run));
          for (let k = 0; k < slots.length; k++) {
            if (combo[k] !== '') continue;
            for (const id of slots[k].ids) {
              if (!id || rel[k].has(id)) continue;
              const b = bearing(slots[k], id, looked, forPrepared);
              if (b === 2) return false;
              if (b === 1) { rel[k].add(id); grew = true; }
            }
          }
        }
        if (!grew) break;
      }
    } finally {
      hiddenSafe--;
    }
    if (rel.every(r => !r.size)) return null;
    const choices = slots.map((sl, k) => [...(sl.ids.some(id => !rel[k].has(id)) ? [''] : []), ...rel[k]]);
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
        for (const id of slot.ids) {
          const b = id ? bearing(slot, id, seen) : 0;
          if (b === 2) blocked = true;
          if (b) ids.push(id);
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
      for (const c of fresh) {
        tried.add(bear.map((b, k) => `${b.slot.rec.id}|${b.slot.kind}|${c[k]}`).join('/'));
        const res = again(bear.map((b, k) => [b.slot, c[k]]));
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
  function guarded(fn, extra = []) {
    state.dry++;
    const dry = st.dry;
    st.dry ||= { roll: 0, draws: null };
    // Inside a run of class rows (`rowRun`), each row starts from the state
    // the one before handed back, which is the run's first snapshot: it is
    // taken once and handed back after each.
    const outer = state.dry === 1 && !extra.length && rowRun;
    let restore;
    if (outer && rowRun.restore) {
      restore = rowRun.restore;
      const moved = VERIFY_ROWS && snapshotDiff(restore.taken, snapshot(battle).taken);
      if (moved) throw new Error(`a dry run's snapshot was used again on a state that had moved (${moved}), at raw line ${battle.log.length}`);
    } else {
      restore = snapshot(battle, extra);
      if (outer) rowRun.restore = restore;
    }
    if (outer) rowRun.clean = false;
    const watch = state.dry === 1 && hiddenSlots.length && !hiddenSafe;
    try {
      if (!watch) return fn();
      const roll = st.dry.roll;
      const from = battle.log.length;
      const slotsAtStart = liveSlots(true);
      const { out, looked } = recording(fn);
      const printed = battle.log.slice(from);
      // The same question from the same start under an assignment: the same
      // answer and the same lines. Its own dry state is handed back after.
      const again = (assign) => {
        restore();
        st.dry.roll = roll;
        hiddenSafe++;
        checkingHidden++;
        try {
          const before = battle.log.length;
          const { out: alt, looked: more } = recording(() => withHidden(assign, fn));
          const lines = battle.log.slice(before);
          return { same: sameAnswer(alt, out) && lines.length === printed.length && lines.every((l, k) => l === printed[k]), looked: more };
        } catch {
          return { same: false, looked: new Map() };
        } finally {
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
      if (!(outer && rowRun.clean)) {
        restore();
      } else if (VERIFY_ROWS) {
        const moved = snapshotDiff(restore.taken, snapshot(battle).taken);
        if (moved) throw new Error(`a clean dry run moved state (${moved}), at raw line ${battle.log.length}`);
      }
      st.dry = dry;
      state.dry--;
      if (!state.dry) state.watchReal('a dry run');
    }
  }

  const hiddenForSpeed = !hiddenSlots.length ? null : {
    // Whether an item or ability the log never showed is on `p` right now.
    live: p => liveSlots().some(slot => slot.rec.pokemon === p),
    // The speeds `compute` gives under each, as the highest and the lowest at
    // each Stat Point (`hi`, `lo`), beside the rebuild's own: null where one
    // gives none, or bears on it in a way a dry run cannot ask.
    speeds(read, compute) {
      const alts = hiddenAlternatives(() => guarded(read));
      hiddenSafe++;
      try {
        const base = compute(read);
        if (alts === null || !base) return base;
        if (alts === false) return null;
        const each = alts.map(alt => withHidden(alt, () => compute(read)));
        if (each.some(r => !r || r.owner !== base.owner || !!r.tables !== !!base.tables)) return null;
        const fold = (pick) => {
          const table = Float64Array.from(base.table, (_, v) => pick(each.map(r => r.table[v])));
          if (!base.tables) return { owner: base.owner, table };
          const tables = {};
          for (const n of Object.keys(base.tables)) {
            if (each.some(r => !r.tables[n])) return null;
            tables[n] = Float64Array.from(base.tables[n], (_, v) => pick(each.map(r => r.tables[n][v])));
          }
          return { owner: base.owner, table, tables };
        };
        const hi = fold(v => Math.max(...v));
        const lo = fold(v => Math.min(...v));
        return hi && lo ? { ...base, hi, lo } : null;
      } finally {
        hiddenSafe--;
      }
    },
    // What `fn` gives under each that bears on it, as a list: null where one
    // bears on it in a way a dry run cannot ask.
    each(fn) {
      const alts = hiddenAlternatives(() => guarded(fn));
      hiddenSafe++;
      try {
        if (alts === false) return null;
        if (alts === null) return [fn()];
        return alts.map(alt => withHidden(alt, fn));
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

  const training = readTraining?.({
    battle, state, memo, guarded, recs, byPokemon, byIdent, view, prefix, record, events, label, note, checks, hpLine,
    hidden: hiddenForSpeed, couldBeDisguised, tainted: () => hiddenTaint,
  });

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
      // An alternative must ask all stages under its own equipment. In
      // particular, it cannot reuse a ModifyDamage answer from the first run.
      const post = checkingHidden ? new Map() : cachedPost;
      const stageMemo = checkingHidden ? null : cachedStages;
      const logBefore = battle.log.length;
      const undoPatch = patchAll(patches);
      let row = null;
      if (stageMemo) { stageMemo.uncached = 0; stageMemo.inModify = false; }
      const runModify = function (base, pokemon, target, move, suppress) {
        let cached = post.get(base);
        if (!cached) {
          if (stageMemo) stageMemo.uncached++;
          const runRolls = () => {
            const res = [];
            for (let r = 0; r < ROLLS; r++) {
              restoreItems(hit.items);
              if (stageMemo) stageMemo.inModify = true;
              try {
                res.push(withRoll(r, () => origModify.call(this, base, pokemon, target, move, suppress), hit.draws));
              } finally {
                if (stageMemo) stageMemo.inModify = false;
              }
            }
            return res;
          };
          if (stageMemo?.altWatch) {
            const { out: res, rA, rD } = stageMemo.altWatch(runRolls);
            cached = res;
            if (rA || rD) stageMemo.onModifyStatRead?.();
            else post.set(base, cached);
          } else {
            cached = runRolls();
            post.set(base, cached);
          }
        }
        row = cached;
        return cached[0];
      };
      const hoistedMod = rowRun && rowRun.origModify && !rowRun.onModify;
      const origModify = hoistedMod ? rowRun.origModify : actions.modifyDamage;
      let undoModify = null;
      if (hoistedMod) {
        rowRun.onModify = runModify;
      } else {
        undoModify = override(actions, 'modifyDamage', runModify);
      }
      const canClean = !!(stageMemo && !stageMemo.itemsDiffer && !hit.onReal && !hit.clone.basePowerCallback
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
            const entries = hit.hitDataEntries;
            if (entries) {
              const hd = {};
              for (let i = 0; i < entries.length; i++) hd[entries[i][0]] = { ...entries[i][1] };
              copy.moveHitData = hd;
            } else {
              copy.moveHitData = undefined;
            }
            return runWithMove(copy);
          }
          return onMove(hit, runWithMove);
        }, hit.draws);
        return row || new Array(ROLLS).fill(typeof out === 'number' ? out : null);
      } finally {
        if (hoistedMod) rowRun.onModify = null;
        else undoModify();
        undoPatch();
        const isClean = canClean && stageMemo.uncached === 0 && battle.log.length === logBefore;
        if (stageMemo) stageMemo.lastClean = isClean;
        if (isClean && rowRun && state.dry === 1) {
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
    return independent(() => selfHit(pokemon, ...args), { supported: false, what });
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

  function serState(val, seen = new Set()) {
    if (val === null) return 'n';
    if (val === undefined) return 'u';
    const t = typeof val;
    if (t === 'number') return `N${val}`;
    if (t === 'boolean') return val ? 'T' : 'F';
    if (t === 'string') return `S${val.length}:${val}`;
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
      if (val.length === 0) out = '[]';
      else {
        out = '[' + serState(val[0], seen);
        for (let i = 1; i < val.length; i++) out += ',' + serState(val[i], seen);
        out += ']';
      }
    } else if (ArrayBuffer.isView(val)) {
      out = `T[${Array.from(val).join(',')}]`;
    } else if (val instanceof Set) {
      out = `S[${[...val].map(x => serState(x, seen)).join(',')}]`;
    } else if (val instanceof Map) {
      out = `M[${[...val].map(([k, v]) => `${serState(k, seen)}:${serState(v, seen)}`).join(',')}]`;
    } else {
      const rawKeys = Object.keys(val);
      const n = rawKeys.length;
      if (n === 0) {
        out = '{}';
      } else {
        const keys = [];
        for (let i = 0; i < n; i++) {
          const k = rawKeys[i];
          if (k !== 'battle' && (!moveLike || k !== 'moveHitData')) keys.push(k);
        }
        if (keys.length > 1) keys.sort();
        if (keys.length === 0) out = '{}';
        else {
          out = '{' + keys[0] + ':' + serState(val[keys[0]], seen);
          for (let i = 1; i < keys.length; i++) {
            const k = keys[i];
            out += ',' + k + ':' + serState(val[k], seen);
          }
          out += '}';
        }
      }
    }
    seen.delete(val);
    return out;
  }

  const sameSnap = items => items.every(([p, s]) => p.item === s.item
    && p.lastItem === s.lastItem
    && p.usedItemThisTurn === s.usedItemThisTurn
    && p.ateBerry === s.ateBerry
    && serState(p.itemState) === serState(s.itemState)
    && serState(p.volatiles) === serState(s.volatiles)
    && serState(p.abilityState) === serState(s.abilityState));

  function serializeHitPokemon(p, source, target, hit, patchedStats) {
    const who = p === source ? 'source' : p === target ? 'target' : '';
    const patchHp = (p === target && hit.targetHp) || (p === source && hit.sourceHp);
    const st = ['atk', 'def', 'spa', 'spd', 'spe']
      .map(s => (who && patchedStats.has(`${who}|${s}`) ? '?' : p.storedStats[s]))
      .join(',');
    const pKeys = Object.keys(p).filter(k => !HIT_SIG_SKIP_POKEMON.has(k) && typeof p[k] !== 'function').sort();
    return [
      pKeys.map(k => `${k}:${serState(p[k])}`).join(','),
      serState({ nature: p.set?.nature, teraType: p.set?.teraType, ivs: p.set?.ivs }),
      patchHp ? `?/${p.set?.evs ? p.set.evs.hp - p.baseMaxhp : 0}` : `${p.hp}/${p.maxhp}/${p.baseMaxhp}`,
      st,
    ];
  }

  function buildSplitHitSig(source, target, hit) {
    ownReads++;
    const post = snapItems([source, target]);
    restoreItems(hit.items);
    try {
      const readers = hit.readers || [];
      const patchedStats = new Set(readers.map(r => `${r.who}|${r.key}`));
      const bKeys = Object.keys(battle).filter(k => !HIT_SIG_SKIP_BATTLE.has(k)).sort();
      const qActions = battle.queue.list.map(a => (a && typeof a === 'object' && 'speed' in a ? { ...a, speed: 0 } : a));
      const parts = [
        battle.format?.id || String(battle.format), battle.gen,
        source.fullname, target.fullname, hit.crit ? 1 : 0,
        readers.map(r => `${r.who}:${r.key}:${r.bys.join('/')}`).join(','),
        bKeys.map(k => `${k}:${serState(battle[k])}`).join(','),
        serState(battle.field), serState(qActions),
        serState(hit.clone), serState(hit.hitData), serState(hit.draws),
      ];
      const posOf = new Map();
      for (const side of battle.sides) {
        const sKeys = Object.keys(side).filter(k => !HIT_SIG_SKIP_SIDE.has(k)).sort();
        parts.push(sKeys.map(k => `${k}:${serState(side[k])}`).join(','));
        for (const p of side.pokemon) {
          posOf.set(p, parts.length);
          const pParts = serializeHitPokemon(p, source, target, hit, patchedStats);
          parts.push(pParts[0], pParts[1], pParts[2], pParts[3]);
        }
      }
      const base = parts.join('|');
      const sigForAlt = (alt) => {
        ownReads++;
        const postAlt = snapItems([source, target]);
        restoreItems(hit.items);
        try {
          const out = parts.slice();
          const touched = new Set();
          for (let i = 0; i < alt.length; i++) touched.add(alt[i][0].rec.pokemon);
          for (const p of touched) {
            const idx = posOf.get(p);
            if (idx === undefined) continue;
            const pParts = serializeHitPokemon(p, source, target, hit, patchedStats);
            out[idx] = pParts[0];
            out[idx + 1] = pParts[1];
            out[idx + 2] = pParts[2];
            out[idx + 3] = pParts[3];
          }
          return out.join('|');
        } finally {
          restoreItems(postAlt);
          ownReads--;
        }
      };
      return { base, sigForAlt };
    } finally {
      restoreItems(post);
      ownReads--;
    }
  }

  function buildHitSig(source, target, hit) {
    return buildSplitHitSig(source, target, hit).base;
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
    const hitData = carriedHitData(move, target);
    const hit = { S, T, source, target, move, clone, crit, real, items, getDamage, draws, ord, supported: false, hitData, hitDataEntries: hitData ? Object.entries(hitData) : null };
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
    const hprobeLocalKey = `hprobe|${ord}|${hit.onReal ? 1 : 0}`;
    const probeMem = (fn) => memo(hprobeLocalKey, () => {
      const probeHitSig = buildHitSig(source, target, hit);
      if (probeHitSig) return rawSimMemo(`hprobe|${internHitSig(probeHitSig, rawSimCache)}|${hit.onReal ? 1 : 0}`, fn);
      return fn();
    });
    const probedShape = probeMem(() => {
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
        const who = p === source ? 'source' : 'target';
        undo.push(override(p, 'calculateStat', function (stat, ...rest) {
          const id = toID(stat);
          if (trackingReads) reads.push([who, id, pastBp]);
          if (calculating) readStages.push([who, id, stage]);
          return calc.call(this, stat, ...rest);
        }));
        undo.push(override(p, 'getStat', function (stat, ...rest) {
          const id = toID(stat);
          if (trackingReads) reads.push([who, id, pastBp]);
          if (calculating) readStages.push([who, id, stage]);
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
      try {
        base = runShape([]);
        trackingReads = false;
        // HP matters to Water Spout, Multiscale, Brine, pinch abilities, and max
        // HP to a one-hit knockout. Ask rather than list: the row either moves
        // with them or it does not.
        const probe = (p) => [...new Set([p.maxhp, p.maxhp - 1, Math.ceil(p.maxhp / 2),
          Math.floor(p.maxhp / 2), Math.floor(p.maxhp / 3), Math.floor(p.maxhp / 4), 1])].filter(h => h >= 1);
        const moves = (p, stages) => {
          if (!stages.size && p.hp > 0 && !VERIFY_ROWS) return false;
          const hadRead = stages.size > 0 || p.hp <= 0;
          let movedHp = false;
          for (const h of probe(p)) if (!sameRow(runShape([{ pokemon: p, hp: h }]), base)) movedHp = true;
          if (!sameRow(runShape([{ pokemon: p, maxhp: p.maxhp + 1 }]), base)) movedHp = true;
          if (VERIFY_ROWS && !hadRead && movedHp) {
            throw new Error(`HP probe moved ${what} without reading ${p.name}'s HP`);
          }
          return movedHp;
        };
        targetHp = moves(target, tStages);
        sourceHp = moves(source, sStages);
      } finally {
        for (const u of undo.reverse()) u();
      }
      const backSlots = [...back].map(p => [battle.sides.indexOf(p.side), p.side.pokemon.indexOf(p)]);
      return { reads, readStages, sStages, tStages, allEnteredMod, sawBp, dryExtraDraw, backSlots, targetHp, sourceHp };
    });
    shape = memo(`hit|${ord}${passKey}${natureHits ? `|nature${natureFocus ? `:${natureFocus}` : ''}` : ''}`, () => {
      const { reads, readStages, sStages, tStages, allEnteredMod, sawBp, dryExtraDraw, backSlots, targetHp, sourceHp } = probedShape;
      const back = new Set(backSlots.map(([si, pi]) => battle.sides[si]?.pokemon[pi]).filter(Boolean));

      const physical = clone.category === 'Physical';
      const wantDef = clone.overrideDefensiveStat || (physical ? 'def' : 'spd');
      const shaped = source !== target && clone.overrideDefensivePokemon !== 'source';
      const vars = new Map();
      const readList = [];
      const moved = new Set();
      const unresolvedNature = new Set();
      let missingDep = false;
      for (const [who, s, afterBp] of reads) {
        const p = who === 'source' ? source : target;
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
      const supportedShape = shaped && !moved.size && dims.length <= 1 && others.length <= 3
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
      for (const [who, s, st] of readStages) {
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
        def, readers, supported: supported && !carried && !backBlocked, carried, natureUnion,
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
      // Any Pokemon's, not only the user's or the target's: a third one's
      // ability can decide the weather Weather Ball is readied in.
      const preparedBy = liveSlots().find(slot => [...slot.ids, toID(slot.kind === 'item' ? slot.rec.pokemon.item : slot.rec.pokemon.ability)]
        .some(id => bearing(slot, id, readied, true)));
      if (preparedBy) {
        hit.supported = false;
        if (natureHits && (!natureFocus || S.id === natureFocus || T.id === natureFocus) && !blockedBySub && prepLooked?.start && prepLooked.hits === 1) {
          hit.preparation = prepLooked;
          return hit;
        }
        count(`hits an unshown ${preparedBy.kind} could have readied otherwise`);
        if (HIDDEN_DEBUG) {
          const names = [...(readied.get(preparedBy.rec.pokemon) || [])];
          const by = [...preparedBy.ids, toID(preparedBy.kind === 'item' ? preparedBy.rec.pokemon.item : preparedBy.rec.pokemon.ability)]
            .filter(id => id && bearing(preparedBy, id, readied, true))
            .map(id => `${id}(${names.filter(n => infoOf(preparedBy.kind, id).effect[n] != null).join(',')})`);
          process.stderr.write(`[readied] ${hit.clone?.name} ${preparedBy.rec.id} ${preparedBy.kind}: ${by.join(' ')}\n`);
        }
        note(what, 'an item or ability the log never showed could have readied the move otherwise, so it was not used');
        return hit;
      }
      let splitHitSig = null;
      const getSplitHitSig = () => (splitHitSig ||= buildSplitHitSig(source, target, hit));
      const goingInSig = `${source.storedStats.atk},${source.storedStats.def},${source.storedStats.spa},${source.storedStats.spd},${source.storedStats.spe},${source.hp}/${source.maxhp}|${target.storedStats.atk},${target.storedStats.def},${target.storedStats.spa},${target.storedStats.spd},${target.storedStats.spe},${target.hp}/${target.maxhp}|${goingIn.map(g => `${g.pokemon.fullname}:${g.hp}`).join(',')}`;
      const getAltSigId = !prepared && !hit.onReal ? (alt, altKey) => {
        const ck = `ahsig|${ord}|${altKey}`;
        let id = cache.get(ck);
        if (id === undefined) {
          const split = getSplitHitSig();
          const sig = withHidden(alt, () => {
            const s = split.sigForAlt(alt);
            if (VERIFY_ROWS) {
              const full = buildHitSig(source, target, hit);
              if (s !== full) throw new Error(`split hit sig mismatch on ${what}`);
            }
            return s;
          });
          id = internHitSig(sig, rawSimCache);
          if (!hiddenTaint) cache.set(ck, id);
        }
        return id;
      } : null;
      hit._getAltSigId = getAltSigId;
      const slots = hit.liveAt;
      let alts;
      if (!slots.length) {
        alts = null;
      } else {
        const slotsSig = slots.map(sl => `${sl.rec.pokemon.fullname}:${sl.kind}:${sl.rec.pokemon[sl.kind === 'item' ? 'itemState' : 'abilityState']?.[MOVED] ? 1 : 0}:${sl.ids.join(',')}`).join(';');
        const cKey = `hal|${ord}|${slotsSig}`;
        let cachedHal = checkingHidden ? undefined : cache.get(cKey);
        if (cachedHal === undefined) {
          const computeHal = () => {
            const res = hiddenAlternatives(() => dryRow(hit, goingIn, new Map()), slots);
            if (res === null || res === false) return res;
            return res.map(a => a.map(([, id]) => id));
          };
          if (!prepared && !hit.onReal && !checkingHidden) {
            const baseSigId = internHitSig(getSplitHitSig().base, rawSimCache);
            cachedHal = rawSimMemo(`hal|${baseSigId}|${goingInSig}|${slotsSig}`, computeHal);
          } else {
            cachedHal = computeHal();
          }
          if (!checkingHidden && !hiddenTaint) cache.set(cKey, cachedHal);
        }
        alts = cachedHal === null || cachedHal === false ? cachedHal
          : cachedHal.map(combo => slots.map((sl, k) => [sl, combo[k]]));
      }
      if (alts === false || (alts && hit.backSets)) {
        hit.supported = false;
        note(what, 'an item or ability the log never showed could have changed it in a way a dry run cannot ask, so it was not used');
        return hit;
      }
      // The rows move only what the rebuild's own calculation read (`shape`):
      // HP or a stat only another reads (Swarm, a pinch Berry) would be read
      // at the rebuild's, so a hit where one does is set aside.
      if (alts && readsMore(hit, alts, goingIn, getAltSigId, goingInSig)) {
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
          : memo(`bp|${ord}|${tup[2]}|${tup[3]}${passKey}`, () => bpSignature(hit, tup));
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
    const referenceRows = hit.alts || checkHiddenRows;
    // Check an actual stat row against every single hidden item and ability,
    // including the ones the lookup probe found irrelevant.
    const verifyAlts = (out, patches) => {
      if (!checkHiddenRows) return out;
      const have = new Set(out);
      hiddenSafe++;
      try {
        for (const slot of hit.liveAt) {
          for (const id of slot.ids) {
            if (hasItemClause && slot.kind === 'item' && id
              && hit.liveAt.some(s2 => s2 !== slot && s2.kind === 'item' && s2.rec.side === slot.rec.side && s2.rec.pokemon.item === id)) continue;
            const got = withHidden([[slot, id]], () => dryRow(hit, patches, new Map()));
            const miss = got.find(x => !have.has(x));
            if (miss !== undefined) throw new Error(`${what}: ${slot.rec.id}'s ${slot.kind} ${id || 'none'} deals ${miss}, outside the rows read under the hidden alternatives`);
          }
        }
      } finally {
        hiddenSafe--;
      }
      return out;
    };
    const readAltRow = (patches, posts) => {
      const out = [];
      hiddenSafe++;
      try {
        for (const [i, alt] of hit.alts.entries()) out.push(...withHidden(alt, () => dryRow(hit, patches, posts[i])));
      } finally {
        hiddenSafe--;
      }
      return verifyAlts(out, patches);
    };

    // An open nature needs the stat axes even when each actual stat row must
    // run under hidden alternatives or be checked against them.
    if (!hit.backSets && hit.readers.every(r => r.bys.length === 1)) {
      const hitSig = !referenceRows && !prepared && !hit.onReal ? memo(`hsig|${ord}`, () => internHitSig(buildHitSig(source, target, hit))) : null;
      const refCache = referenceRows || prepared ? new Map() : null;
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

      const pureEventModifier = (origRun, eventid, tArg, sArg, eff, rest, snap = hit.items, watchStats = null) => {
        let relayRead = false;
        const spy = {
          [Symbol.toPrimitive]() { relayRead = true; return 100; },
          valueOf() { relayRead = true; return 100; },
          toString() { relayRead = true; return '100'; },
        };
        let capturedMod = 1;
        let statRead = false;
        const depth = battle.eventDepth + 1;
        const origChain = battle.chainModify;
        const undoChain = override(battle, 'chainModify', function (...cArgs) {
          const res = origChain.apply(this, cArgs);
          if (this.eventDepth === depth && this.event?.id === eventid) capturedMod = this.event.modifier;
          return res;
        });
        const callOrig = (rv) => {
          if (!watchStats) return origRun.call(battle, eventid, tArg, sArg, eff, rv, ...rest);
          const u = watchStats(() => { statRead = true; });
          try { return origRun.call(battle, eventid, tArg, sArg, eff, rv, ...rest); } finally { u(); }
        };
        try {
          restoreItems(snap);
          const out = callOrig(spy);
          if (statRead || relayRead || out !== spy || !sameSnap(snap)) return null;
          let mod0 = 1;
          const undoChain0 = override(battle, 'chainModify', function (...cArgs) {
            const res = origChain.apply(this, cArgs);
            if (this.eventDepth === depth && this.event?.id === eventid) mod0 = this.event.modifier;
            return res;
          });
          let out0;
          try {
            restoreItems(snap);
            out0 = callOrig(0);
          } finally {
            undoChain0();
          }
          restoreItems(snap);
          if (statRead || out0 !== 0 || mod0 !== capturedMod) return null;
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
            : !referenceRows && hit.sPurePre && s[1] >= 1 ? cacheSim(`ssig|${s[0]}:${s[1]}|${xSig}`, () => probeSourceSig(s[0], s[1], xVec, xSig))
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
          const sig = !referenceRows && hit.tOnlyMod && h >= 1 ? cacheSim(`tmod|${M}:${h}`, () => probeTargetModSig(M, h))
            : !referenceRows && hit.tPureBp && h >= 1 ? cacheSim(`tbp|${M}:${h}`, () => probeTargetBpSig(M, h))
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
      const aWatch = aReaders.map(r => [r.who === 'source' ? source : target, r.key]);
      const dWatch = dReaders.map(r => [r.who === 'source' ? source : target, r.key]);
      const watchAD = (onA, onD) => {
        const undo = [];
        for (let i = 0; i < aWatch.length; i++) { const u = watchProp(aWatch[i][0].storedStats, aWatch[i][1], onA); if (u) undo.push(u); }
        for (let i = 0; i < dWatch.length; i++) { const u = watchProp(dWatch[i][0].storedStats, dWatch[i][1], onD); if (u) undo.push(u); }
        return () => { for (let i = undo.length - 1; i >= 0; i--) undo[i](); };
      };
      const probePureStageMod = (origRun, eventid, tArg, sArg, eff, rest, snapFn = getActiveSnap, selfProve = false) => guarded(() => {
        const snap = snapFn();
        const effCopy = eff && isMoveObj(eff) ? cloneMove(eff) : eff;
        if (effCopy && eff?.moveHitData) {
          effCopy.moveHitData = Object.fromEntries(Object.entries(eff.moveHitData).map(([k, v]) => [k, { ...v }]));
        }
        const moveBefore = effCopy && isMoveObj(effCopy) ? moveMutSig(effCopy) : null;
        const logBefore = battle.log.length;
        const hintsBefore = battle.hints.size;
        let drew = false;
        let readStat = false;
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
        const callOrig = (rv) => {
          if (!selfProve) return origRun.call(battle, eventid, tArg, sArg, effCopy, rv, ...rest);
          const undoSt = watchAD(() => { readStat = true; }, () => { readStat = true; });
          try { return origRun.call(battle, eventid, tArg, sArg, effCopy, rv, ...rest); } finally { undoSt(); }
        };
        try {
          restoreItems(snap);
          const out = callOrig(spy);
          if (drew || readStat || relayRead || out !== spy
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
            out0 = callOrig(0);
          } finally {
            undoChain0();
          }
          if (drew || readStat || out0 !== 0 || mod0 !== capturedMod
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
      const makeStageMemo = (snapFn, itemsDiffer, selfProve, onModifyStatRead = null) => {
        const snap = snapFn();
        const stageMemo = {
          active: true,
          inModify: false,
          inProbe: false,
          curMove: null,
          uA: null,
          uD: null,
          uncached: 0,
          lastClean: false,
          itemsDiffer,
          moveMutated: false,
          scratchMove: cloneMove(hit.clone),
          constVals: new Map(),
          impure: new Set(),
          pureMods: new Map(),
          altWatch: selfProve ? (fn) => {
            let rA = false;
            let rD = false;
            const u = watchAD(() => { rA = true; }, () => { rD = true; });
            try { return { out: fn(), rA, rD }; } finally { u(); }
          } : null,
          onModifyStatRead,
        };
        const origRun = battle.runEvent;
        const runCheckedConst = (ck, evKey, tArg, sArg, eff, relayVar, rest, allowA = false, allowD = false) => {
          const logBefore = battle.log.length;
          const hintsBefore = battle.hints.size;
          const moveBefore = stageMemo.curMove ? moveMutSig(stageMemo.curMove) : null;
          let drew = false;
          let readA = false;
          let readD = false;
          const origRand = battle.random;
          const origChance = battle.randomChance;
          const undoRand = override(battle, 'random', function (...a) { drew = true; return origRand.apply(this, a); });
          const undoChance = override(battle, 'randomChance', function (...a) { drew = true; return origChance.apply(this, a); });
          const undoSt = selfProve ? watchAD(() => { readA = true; }, () => { readD = true; }) : null;
          stageMemo.inProbe = true;
          let out;
          try {
            out = origRun.call(battle, evKey, tArg, sArg, eff, relayVar, ...rest);
          } finally {
            stageMemo.inProbe = false;
            undoSt?.();
            undoChance();
            undoRand();
          }
          const moved = moveBefore !== null && moveMutSig(stageMemo.curMove) !== moveBefore;
          if (moved) { stageMemo.moveMutated = true; stageMemo.scratchMove = null; }
          const statBad = selfProve && ((readA && !allowA) || (readD && !allowD));
          if (!drew && !moved && !statBad
            && battle.log.length === logBefore && battle.hints.size === hintsBefore
            && sameSnap(snap)) {
            stageMemo.constVals.set(ck, out);
          } else {
            stageMemo.impure.add(evKey);
          }
          return out;
        };
        const undoStageRun = override(battle, 'runEvent', function (eventid, tArg, sArg, eff, relayVar, ...rest) {
          if (!calculating || checkingHidden || !stageMemo.active || stageMemo.inProbe || battle.eventDepth !== baseEventDepth) {
            return origRun.call(this, eventid, tArg, sArg, eff, relayVar, ...rest);
          }
          const m = stageMemo.curMove;
          if (eventid === 'Type' && (selfProve || (hit.preNoAD && hit.modNoAD)) && !stageMemo.moveMutated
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
            if (eventid === 'ModifyBoost' && (selfProve || hit.preNoAD) && (tArg === source || tArg === target)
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
            if (eventid === 'NegateImmunity' && (selfProve || hit.preNoAD) && tArg === target && typeof sArg === 'string' && !stageMemo.impure.has(eventid)) {
              const ck = `ni|${sArg}`;
              if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
              stageMemo.uncached++;
              return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
            }
            if (eventid === 'ModifyCritRatio' && (selfProve || hit.preNoAD) && tArg === source && sArg === target && eff === m && !stageMemo.impure.has(eventid)) {
              const ck = `cr|${relayVar}`;
              if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
              stageMemo.uncached++;
              return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
            }
            if (eventid === 'CriticalHit' && (selfProve || hit.preNoAD) && tArg === target && sArg === null && eff === m && !stageMemo.impure.has(eventid)) {
              const ck = `ch|${relayVar}`;
              if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
              stageMemo.uncached++;
              return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
            }
            if (eventid === 'BasePower' && (selfProve || hit.bpNoAD) && tArg === source && sArg === target && eff === m && !stageMemo.impure.has(eventid)) {
              const ck = `bp|${relayVar}`;
              if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
              stageMemo.uncached++;
              return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest);
            }
            if ((eventid === 'ModifyAtk' || eventid === 'ModifySpA') && (selfProve || hit.atkNoD) && tArg === source && sArg === target && eff === m && !stageMemo.impure.has(eventid)) {
              if ((selfProve || hit.atkNoA) && !stageMemo.pureMods.has(eventid)) {
                stageMemo.uncached++;
                stageMemo.inProbe = true;
                let mod;
                try { mod = probePureStageMod(origRun, eventid, tArg, sArg, eff, rest, snapFn, selfProve); } finally { stageMemo.inProbe = false; }
                stageMemo.pureMods.set(eventid, mod);
              }
              const mod = stageMemo.pureMods.get(eventid);
              if (mod !== undefined && mod !== null) return applyMod(relayVar, mod);
              const ck = `${eventid}|${stageMemo.uA.sig}|${relayVar}`;
              if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
              stageMemo.uncached++;
              return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest, true, false);
            }
            if ((eventid === 'ModifyDef' || eventid === 'ModifySpD') && (selfProve || hit.defNoA) && tArg === target && sArg === source && eff === m && !stageMemo.impure.has(eventid)) {
              if ((selfProve || hit.defNoD) && !stageMemo.pureMods.has(eventid)) {
                stageMemo.uncached++;
                stageMemo.inProbe = true;
                let mod;
                try { mod = probePureStageMod(origRun, eventid, tArg, sArg, eff, rest, snapFn, selfProve); } finally { stageMemo.inProbe = false; }
                stageMemo.pureMods.set(eventid, mod);
              }
              const mod = stageMemo.pureMods.get(eventid);
              if (mod !== undefined && mod !== null) return applyMod(relayVar, mod);
              const ck = `${eventid}|${stageMemo.uD.sig}|${relayVar}`;
              if (stageMemo.constVals.has(ck)) return stageMemo.constVals.get(ck);
              stageMemo.uncached++;
              return runCheckedConst(ck, eventid, tArg, sArg, eff, relayVar, rest, false, true);
            }
          } else if ((selfProve || hit.modNoAD) && !stageMemo.moveMutated) {
            if (eventid === 'WeatherModifyDamage' && tArg === source && sArg === target && eff === m && !stageMemo.impure.has(eventid)) {
              if (!stageMemo.pureMods.has(eventid)) {
                stageMemo.uncached++;
                stageMemo.inProbe = true;
                let mod;
                try { mod = probePureStageMod(origRun, eventid, tArg, sArg, eff, rest, snapFn, selfProve); } finally { stageMemo.inProbe = false; }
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
                try { mod = probePureStageMod(origRun, eventid, tArg, sArg, eff, rest, snapFn, selfProve); } finally { stageMemo.inProbe = false; }
                stageMemo.pureMods.set(mk, mod);
              }
              const mod = stageMemo.pureMods.get(mk);
              if (mod !== undefined && mod !== null) return applyMod(relayVar, mod);
            }
          }
          stageMemo.uncached++;
          return origRun.call(this, eventid, tArg, sArg, eff, relayVar, ...rest);
        });
        return { stageMemo, undoStageRun };
      };
      if (hit.alts) {
        const canAltStageMemo = !hit.onReal && !hit.clone.damageCallback && !hit.clone.ohko && !hit.clone.damage;
        const nSlots = nTC * nSC * nAC * nDC;
        const nAlts = hit.alts.length;
        const altBuckets = !hit.natureUnion && nAlts > 1 ? Array.from({ length: nSlots }, () => []) : null;
        const altSets = hit.natureUnion ? Array.from({ length: nSlots }, () => new Set()) : null;
        hiddenSafe++;
        try {
          for (let altIdx = 0; altIdx < nAlts; altIdx++) {
            const alt = hit.alts[altIdx];
            const altKey = alt.map(([sl, id]) => `${sl.rec.id}:${sl.kind}:${id}`).join(';');
            const altHitSig = hit._getAltSigId ? hit._getAltSigId(alt, altKey) : null;
            withHidden(alt, () => {
              const altLocalCache = altHitSig === null ? new Map() : null;
              const altCacheSim = (key, make) => {
                if (altLocalCache) {
                  if (!altLocalCache.has(key)) altLocalCache.set(key, make());
                  return altLocalCache.get(key);
                }
                return rawSimMemo(`${altHitSig}|${key}`, make);
              };
              let altActiveSnap = null;
              let altItemsDiffer = false;
              const getAltActiveSnap = () => {
                if (!altActiveSnap) {
                  const preNow = snapItems(hit.items.map(([p]) => p));
                  restoreItems(hit.items);
                  try {
                    const hitMons = new Set(hit.items.map(([p]) => p));
                    const others = [];
                    for (const side of battle.sides) for (const p of side.active) if (p && !hitMons.has(p)) others.push(p);
                    altActiveSnap = snapItems([...hit.items.map(([p]) => p), ...others]);
                  } finally {
                    restoreItems(preNow);
                  }
                  altItemsDiffer = !sameSnap(altActiveSnap.slice(0, hit.items.length));
                }
                return altActiveSnap;
              };
              const probeAltSourceSig = (sM, sH, xVec, xSig) => guarded(() => {
                const snap = getAltActiveSnap();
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
                const watchBoth = (cb) => watchAD(cb, cb);
                const origRun = battle.runEvent;
                const undoRun = override(battle, 'runEvent', function (eventid, tArg, sArg, eff, relayVar, ...rest) {
                  if (!calculating || inPurityProbe) return origRun.call(this, eventid, tArg, sArg, eff, relayVar, ...rest);
                  const prev = stage;
                  if (eventid === 'BasePower' && prev === 'pre') stage = 'bp';
                  else if ((eventid === 'ModifyAtk' || eventid === 'ModifySpA') && prev === 'between') stage = 'atk';
                  else if ((eventid === 'ModifyDef' || eventid === 'ModifySpD') && prev === 'between') stage = 'def';
                  else if (stage !== 'mod' && stage !== 'bp' && stage !== 'atk' && stage !== 'def') stage = 'other';
                  try {
                    if ((eventid === 'ModifyAtk' || eventid === 'ModifySpA') && prev === 'between') {
                      inPurityProbe = true;
                      let pureMod;
                      try { pureMod = pureEventModifier(origRun, eventid, tArg, sArg, eff, rest, snap, watchBoth); } finally { inPurityProbe = false; }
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
                const undoSHp = watchHp(source, () => { if (stage !== 'bp' && stage !== 'atk') bad = true; });
                const undoTHp = watchHp(target, () => { if (stage === 'bp' || stage === 'atk') bad = true; });
                const undoSt = watchAD(
                  () => { if (stage === 'pre' || stage === 'bp' || stage === 'atk' || stage === 'other') bad = true; },
                  () => { if (stage === 'pre' || stage === 'bp' || stage === 'atk' || stage === 'other') bad = true; },
                );
                try {
                  restoreItems(snap);
                  let sameMove = true;
                  withRoll(0, () => onMove(hit, m => {
                    const beforeMove = moveMutSig(m);
                    const un = wrapBp(m, () => stage, v => { stage = v; });
                    calculating++;
                    try { hit.getDamage.call(actions, source, target, m, true); } finally { calculating--; un(); }
                    sameMove = moveMutSig(m) === beforeMove;
                  }), hit.draws);
                  if (bad || !sameMove || !sameSnap(snap) || !enteredMod || !gotBp || !atkPure) {
                    return `raw:${sM}:${sH}:${xSig}`;
                  }
                  return `as:${bpVal}:${atkMod}:${xSig}`;
                } finally {
                  undoSt();
                  undoTHp();
                  undoSHp();
                  undoActMod();
                  undoRun();
                  undoPatch();
                  restoreItems(snap);
                }
              });
              let altSGroups;
              if (hit.sourceHp && !hit.sKeys && nSC > 1) {
                altSGroups = [];
                const bySig = new Map();
                for (let si = 0; si < nSC; si++) {
                  const uS = uSs[si];
                  const s = uS.s;
                  const xSig = uS.xVec.join(',');
                  const sig = s && s[0] !== null && s[1] >= 1
                    ? altCacheSim(`assig|${s[0]}:${s[1]}|${xSig}`, () => probeAltSourceSig(s[0], s[1], uS.xVec, xSig))
                    : uS.sig;
                  let grp = bySig.get(sig);
                  if (!grp) { grp = { sig, uS, members: [] }; bySig.set(sig, grp); altSGroups.push(grp); }
                  grp.members.push(si);
                }
              } else {
                altSGroups = uSs.map((uS, si) => ({ sig: uS.sig, uS, members: [si] }));
              }
              const runOrigMod = actions.modifyDamage;
              const run = { restore: null, origModify: runOrigMod, onModify: null };
              const undoRunMod = override(actions, 'modifyDamage', function (...args) {
                return run.onModify ? run.onModify.apply(this, args) : runOrigMod.apply(this, args);
              });
              rowRun = run;
              try {
                for (let ti = 0; ti < nTC; ti++) {
                  const uT = uTs[ti];
                  for (let gi = 0; gi < altSGroups.length; gi++) {
                    const sGrp = altSGroups[gi];
                    const uS = sGrp.uS;
                    const sSig = sGrp.sig;
                    const sMembers = sGrp.members;
                    const altPost = new Map();
                    let altPostImpure = false;
                    let stageMemo = null;
                    let undoStageRun = null;
                    const ensureAltStageMemo = () => {
                      if (!canAltStageMemo || stageMemo) return stageMemo;
                      getAltActiveSnap();
                      const created = makeStageMemo(getAltActiveSnap, altItemsDiffer, true, () => {
                        altPostImpure = true;
                        altPost.clear();
                      });
                      stageMemo = created.stageMemo;
                      undoStageRun = created.undoStageRun;
                      return stageMemo;
                    };
                    const altRowFor = (uA, uD) => altCacheSim(`r|${uT.sig}|${sSig}|${uA.sig}|${uD.sig}`, () => {
                      count('class rows computed');
                      if (hit.natureUnion) count('nature damage class rows computed');
                      const patches = rowPatches(uT, uS, uA, uD);
                      const sm = ensureAltStageMemo();
                      if (sm) { sm.uA = uA; sm.uD = uD; }
                      const usePost = sm ? (altPostImpure ? new Map() : altPost) : (hit.pairShares ? altPost : new Map());
                      const out = dryRow(hit, patches, usePost, sm);
                      if (VERIFY_ROWS && (sm || hit.pairShares)) {
                        if (sm) { sm.active = false; sm.lastClean = false; }
                        let full;
                        try { full = dryRow(hit, patches, new Map()); } finally { if (sm) sm.active = true; }
                        if (full.length !== out.length || full.some((v, i) => v !== out[i])) {
                          throw new Error(`a memoised alt damage row differs from the full one: ${what}, ${out.join(',')} against ${full.join(',')}`);
                        }
                      }
                      return out;
                    });
                    try {
                      for (let ai = 0; ai < nAC; ai++) {
                        const uA = uAs[ai];
                        for (let di = 0; di < nDC; di++) {
                          const uD = uDs[di];
                          if (!hit.natureUnion) {
                            const r = altRowFor(uA, uD);
                            for (let mi = 0; mi < sMembers.length; mi++) {
                              const idx = ((ti * nSC + sMembers[mi]) * nAC + ai) * nDC + di;
                              if (nAlts === 1) {
                                classRows[idx] = r;
                              } else {
                                const b = altBuckets[idx];
                                for (let k = 0; k < r.length; k++) b.push(r[k]);
                              }
                            }
                            continue;
                          }
                          if (altIdx === 0) natureRowVisits += sMembers.length * (uA.variants?.length || 1) * (uD.variants?.length || 1);
                          const byAmount = hit.natureAxis?.byAmount[di];
                          const aList = uA.variants || [uA];
                          const dList = uD.variants || [uD];
                          for (let va = 0; va < aList.length; va++) {
                            const a = aList[va];
                            for (let vd = 0; vd < dList.length; vd++) {
                              const d = dList[vd];
                              const r = altRowFor(a, d);
                              for (let mi = 0; mi < sMembers.length; mi++) {
                                const idx = ((ti * nSC + sMembers[mi]) * nAC + ai) * nDC + di;
                                const amounts = altSets[idx];
                                for (let k = 0; k < r.length; k++) {
                                  const dmg = r[k];
                                  amounts.add(dmg);
                                  if (byAmount) {
                                    let s = byAmount.get(dmg);
                                    if (!s) { s = new Set(); byAmount.set(dmg, s); }
                                    s.add((hit.natureAxis.attack ? a : d).vec[0]);
                                  }
                                }
                              }
                            }
                          }
                        }
                      }
                      if (VERIFY_ROWS && sMembers.length > 1) {
                        for (let mi = 1; mi < sMembers.length; mi++) {
                          const mUS = uSs[sMembers[mi]];
                          for (const [ai, di] of [[0, 0], [nAC - 1, nDC - 1]]) {
                            if (hit.natureUnion) continue;
                            const rep = altRowFor(uAs[ai], uDs[di]);
                            if (stageMemo) { stageMemo.active = false; stageMemo.lastClean = false; }
                            let full;
                            try { full = dryRow(hit, rowPatches(uT, mUS, uAs[ai], uDs[di]), new Map()); } finally { if (stageMemo) stageMemo.active = true; }
                            if (full.length !== rep.length || full.some((v, i) => v !== rep[i])) {
                              throw new Error(`a merged alt source HP row differs from its own: ${what}`);
                            }
                          }
                        }
                      }
                    } finally {
                      undoStageRun?.();
                    }
                  }
                }
              } finally {
                undoRunMod();
                rowRun = null;
              }
            });
          }
        } finally {
          hiddenSafe--;
        }
        if (altBuckets) {
          for (let i = 0; i < nSlots; i++) classRows[i] = altBuckets[i];
        } else if (altSets) {
          for (let i = 0; i < nSlots; i++) classRows[i] = [...altSets[i]];
        }
        if (checkHiddenRows) {
          for (let ti = 0; ti < nTC; ti++) {
            const uT = uTs[ti];
            for (let si = 0; si < nSC; si++) {
              const uS = uSs[si];
              for (let ai = 0; ai < nAC; ai++) {
                const uA = uAs[ai];
                for (let di = 0; di < nDC; di++) {
                  const uD = uDs[di];
                  const idx = ((ti * nSC + si) * nAC + ai) * nDC + di;
                  if (!hit.natureUnion) {
                    verifyAlts(classRows[idx], rowPatches(uT, uS, uA, uD));
                  } else {
                    for (const a of uA.variants || [uA]) {
                      for (const d of uD.variants || [uD]) {
                        verifyAlts(classRows[idx], rowPatches(uT, uS, a, d));
                      }
                    }
                  }
                }
              }
            }
          }
        }
      } else {
      const openOrigMod = actions.modifyDamage;
      const openRun = { restore: null, origModify: openOrigMod, onModify: null };
      const undoOpenMod = override(actions, 'modifyDamage', function (...args) {
        return openRun.onModify ? openRun.onModify.apply(this, args) : openOrigMod.apply(this, args);
      });
      rowRun = openRun;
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
            const created = makeStageMemo(getActiveSnap, !sameSnap(hit.items), false);
            stageMemo = created.stageMemo;
            undoStageRun = created.undoStageRun;
            return stageMemo;
          };
          const rowFor = (uA, uD) => cacheSim(`r|${uT.sig}|${uS.sig}|${uA.sig}|${uD.sig}`, () => {
            count('class rows computed');
            if (hit.natureUnion) count('nature damage class rows computed');
            const patches = rowPatches(uT, uS, uA, uD);
            if (checkHiddenRows) return verifyAlts(dryRow(hit, patches, new Map()), patches);
            const sm = ensureStageMemo();
            if (sm) { sm.uA = uA; sm.uD = uD; }
            const out = dryRow(hit, patches, post || new Map(), sm);
            if (VERIFY_ROWS && (post || sm)) {
              if (sm) { sm.active = false; sm.lastClean = false; }
              let full;
              try { full = dryRow(hit, patches, new Map()); } finally { if (sm) sm.active = true; }
              if (full.length !== out.length || full.some((v, i) => v !== out[i])) {
                throw new Error(`a memoised damage row differs from the full one: ${what}, ${out.join(',')} against ${full.join(',')}`);
              }
            }
            return out;
          });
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
        undoOpenMod();
        rowRun = null;
      }
      }
      count('nature damage class row visits', natureRowVisits);
      const tIdxOf = hit.targetHp ? (hp, h) => (tIdxMap.get(hp * HP_BITS + h) ?? -1) : () => 0;
      // The check of the merged HP states: each state a class stands for, run
      // in full at its first and last stats, against the class's row.
      if (VERIFY_ROWS && (nTC < targetStates.length || nSC < hit.sStates.length)) {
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
              const full = hit.natureUnion ? unionRow(uAs[ai], uDs[di], read) : read(uAs[ai], uDs[di]);
              const merged = classRows[((ti * nSC + si) * nAC + ai) * nDC + di];
              if (full.length !== merged.length || full.some((v, i) => v !== merged[i])) {
                throw new Error(`a merged HP state's damage row differs from its own: ${what}, ${merged.join(',')} against ${full.join(',')}`);
              }
            }
          }
        }
      }
      hit.classInfo = { nTC, nSC, nAC, nDC, tIdxOf, sIdxOf, aIdxOf, dIdxOf, classRows };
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
              const patches = [sp, tp];
              if (s && s[0] !== null) patches.push({ pokemon: source, maxhp: s[0], hp: s[1] });
              if (hit.alts) return readAltRow(patches, altPosts);
              if (!hit.backSets) return verifyAlts(dryRow(hit, patches, post), patches);
              const out = [];
              for (let bi = 0; bi < hit.backSets.length; bi++) {
                const watched = watchBackSet(hit.backSets[bi], hit.backKnown[bi], hit.backClosed, rowTracker);
                out.push(...dryRow(hit, [...patches, { pokemon: backPokemon, set: watched }], backPosts[bi]));
              }
              for (const set of hit.backSets) verifyAlts(out, [...patches, { pokemon: backPokemon, set }]);
              return out;
            });
            if (rowTracker && (rowTracker.unsafe || [...rowTracker.props].some(p => !hit.backProps.includes(p)))) {
              hit.supported = false;
              hit.back = true;
              note(what, 'its power was read off a Pokemon in the back of the party, whose place there the replay does not show, so it was not used');
              return hit;
            }
            rows.set(rowKey(a, d, t && t[0], t && t[1], si), row);
          }
        }
      }
    }
    hit.classInfo = null;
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
    const value = damageEventShared(hit, ctx, T, M, h, x, granted);
    if (n !== null) local.set(n, value);
    return value;
  }

  function damageEventShared(hit, ctx, T, M, h, x, granted, alt = null) {
    const noDmgKey = alt === null ? -1 : alt;
    const noHiddenCheck = !hiddenSlots.length || hiddenSafe > 0;
    const provenNoDmg = noHiddenCheck && !ctx.watchEvent && Number.isInteger(x) && x >= 0
      && (noDmgKey === -1 ? hit._noDmgEvent === true : !!hit._noDmgEventAlt?.[noDmgKey]);
    if (provenNoDmg && !VERIFY_ROWS) {
      return { value: x, lines: EMPTY_LINES };
    }
    let provedNow = false;
    let checkedNow = false;
    const res = memo(`dmgev|${hit.ord}|${M}|${h}|${x}|${granted}${alt === null ? '' : `|a${alt}`}`, () => guarded(() => {
      const undo = patchAll([{ pokemon: T.pokemon, maxhp: M, hp: h }]);
      const from = battle.log.length;
      const canProveNoDmg = noHiddenCheck && !checkingHidden && !ctx.watchEvent && !ctx.effect?.onDamage
        && (noDmgKey === -1 ? hit._noDmgEvent === undefined : hit._noDmgEventAlt?.[noDmgKey] === undefined);
      if (canProveNoDmg) {
        checkedNow = true;
        const origFind = battle.findEventHandlers;
        let calls = 0;
        let maxLen = 0;
        const undoFind = override(battle, 'findEventHandlers', function (...args) {
          calls++;
          const hs = origFind.apply(this, args);
          if (hs.length > maxLen) maxLen = hs.length;
          return hs;
        });
        try {
          restoreItems(ctx.items);
          const run = () => battle.runEvent('Damage', T.pokemon, ctx.source, ctx.effect, x, true);
          const value = withRoll(0, run, granted ? null : ctx.dice);
          if (calls === 1 && maxLen === 0 && battle.log.length === from && value === x) {
            provedNow = true;
          }
          return { value, lines: battle.log.length === from ? EMPTY_LINES : shownLines(battle.log.slice(from)) };
        } finally {
          undoFind();
          undo();
        }
      }
      try {
        restoreItems(ctx.items);
        const run = () => battle.runEvent('Damage', T.pokemon, ctx.source, ctx.effect, x, true);
        const value = withRoll(0, () => ctx.watchEvent ? ctx.watchEvent(run) : run(), granted ? null : ctx.dice);
        return { value, lines: battle.log.length === from ? EMPTY_LINES : shownLines(battle.log.slice(from)) };
      } finally {
        undo();
      }
    }));
    if (checkedNow && !hiddenTaint && !checkingHidden) {
      if (noDmgKey === -1) hit._noDmgEvent = provedNow;
      else (hit._noDmgEventAlt ||= [])[noDmgKey] = provedNow;
    }
    if (provenNoDmg && VERIFY_ROWS) {
      if (res.value !== x || res.lines.length !== 0) {
        throw new Error(`VERIFY_ROWS damageEventShared zero-handler mismatch: got value=${res.value} lines=${res.lines.length} vs x=${x}`);
      }
    }
    return res;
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

  // Replay the move up to spreadDamage. A previous HP change in this move
  // would need its own candidate state, so this path reads the first target
  // of the first batch. In particular it cannot borrow a previous hit's
  // damage, or the absence of a secondary effect, from the scaffold.
  function preparedMoveChange(T, original, ctx) {
    const prep = original.preparation;
    if (!prep?.start || prep.hits !== 1 || prep.spreads !== 1 || ctx.startAt > prefix.cutoffAt) return null;
    const source = original.source;
    const target = original.target;
    const end = {};
    const realLines = shownLines(battle.log.slice(prep.logAt, ctx.startAt));
    const expectedDice = prep.dice().filter(d => d.i < ctx.drawAt);
    const shown = provenLines(ctx.lines, ctx.dice);
    const replay = (assign, read, assignments) => guarded(() => {
      // The rewind cuts the log and hint set. Give it its own copies so the
      // suspended real move still has the lines and hints it already wrote.
      const log = battle.log;
      const hints = battle.hints;
      const active = battle.activeMove;
      const activeCopy = active && cloneMove(active);
      battle.log = log.slice(0, prep.logAt);
      battle.hints = new Set(hints);
      prep.start();
      const undo = assign.map(([slot, id]) => slot.rec.pokemon[slot.kind] === id ? () => {} : swapHidden(slot, id, false));
      let draw = 0;
      let rolling = true;
      let branch;
      let result;
      const random = battle.prng.random;
      undo.push(override(battle.prng, 'random', function (from, to) {
        if (!rolling) return random.call(this, from, to);
        const die = expectedDice[draw++];
        if (!die || die.from !== (from ?? -1) || die.to !== (to ?? -1)) throw UNRESOLVED_DRY;
        return die.value;
      }));
      // A prefix that reads a stat may have been prepared differently for
      // another spread even with the same equipment. Its snapshot is usable
      // only where preparation did not read an unmodelled candidate value.
      let reading = 'preparation';
      for (const p of prep.pokemon) {
        const rec = byPokemon.get(p);
        for (const method of rec?.kn.known ? [] : ['calculateStat', 'getStat']) {
          const fn = p[method];
          undo.push(override(p, method, function (...args) {
            if (reading === 'preparation' || reading === 'Damage' || (calculating && p !== source && p !== target)) throw UNRESOLVED_DRY;
            return fn.apply(this, args);
          }));
        }
        if (rec?.kn.known && rec.exact) continue;
        for (const key of ['hp', 'maxhp', 'baseMaxhp']) {
          const desc = Object.getOwnPropertyDescriptor(p, key);
          if (!desc || !('value' in desc)) continue;
          let value = desc.value;
          Object.defineProperty(p, key, {
            configurable: true, enumerable: desc.enumerable,
            get() {
              if (!ownReads && !livenessDepth && (reading || (calculating && p !== source && p !== target))
                && !(reading === 'Damage' && p === target)) {
                // This read is the core hit loop's test for a living target,
                // or addVolatile's that its holder or linked source still stands.
                const frames = new Error().stack?.split('\n');
                const living = (frames?.[3]?.includes('Array.every') && frames[4]?.includes('hitStepMoveHitLoop'))
                  || frames?.[2]?.includes('Pokemon.addVolatile');
                if (reading !== 'preparation' || key !== 'hp' || !living) throw UNRESOLVED_DRY;
              }
              return value;
            },
            set(v) {
              if (reading === 'preparation' && !ownReads && v !== value) throw UNRESOLVED_DRY;
              value = v;
            },
          });
          undo.push(() => Object.defineProperty(p, key, { ...desc, value }));
        }
      }
      const getDamage = actions.getDamage;
      undo.push(override(actions, 'getDamage', function (s, t, move, suppress) {
        if (!rolling) return getDamage.call(this, s, t, move, suppress);
        if (branch || s !== source || t !== target || move.id !== original.clone.id) throw UNRESOLVED_DRY;
        reading = null;
        const clone = cloneMove(move);
        const items = snapItems([s, t]);
        const hpBefore = new Map([[s, s.hp], [t, t.hp]]);
        const from = draw;
        const raw = original.getDamage.call(this, s, t, move, suppress);
        const crit = !!t.getMoveHitData(move).crit;
        const draws = expectedDice.slice(from, draw);
        if (typeof raw !== 'number' || crit !== original.crit
          || draws.filter(d => d.chance).length > 1
          || draws.some(d => d.chance ? d.chanceNum !== 1 : d.from !== ROLLS || d.to !== -1)) throw UNRESOLVED_DRY;
        branch = { clone, items, hpBefore, raw, crit, draws, move };
        return raw;
      }));
      const spreadDamage = battle.spreadDamage;
      undo.push(override(battle, 'spreadDamage', function (amounts, targets, s, effect, ...rest) {
        if (!rolling) return spreadDamage.call(this, amounts, targets, s, effect, ...rest);
        if (!branch || s !== source || targets?.filter(Boolean).length !== 1 || !targets.includes(target)
          || amounts[targets.indexOf(target)] !== branch.raw || draw !== expectedDice.length
          || (!assign.length && !sameLines(shownLines(battle.log.slice(prep.logAt)), realLines))) throw UNRESOLVED_DRY;
        rolling = false;
        const handlers = battle.findEventHandlers(target, 'Damage', source);
        const hasEvent = !!handlers.length || effect.onDamage !== undefined;
        const items = snapItems([target]);
        const altCtx = { ...ctx, effect, items, shown };
        const prepared = { ord: `${original.ord}:prep:${assign.map(([, id]) => id).join('|')}`, assignments };
        if (hasEvent) {
          const events = new Map();
          altCtx.watchEvent = run => {
            reading = 'Damage';
            try { return run(); } finally { reading = null; }
          };
          altCtx.preparedEvent = (M, h, x) => {
            const key = `${M}|${h}|${x}`;
            if (!events.has(key)) {
              if (events.size >= 8192) throw UNRESOLVED_DRY;
              const noDice = override(battle.prng, 'random', () => { throw UNRESOLVED_DRY; });
              try {
                events.set(key, [damageEventShared(prepared, altCtx, T, M, h, x, false)]);
              } finally {
                noDice();
              }
            }
            return events.get(key);
          };
        }
        if (!read) {
          // Handler discovery includes the post-calculation state, even for
          // an assignment the scaffold did not hold on the field.
          result = true;
          throw end;
        }
        if (!hasEvent && shown?.length) throw UNRESOLVED_DRY;
        const hit = analyseHit(source, target, branch.move, branch.clone, branch.crit, branch.raw,
          branch.items, original.getDamage, branch.draws, branch.hpBefore, false, prepared);
        if (!hit.supported || hit.backSets) throw UNRESOLVED_DRY;
        result = { hit, change: moveChange(T, hit, branch.raw, altCtx) };
        throw end;
      }));
      try {
        count('hidden move preparation replays');
        prep.run();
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

    hiddenSafe++;
    try {
      const alternatives = hiddenAlternatives(null, prep.slots, assign => replay(assign, false, 1), true);
      if (alternatives === false || alternatives?.length > 8) return null;
      const assignments = alternatives || [[]];
      const branches = assignments.map(assign => replay(assign, true, assignments.length));
      const sameStat = (a, b) => a === b || (a && b && a.attack === b.attack && a.dep.owner === b.dep.owner
        && a.dep.stat === b.dep.stat && a.dep.forme === b.dep.forme);
      if (verifyHidden()) {
        // With nothing found bearing on it, the one replay stands for no
        // item or ability on every slot: check each alternative against it.
        const checked = alternatives || [prep.slots.map(slot => [slot, ''])];
        for (const [i, assign] of checked.entries()) {
          for (const [j, [slot, id]] of assign.entries()) {
            if (id !== '') continue;
            for (const alternative of slot.ids) {
              if (!alternative || assignments.some(a => a.some(([s, value]) => s === slot && value === alternative))) continue;
              if (hasItemClause && slot.kind === 'item'
                && assign.some(([s2, value]) => s2 !== slot && s2.kind === 'item' && s2.rec.side === slot.rec.side && value === alternative)) continue;
              const reference = assign.slice();
              reference[j] = [slot, alternative];
              let change;
              try {
                change = replay(reference, true, assignments.length).change;
              } catch (error) {
                if (error !== UNRESOLVED_DRY) throw error;
              }
              const expected = branches[i].change;
              if (!change || change.dim !== expected.dim || !sameAnswer(change.via, expected.via)
                || !sameAnswer(change.sourceStates, expected.sourceStates) || !sameAnswer(change.sourceMembers, expected.sourceMembers)
                || !sameAnswer(change.table, expected.table) || !sameAnswer(change.lethal, expected.lethal)
                || !sameStat(change.natureAxis, expected.natureAxis)
                || !sameAnswer(change.natureAxis?.support, expected.natureAxis?.support)) {
                throw new Error(`${original.clone.name}: ${slot.rec.id}'s hidden ${slot.kind} ${alternative} changes the rows of its move preparation`);
              }
            }
          }
        }
      }
      const changes = branches.map(b => b.change);
      const first = changes[0];
      const sameAxes = changes.every(c => c.dim === first.dim && sameAnswer(c.via, first.via)
        && sameAnswer(c.sourceStates, first.sourceStates) && sameAnswer(c.sourceMembers, first.sourceMembers)
        && sameAnswer(c.extras, first.extras));
      const unionRow = groups => {
        const pairs = new Map();
        for (const [c, g] of groups) {
          const row = c.table.get(g);
          const lethal = c.lethal.get(g);
          for (let i = 0; i < (row?.length || 0); i++) {
            const p = sameAxes ? row[i] : row[i] % HP_BITS;
            pairs.set(p, (pairs.get(p) || 0) | lethal[i]);
          }
        }
        return pairs;
      };
      const table = new Map();
      const lethal = new Map();
      const addRow = (g, pairs) => {
        table.set(g, Int32Array.from(pairs.keys()));
        lethal.set(g, Uint8Array.from(pairs.values()));
      };
      if (sameAxes) {
        for (const g of first.table.keys()) addRow(g, unionRow(changes.map(c => [c, g])));
      } else {
        if (T.chain.size > 4096) return null;
        for (const [k, hs] of T.chain) for (const h of hs) {
          addRow(k * HP_BITS + h, unionRow(changes.map(c => [c, keyGroup(c, k) * HP_BITS + h])));
        }
      }
      // Never inherit just the first branch's stat proof. Each branch
      // already paired its amounts with its own Damage event. Leave the
      // rows separate so any branch can support the displayed HP.
      const axis = first.natureAxis;
      const natureAxis = sameAxes && axis && changes.every(c => sameStat(axis, c.natureAxis))
        ? { ...axis, support: changes.flatMap(c => [...c.natureAxis.support]) } : null;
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
    const recordLeft = (g, left, stats) => {
      if (left === null) return;
      if (!support.has(g)) support.set(g, []);
      support.get(g).push([left, stats]);
    };
    const nS = hit.sStates.length;
    const hasBackMasks = !!(hit.backGroupMasks && hit.backGroupMasks.every(m => m > 0));
    const backMasks = hasBackMasks ? new Map() : null;
    rowRun = { restore: null };
    try {
    if (hit.classInfo && !hasBackMasks && !hit.alts && !ctx.preparedEvent) {
      const { nSC, nAC, nDC, tIdxOf, sIdxOf, aIdxOf, dIdxOf, classRows } = hit.classInfo;
      const mcPrefix = `mc|${channel}|${hit.ord}${passKey}|${dealt}|${shown ? shown.join('\u0000') : '-'}|${hit.aVals.join(',')}|${hit.sStatesSig}`;
      let cap = Math.max(256, hit.aVals.length * nS * 4);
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
      const noOutMemo = !support ? new Map() : null;
      let natureOutcomesDecoded = 0;
      let natureHpEntries = 0;
      for (const [g, [hp, d, h]] of groups) {
        const mcKey = `${mcPrefix}|${g}`;
        const hitCached = !hit.natureUnion && cache.get(mcKey);
        if (hitCached) {
          table.set(g, hitCached.pairs);
          rolls.set(g, hitCached.rs);
          lethal.set(g, hitCached.fatal);
          continue;
        }
        const M = maxHp(T, hp);
        const tIdx = tIdxOf(hp, h);
        const dIdx = dIdxOf[d];
        const tdhKey = noOutMemo && tIdx >= 0 && dIdx >= 0 ? (tIdx * nDC + dIdx) * HP_BITS + h : -1;
        if (tdhKey >= 0) {
          const sharedEntry = noOutMemo.get(tdhKey);
          if (sharedEntry) {
            if (hit.natureUnion) natureHpEntries += sharedEntry.pairs.length;
            else if (!hiddenTaint) cache.set(mcKey, sharedEntry);
            table.set(g, sharedEntry.pairs);
            rolls.set(g, sharedEntry.rs);
            lethal.set(g, sharedEntry.fatal);
            continue;
          }
        }
        let n = 0;
        let anyFatal = false;
        let outcomes = null;
        if (tIdx >= 0 && dIdx >= 0) {
          const outcome = (value) => {
            if (!outcomes) outcomes = new Map();
            let o = outcomes.get(value);
            if (o) return o;
            let x = clamp(value);
            let left = h;
            o = null;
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
            for (const [amount, stats] of axis.byAmount[dIdx]) recordLeft(g, outcome(amount).left, stats);
          }
          decStart.fill(-1);
          let decUsed = 0;
          const tBase = tIdx * nSC;
          for (let ai = 0; ai < hit.aVals.length; ai++) {
            const a = hit.aVals[ai];
            const aIdx = aIdxOf[a];
            if (aIdx < 0) continue;
            for (let si = 0; si < nS; si++) {
              const sIdx = sIdxOf[si];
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
                  } else {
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
        if (tdhKey >= 0 && !outcomes) noOutMemo.set(tdhKey, entry);
        if (hit.natureUnion) natureHpEntries += n;
        else if (!hiddenTaint) cache.set(mcKey, entry);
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
          table.set(g, same.pairs.slice());
          rolls.set(g, same.rs.slice());
          lethal.set(g, same.fatal.slice());
          if (backMasks) backMasks.set(g, same.bms.slice());
          natureOutcomesDecoded += same.decoded;
          if (hit.natureUnion) natureHpEntries += same.pairs.length;
          count('damage tables shared across max HP');
          continue;
        }
        const decodedBefore = natureOutcomesDecoded;
        let ranEvent = false;
        const M = maxHp(T, hp);
        const rows = rowsOf(d, hp, h);
        let outcomes = null;
        // A hit read under hidden items and abilities runs its Damage event
        // under each of them too, and keeps every outcome one of them allows.
        const evsOf = (x, granted) => {
          ranEvent = true;
          if (ctx.preparedEvent) return ctx.preparedEvent(M, h, x, granted);
          if (!hit.alts) return [damageEvent(hit, ctx, T, M, h, x, granted)];
          hiddenSafe++;
          try {
            return hit.alts.map((alt, ai) => (hit._noDmgEventAlt?.[ai] && !VERIFY_ROWS && !ctx.watchEvent && Number.isInteger(x) && x >= 0
              ? { value: x, lines: EMPTY_LINES }
              : withHidden(alt, () => damageEventShared(hit, ctx, T, M, h, x, granted, ai))));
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
            for (const o of outcome(amount)) recordLeft(g, o.left, stats);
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
        table.set(g, pairs.slice(0, n));
        rolls.set(g, rs.slice(0, n));
        lethal.set(g, anyFatal ? fatal.slice(0, n) : zeroBytes(n));
        if (backMasks) backMasks.set(g, bms.slice(0, n));
        if (hit.natureUnion) natureHpEntries += n;
        if (byDefenceAndHp && !ranEvent) {
          byDefenceAndHp.set(d * HP_BITS + h, {
            pairs: table.get(g), rs: rolls.get(g), fatal: lethal.get(g), bms: backMasks?.get(g), decoded: natureOutcomesDecoded - decodedBefore,
            support: support?.get(g),
          });
        }
      }
      count('nature damage outcomes decoded', natureOutcomesDecoded);
      count('nature damage HP table entries', natureHpEntries);
    }
    } finally {
      rowRun = null;
    }
    const via = !hit.off || hit.A.kn.known ? null
      : hit.offDim ? { rec: hit.A, dim: hit.off } : { rec: hit.A, stat: hit.off };
    const S = hit.S;
    return {
      dim: hit.def,
      natureAxis: support && { dep: axis.dep, attack: axis.attack, support },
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
      sourceStates: (hit.sourceHp || hit.extras?.length) && hit.sStates[0] !== null ? hit.sStates : null,
      sourceMembers: hit.sMembers || null,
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
            if (kind === 'heal') battle.heal(amount, T.pokemon, ctx.source, ctx.effect);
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
    // A move's effects run again on this Pokemon alone when it is one of
    // their targets, and not at all when it is neither a target nor the user.
    const runOf = (frame) => {
      if (frame.kind !== 'effects') return () => frame.rerun();
      const [, targets, source] = frame.args;
      if (targets.includes(p)) return () => frame.rerun({ only: p });
      return source === p ? () => frame.rerun() : null;
    };
    const ord = changeOrdinal;
    const asked = memo(`frm|${ord}${passKey}`, () => {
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
          if (kind === 'heal') battle.heal(amount, T.pokemon, ctx.source, ctx.effect);
          else battle.spreadDamage([amount], [T.pokemon], ctx.source, ctx.effect);
        }));
        pairs.push(a * HP_BITS + h2);
      }
      table.set(g, Int32Array.from(pairs));
    }
    return { dim: null, table, via, what };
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
    if (tag === 'relay') noTrace();
    return { dim: null, table, dealtOf, victim: last.change, hurt: last.victim, via: known ? null : { rec: A, stat: last.off }, fallbackBand: tag === 'drn' || tag === 'lsd' ? 'up' : 'down', what };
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
    let validTotals = null;
    if (perASpan) {
      validTotals = new Set();
      for (const [k, hs] of sameVictim.chain) {
        const was = perASpan.get(k);
        if (!was) continue;
        for (const h0 of was) for (const h of hs) if (h0 >= h) validTotals.add(rest + h0 - h);
      }
      noTrace();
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
    const tooMany = () => {
      note(what, 'its hits could add up to too many totals, so it was not used');
      return null;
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
        if (!sums) return tooMany();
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
    if (!byA.size) return null;
    const totals = [];
    const index = new Map();
    for (const sums of byA.values()) for (const t of sums) if (!index.has(t)) { index.set(t, totals.length); totals.push(t); }
    if (totals.length > 4096) return tooMany();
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
    const allowedTags = () => {
      const tags = new Set();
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
              if (all.has(d) && (!byHp || byHp.has(d))) tags.add(hp + SPAN * index.get(t));
            }
          }
          return tags;
        }
        const sums = sumOf(lasts.map(l => liveAmountsOf(l, null)));
        for (const [hp, set] of byA) {
          if (!liveHps.has(hp)) continue;
          for (const t of set) if (!sums || sums.has(t)) tags.add(hp + SPAN * index.get(t));
        }
        return tags;
      }
      for (const [a, set] of byA) {
        if (perA && !S.flat[off][a]) continue;
        const sums = sumOf(lasts.map(l => liveAmountsOf(l, a)));
        for (const t of sums || set) {
          if (validTotals && !validTotals.has(t)) continue;
          const ti = index.get(t);
          if (ti !== undefined) tags.add(a + SPAN * ti);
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
      if (span && stillSince(V, lasts.at(-1).change)) {
        const next = new Map();
        for (const [k, hs] of V.chain) {
          const want = fits.get(KEY_HP[k]);
          const was = span.get(k);
          if (!want || !was) continue;
          const keep = hs.filter(h => was.some(h0 => h0 >= h && want.has(rest + h0 - h)));
          if (keep.length < hs.length) changed = true;
          if (keep.length) next.set(k, keep);
        }
        if (next.size < V.chain.size) changed = true;
        V.chain = next;
      } else if (perASpan && stillSince(sameVictim, lasts.at(-1).change)) {
        const next = new Map();
        for (const [k, hs] of sameVictim.chain) {
          const was = perASpan.get(k);
          if (!was) continue;
          const keep = hs.filter(h => was.some(h0 => h0 >= h && all.has(rest + h0 - h)));
          if (keep.length < hs.length) changed = true;
          if (keep.length) next.set(k, keep);
        }
        if (next.size < sameVictim.chain.size) changed = true;
        sameVictim.chain = next;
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
        if (forward) narrowDealt(l.victim, l.change, l.change.dealtOk, { what, turn: battle.turn });
      }
      return changed;
    };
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
  const drainChange = (S, last, what) => dealtChange(S, last, what, 'drn', (d) => {
    const V = last.victim.pokemon;
    const undo = patchAll([{ pokemon: V, maxhp: Math.max(V.maxhp, d + 2), hp: d + 1 }]);
    try {
      battle.spreadDamage([d], [V], S.pokemon, last.move);
    } finally {
      undo();
    }
  });

  /**
   * What a Substitute a hit broke took: all it had left. Fresh, that is what
   * it was made with (`sub[STORED].hp`): a fixed amount, or one per HP Stat
   * Point of its maker. After earlier hits it held, one of the remainders
   * they left it at each of its holder's keys (`remByKey`), read per HP Stat
   * Point of the holder. `{ via, byHp }` (`via` null for a fixed amount,
   * `byHp` then keyed 0), or null when the battle's own amount is not among
   * them at its own Stat Points.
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
      own = fullEvs(V.pokemon.set.evs).hp;
    } else if (!hold.owner) {
      add(0, hold.start);
    } else {
      const O = hold.owner;
      for (const v of new Set([...(O.chain ? O.chain.keys() : O.knKeys)].map(k => KEY_HP[k]))) add(v, hold.at(v));
      via = { rec: O, dim: 'hp' };
      own = fullEvs(O.pokemon.set.evs).hp;
    }
    return byHp.get(own)?.has(call.total) ? { via, byHp } : null;
  }

  /**
   * Drain off a Substitute: the simulator heals a share of what the
   * Substitute took as it does of what a Pokemon takes, so the holder is
   * handed exactly that, the way `drainChange` does, and the drainer's HP read
   * afterwards - first checked against the heal the battle really gave. What
   * the Substitute took is read as for recoil (`subShareChange`).
   */
  function subDrainChange(T, call, raw, before, what) {
    const Vp = call.sub.target;
    const share = (d) => {
      const undo = patchAll([{ pokemon: Vp, maxhp: Math.max(Vp.maxhp, d + 2), hp: d + 1 }]);
      try {
        battle.spreadDamage([d], [Vp], T.pokemon, call.move);
      } finally {
        undo();
      }
    };
    const was = typeof before === 'number' ? before : T.pokemon.hp - raw;
    if (dryHp(T, T.pokemon.maxhp, was, () => share(call.total)) !== was + raw) {
      note(what, 'the heal worked out from what the Substitute took did not match the one the battle gave, so it was not used');
      return null;
    }
    return subShareChange(T, call, what, { tag: 'subdrn', share });
  }

  /**
   * Recoil after hitting a fresh Substitute (`call.sub`). When the Substitute
   * broke, it took `hold` (`sub[STORED].hp`), whatever the hit's stats or roll:
   * a fixed amount when its maker's max HP is, the user's own when the user
   * made it, and otherwise one amount per HP Stat Point of its maker. When it
   * held, it took the hit's own unclamped damage below `hold`.
   */
  function subRecoilChange(T, call, what) {
    return subShareChange(T, call, what, { tag: 'subrcl', share: d => actions.applyRecoilDamage(d, call.move, T.pokemon) });
  }

  /**
   * A share of what a Substitute took coming back to the attacker - recoil,
   * drain - run by `share(d)` for each amount `d` it could have taken.
   */
  function subShareChange(T, call, what, { tag, share }) {
    noTrace();
    const { hold, hit, broke, target } = call.sub;
    const V = byPokemon.get(target);
    if (V) lendVictim(T, V);
    if (hold.owner && hold.owner !== T) lendHp(T, hold.owner);
    const ord = changeOrdinal;
    const recoilHp = (M, h, d) => memo(`${tag}|${ord}|${M}|${h}|${d}`, () => dryHp(T, M, h, () => share(d)));
    if (broke && call.sub.rems) {
      // A Substitute that held earlier hits took what they left it.
      const taken = subTaken(call);
      if (!taken) {
        note(what, 'what the Substitute had left at its own Stat Points did not match what it took, so it was not used');
        return null;
      }
      const table = new Map();
      for (const [g, [hp, , h]] of groupsOf(T, null)) {
        const M = maxHp(T, hp);
        const pairs = new Set();
        for (const [v, ds] of taken.byHp) for (const d of ds) pairs.add(v * HP_BITS + recoilHp(M, h, d));
        table.set(g, Int32Array.from(pairs));
      }
      return { dim: null, table, via: taken.via, unpinned: true, what: `${what} from what ${named(V)}'s Substitute had left` };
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
    return { dim: null, table, via, after, unpinned: true, what };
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
    // Wish heals the number its maker's `onStart` stored, half the maker's max
    // HP, tagged per candidate (`STORED`): a fixed amount when nothing hidden
    // moves it; when the maker is the healed Pokemon itself, the amount its
    // own max HP stored, exact for each candidate; and otherwise one amount
    // per HP Stat Point the maker could have, which the healed Pokemon's
    // display narrows both ways. A number with no tag is read as half the
    // maker's max HP at each of its Stat Points.
    const W = id === 'wish' && kind === 'heal' && wisher ? byPokemon.get(wisher.pokemon) : null;
    if (W && wisher.unresolved) return band(dir, what);
    const tag = W ? wisher.stored : null;
    if (tag && (!tag.owner || tag.owner === W)
      && (tag.owner ? tag.at(fullEvs(W.pokemon.set.evs).hp) : tag.start) === raw) {
      if (!tag.owner) return amountChange(T, kind, () => [tag.start], ctx, what);
      if (W === T) {
        const at = new Map();
        for (let v = 0; v < SPAN; v++) if (!at.has(maxHp(T, v))) at.set(maxHp(T, v), tag.at(v));
        return amountChange(T, kind, M => [at.get(M)], ctx, `Wish from ${named(T)} on itself`);
      }
      const hps = [...new Set([...(W.chain ? W.chain.keys() : W.knKeys)].map(k => KEY_HP[k]))];
      return statAmountChange(T, kind, new Map(hps.map(v => [v, tag.at(v)])), { rec: W, dim: 'hp' }, ctx, `Wish from ${named(W)} on ${named(T)}`);
    }
    if (W) note(what, 'the heal its maker stored was not asked per candidate, so it was not read off that');
    if (id === 'wish' && kind === 'heal' && wisher && wisher.pokemon !== T.pokemon) {
      if (!W) return band(dir, what);
      lendHp(T, W);
      if (W.kn.known) return amountChange(T, kind, () => [raw], ctx, what);
      const hps = [...new Set([...(W.chain ? W.chain.keys() : W.knKeys)].map(k => KEY_HP[k]))];
      const amounts = new Map(hps.map(v => [v, maxHp(W, v) / 2]));
      if (amounts.get(fullEvs(W.pokemon.set.evs).hp) !== raw) {
        note(what, 'its maker\'s max HP at its own Stat Points did not give the amount healed, so it was not used');
        return band(dir, what);
      }
      return statAmountChange(T, kind, amounts, { rec: W, dim: 'hp' }, ctx, `Wish from ${named(W)} on ${named(T)}`);
    }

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
        if (call) return subDrainChange(T, call, raw, before, what) || band(dir, what);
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
        ? subRecoilChange(T, call, what)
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
    // unrounded. A whole one was rounded, and the code that rounded it - a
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
    const whole = Number.isInteger(raw);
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
            hitCtx = { ...hitCtx, dice: dmg.failDraws, lines: null, shown: !hit.cutoff.survived && !dmg.failDraws.length ? [] : null };
            damage = dmg.value;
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
      change = independent(() => effectChange(rec, 'heal', ctx?.raw ?? info.d, ctx?.effect ?? info.effect, ctx?.source ?? info.source, false, null, null, ctx?.wisher, info.before),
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
    changeOrdinal++;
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

  // Project displayed HP back to the stat Showdown read, then to the
  // Stat Points giving that stat under each nature. A defence keeps its
  // link to the target's max HP. A survival announcement has separate
  // semantics and is left to the ordinary nature passes.
  function readNatureAxis(rec, { dep, attack, support }, token) {
    const byHp = new Map();
    for (const [g, row] of support) {
      const hp = Math.floor(g / (SPAN * HP_BITS));
      const range = allowed(rec, maxHp(rec, hp), token, false);
      if (!range) continue;
      const key = attack ? 0 : hp;
      if (!byHp.has(key)) byHp.set(key, new Set());
      const stats = byHp.get(key);
      for (const [left, values] of row) {
        if (left >= range[0] && left <= range[1]) for (const value of values) stats.add(value);
      }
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
  /**
   * The flat stat a change reads of the very Pokemon it moves - its own Attack
   * in its recoil, its drain, a Foul Play on it or its confusion self-hit - or
   * null. Such a change says which values of that stat go with which key.
   */
  const tiedStat = (rec, change) => (change.table && change.via && change.via.rec === rec && !change.via.dim ? change.via.stat : null);

  function tieFlat(rec, stat, ks, vals, n) {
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
      for (let i = 0; i < n; i++) {
        const k = ks[i];
        const [lo, hi] = wordsOf(vals[i]);
        t[2 * k] = lo;
        t[2 * k + 1] = hi;
      }
      rec.tieVer = (rec.tieVer || 0) + 1;
      return true;
    }
    let changed = false;
    for (let i = 0; i < n; i++) {
      const k = ks[i];
      const [lo, hi] = wordsOf(vals[i]);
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

  function apply(rec, change, token, survived = false) {
    if (traceable && !change._fromSourceOk) {
      // Key-specific rows and closures other than reconstructed totals need
      // their original pass. Source gates are rebuilt from their hit's tags.
      if (change.byKey || change.perKey || change.pair || change.backMasks || change.maker
        || change.allowDims || change.allowGrid || change.subTrack
        || ((change.after || change.allowedTags) && !change._traceTotal)
        || (change.sourceStates && (change.extras || []).some(ex => ex.owner === rec.id && FLAT.includes(ex.stat)))) {
        noTrace();
      } else {
        const stepIdx = traceSteps.length;
        change._traceStepIdx = stepIdx;
        const victimStepIdx = change.victim ? (change.victim._traceStepIdx ?? -1) : -1;
        if (change.dealtOf && victimStepIdx < 0) noTrace();
        else {
          let totalInfo = null;
          if (change._traceTotal) {
            const tt = change._traceTotal;
            const hitStepIdxs = tt.hits.map(h => h._traceStepIdx ?? -1);
            const spanFirstStepIdx = tt.spanFirstChange ? (tt.spanFirstChange._traceStepIdx ?? -1) : -1;
            if (hitStepIdxs.some(i => i < 0) || (tt.spanFirstChange && spanFirstStepIdx < 0)) noTrace();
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
    const touch = (r) => { if (noted && r && !befores.has(r)) befores.set(r, measure(r)); };
    touch(rec);
    if (token !== null && change.via) touch(change.via.rec);
    if (token !== null && change.sourceStates) {
      touch(change.dealtBy);
      for (const ex of change.extras || []) touch(byId.get(ex.owner));
    }
    let next = new Map();
    const supported = change.via ? new Uint8Array(SPAN) : null;
    const dealt = change.dealtBy && token !== null && !change.noDealt ? new Map() : null;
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
    // The table was read when the hit was, with the values and HPs its
    // attacker could have then; by the line that shows it, other hits may have
    // ruled some out, and an outcome only those could give is no outcome. A
    // trace replay reads it so (`applyStep`), and the two must agree.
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
    const fastDecode = !!(change.table && !dealtOk && !survived && !tied && !tExtraStat
      && !sourceOk && !passed && !siLive && !change.perKey);
    const fastSourceDecode = !fastDecode && !!(change.table && !dealtOk && !survived && !tExtraStat && !change.perKey);
    const evalDone = (g, h, M, allow, k) => {
      let res = change.perKey ? null : done.get(g);
      if (!res) {
        res = { hs: [], via: [], pv: null, pvx: null };
        if (change.same) {
          const fits = (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h, k));
          if (fits && (!allow || (h >= allow[0] && h <= allow[1]))) res.hs.push(h);
        } else if (change.band) {
          let lo = change.band === 'up' ? h : 0;
          let hi = change.band === 'down' ? h : M;
          if (allow) { lo = Math.max(lo, allow[0]); hi = Math.min(hi, allow[1]); }
          for (let x = lo; x <= hi; x++) res.hs.push(x);
        } else if (fastDecode) {
          if (!change._sharedRows) change._sharedRows = new Map();
          let row = change._sharedRows.get(g);
          if (!row) {
            row = decodeRowCached(change.table.get(g));
            change._sharedRows.set(g, row);
          }
          const { h2s, vLo, vHi } = row;
          const aLo = allow ? allow[0] : 0;
          const aHi = allow ? allow[1] : HP_BITS;
          let sLo = 0;
          let sHi = 0;
          const hs = [];
          for (let j = 0; j < h2s.length; j++) {
            const h2 = h2s[j];
            if (h2 < aLo || h2 > aHi) continue;
            const lo = vLo[j] & viaLo;
            const hi = vHi[j] & viaHi;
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
        } else if (fastSourceDecode) {
          const sr = decodeSourceRowCached(change.table.get(g));
          const { sis: srSis, siOff, h2s, vLo, vHi } = sr;
          if (srSis.length) {
            const aLo = allow ? allow[0] : 0;
            const aHi = allow ? allow[1] : HP_BITS;
            const hs = [];
            let sLo = 0;
            let sHi = 0;
            const pLo = tied ? [] : null;
            const pHi = tied ? [] : null;
            if (++hStamp >= 0xffffffff) { hpStamp.fill(0); hStamp = 1; }
            for (let qi = 0; qi < srSis.length; qi++) {
              const si = srSis[qi];
              if (siLive && !siLive[si]) continue;
              const tagBase = passed ? si * SPAN : 0;
              let siHit = false;
              let stLo = 0;
              let stHi = 0;
              for (let p = siOff[qi], end = siOff[qi + 1]; p < end; p++) {
                const h2 = h2s[p];
                if (h2 < aLo || h2 > aHi) continue;
                const lo = vLo[p] & viaLo;
                const hi = vHi[p] & viaHi;
                if (!(lo | hi)) continue;
                siHit = true;
                stLo |= lo;
                stHi |= hi;
                sLo |= lo;
                sHi |= hi;
                let slot;
                if (hpStamp[h2] !== hStamp) {
                  hpStamp[h2] = hStamp;
                  slot = hs.length;
                  hpSlot[h2] = slot;
                  hs.push(h2);
                  if (pLo) { pLo.push(lo); pHi.push(hi); }
                } else if (pLo) {
                  slot = hpSlot[h2];
                  pLo[slot] |= lo;
                  pHi[slot] |= hi;
                }
                if (passed || dealtByV) {
                  const d = h - h2;
                  let b = lo;
                  while (b) {
                    const bit = b & -b;
                    const v = 31 - Math.clz32(bit);
                    if (passed) passed.add(tagBase + v);
                    if (dealtByV) {
                      let s = dealtByV[v];
                      if (!s) s = dealtByV[v] = new Set();
                      s.add(d);
                    }
                    b ^= bit;
                  }
                  if (hi) {
                    if (passed) passed.add(tagBase + 32);
                    if (dealtByV) {
                      let s = dealtByV[32];
                      if (!s) s = dealtByV[32] = new Set();
                      s.add(d);
                    }
                  }
                }
              }
              if (siHit) {
                if (sourceOk) sourceOk[si] = 1;
                if (sourceTiedLo) {
                  sourceTiedLo[si] |= stLo;
                  sourceTiedHi[si] |= stHi;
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
            if (pLo) {
              const pv = [];
              for (let j = 0; j < hs.length; j++) {
                const h2 = hs[j];
                let lo = pLo[j];
                while (lo) {
                  const bit = lo & -lo;
                  pv.push(h2, 31 - Math.clz32(bit));
                  lo ^= bit;
                }
                if (pHi[j]) pv.push(h2, 32);
              }
              res.pv = pv;
            }
          }
        } else {
          const pairs = change.table.get(g);
          if (pairs && pairs.length) {
            const amounts = dealtOk ? change.dealtOf.get(g) : null;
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
              if (amounts) dealtOk.add(v * HP_BITS + amounts[j]);
              if (sourceOk && !pvx) sourceOk[si] = 1;
              if (sourceTiedLo && !pvx) {
                if (v < 32) sourceTiedLo[si] |= (1 << v);
                else sourceTiedHi[si] = 1;
              }
              if (passed) passed.add(tag);
              if (hpStamp[h2] !== hStamp) { hpStamp[h2] = hStamp; hs.push(h2); }
              if (v < 32) sLo |= (1 << v); else sHi = 1;
              if (pvx) pvx.push(h2, v, si);
              else if (pv) pv.push(h2, v);
              if (dealtByV) {
                let s = dealtByV[v];
                if (!s) s = dealtByV[v] = new Set();
                s.add(h - h2);
              }
            }
            res.hs = hs;
            if (supported) {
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
    if (dealtOk) {
      shrinkDealtOk(change.victim, dealtOk);
      narrowDealt(change.hurt, change.victim, change.victim.dealtOk, change);
    }
    rec.history.push({ change, token, survived, pre: rec.chain, seq: seq++ });
    rec.chain = next;
    if (change.dealtBy && change.dealtBy !== rec && !change.dealtBy.kn.known) rec.damagedBy.add(change.dealtBy.id);
    if (change.via?.rec && change.via.rec !== rec && !change.via.rec.kn.known) rec.damagedBy.add(change.via.rec.id);
    if (dealtByV) {
      for (let v = 0; v < SPAN; v++) if (dealtByV[v]) dealt.set(v, dealtByV[v]);
      const S = change.dealtBy;
      S.lastDealt = { move: change.move, off: change.off, hitsOn: change.hitsOn, byA: dealt, change, victim: rec, turn: change.turn };
      change.dealtEntry = S.lastDealt;
      if (S.dealtHitsMove !== change.move) { S.dealtHitsMove = change.move; S.dealtHits = []; }
      S.dealtHits.push(S.lastDealt);
    }
    if (supported && token !== null) narrowVia(change.via, supported);
    if (change.natureAxis && token !== null && !survived) readNatureAxis(rec, change.natureAxis, token);
    // The victim's display also says which HP the attacker could have been on,
    // and which values the extra candidates could have, when the hit depended
    // on them.
    if (sourceOk) {
      const S = change.dealtBy;
      const states = [];
      for (let si = 0; si < sourceOk.length; si++) if (sourceOk[si]) states.push(...membersOf(si));
      const allowSet = change.sourceStates[0][0] === null ? null : new Set(states.map(([M, h]) => M * HP_BITS + h));
      const exList = (change.extras || []).map((ex, m) => ({
        rec: byId.get(ex.owner), stat: ex.stat, dim: !FLAT.includes(ex.stat), col: 2 + m,
      }));
      const sDimEx = exList.find(ex => ex.rec === S && ex.dim) || null;
      const sAllowDims = sDimEx ? { dim: sDimEx.stat, values: new Set(states.map(s => s[sDimEx.col])) } : null;
      const narrow = (R, c) => {
        if (R.pending.length) noTrace();
        for (const p of R.pending.splice(0)) apply(R, p, null);
        if (!R.chain) initChain(R);
        touch(R);
        const gate = { same: true, ...c, what: change.what, turn: change.turn, _fromSourceOk: true };
        apply(R, gate, null);
        return gate;
      };
      if (allowSet || sDimEx) {
        const gate = narrow(S, { allowSet, allowDims: sAllowDims });
        if (allowSet) change.sourceGate = gate;
      }
      if (sourceTiedLo && S.chain && (allowSet || exList.some(ex => ex.rec === S))) {
        applySourceTiedBits(S, change.via.stat, sourceTiedLo, sourceTiedHi, membersOf, allowSet, sDimEx, exList, true);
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
        if (had) for (let i = 0; i < had.length; i++) had[i] &= m[i];
        else R.ties[name] = m;
        R.tieVer = (R.tieVer || 0) + 1;
      }
      for (const ex of exList) {
        if (ex.dim && ex.rec !== S) {
          narrow(ex.rec, { allowDims: { dim: ex.stat, values: new Set(states.map(s => s[ex.col])) } });
        } else if (!ex.dim) {
          touch(ex.rec);
          const ok = new Uint8Array(SPAN);
          for (const s of states) ok[s[ex.col]] = 1;
          narrowVia({ rec: ex.rec, stat: ex.stat }, ok);
        }
      }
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
    const before = record ? measure(V) : null;
    if (entry.pre instanceof KeyChain && entry.pre.groups && V.chain instanceof KeyChain && V.chain.groups
      && !vChange.byKey
      && V.chain.groups.every(g => g.parent && g.parentChainId === entry.pre.id && (!vChange.dim || g[vChange.dim] >= 0))) {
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
          for (let hi = 0; hi < hs.length; hi++) {
            const h = hs[hi];
            const g = gk * HP_BITS + h;
            const fatal = entry.survived ? vChange.lethal?.get(g) : null;
            const pairs = vChange.table.get(g) || [];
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
      if (!record) return;
      const cut = cutOf(V, before);
      if (cut) events.push({ turn: by.turn ?? battle.turn, what: by.what, cuts: [cut] });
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
    if (!record) return;
    const cut = cutOf(V, before);
    if (cut) events.push({ turn: by.turn ?? battle.turn, what: by.what, cuts: [cut] });
  }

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

  /**
   * Whose HP a printed line shows: the Pokemon in that slot, which is the one
   * the line names or, under Illusion, the one disguised as it.
   */
  function recOf(line, at) {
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
    noTrace();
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
    if (track) track.dims.add(hit.def);
    const byKey = priorRem !== null;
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
            for (const [r, value] of row.entries()) {
              const x = subDmgOf(value);
              if ((x !== null && x >= thresh) !== broke) continue;
              tags.push(a + SPAN * si);
              rs.push(r + rOff);
              ds.push(x ?? 0);
              if (x !== null) xs.add(x);
              else hasNull = true;
            }
          }
        }
        got = { tags, rs: Uint8Array.from(rs), ds: Uint16Array.from(ds), xs: [...xs], hasNull };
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
          table.set(g, Int32Array.from(got.tags, tag => tag * HP_BITS + h));
          rolls.set(g, got.rs);
          subDealt.set(g, got.ds);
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

  /**
   * Run `Damage` dry at the scaffold's own stats for a hit read ahead of the
   * cutoff, with every random chance in it failing so Focus Band stays silent
   * when no survival line was shown.
   */
  function cutoffDamageEvent(pokemon, source, effect, x, items, before) {
    return guarded(() => {
      const undo = patchAll([{ pokemon, hp: before }]);
      try {
        restoreItems(items);
        const { value, thrown } = withDice(st, () => withRoll(0, () => battle.runEvent('Damage', pokemon, source, effect, x, true)));
        const failDraws = thrown.map(d => ({ from: d.from, to: d.to, value: d.to === -1 ? d.from - 1 : d.to - 1 }));
        if (!failDraws.length) return { value, failDraws };
        restoreItems(items);
        pokemon.hp = before;
        return { value: withRoll(0, () => battle.runEvent('Damage', pokemon, source, effect, x, true), failDraws), failDraws };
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
  function sync() {
    if (state.dry || state.hold) return;
    while (!state.ended && viewPos < view.length && view[viewPos].at < battle.log.length) {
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

  // The damage and residual readers only know how to vary the inputs
  // they enumerate. Any other unresolved stat, HP or set read aborts
  // the question. Snapshotting the battle itself reads every field.
  function watchTraining(undo, uncertain, readStat, ownHP = null) {
    const watch = (obj, prop, fn) => {
      const restore = watchProp(obj, prop, () => { if (calculating) fn(); });
      if (restore) undo.push(restore);
    };
    const random = battle.prng.random;
    undo.push(override(battle.prng, 'random', function (from, to) {
      if (calculating && (ownHP || !(from === ROLLS && to === undefined))) uncertain();
      return random.call(this, from, to);
    }));
    for (const rec of recs) {
      const p = rec.pokemon;
      if (p !== ownHP && (!rec.kn.known || !rec.exact)) {
        for (const k of ['hp', 'maxhp', 'baseMaxhp']) watch(p, k, () => { if (!livenessDepth) uncertain(); });
      }
      if (rec.kn.known) continue;
      for (const k of ['ivs', 'evs', 'nature', 'moves', 'happiness', 'hpType']) watch(p.set, k, uncertain);
      for (const k of ['hpType', 'hpPower', 'moveSlots', 'baseMoveSlots']) watch(p, k, uncertain);
      for (const stat of Object.keys(p.storedStats)) watch(p.storedStats, stat, () => readStat(rec, stat));
    }
  }

  // The main-series reader consumes the very same simulator rows as the
  // Stat Point reader. Watch stored stats directly, including reads from
  // callbacks. Each participant can supply one unknown stored stat.
  // Any further dependency leaves the entire question unanswered.
  function trainingRows(hit) {
    const { source, target, move, clone, draws, real } = hit;
    const faces = draws.filter(d => d.from === ROLLS && d.to === -1);
    if (faces.length !== 1 || faces[0].i !== hit.rollAt || liveSlots().length || hit.blockedBySub || source === target ||
        move.isZ || move.isMax || move.multihit || move.noFaint || move.spreadHit ||
        move.basePowerCallback || move.damageCallback || move.damage || move.ohko ||
        move.onModifyMove || move.onModifyType || move.onBasePower || move.onDamage ||
        battle.findEventHandlers(target, 'Damage', source).length) return;
    const undo = [];
    let dependent = false;
    const readers = new Map();
    let fixed = false;
    const uncertain = () => { dependent = true; };
    try {
      watchTraining(undo, uncertain, (rec, stat) => {
        if (!fixed && !readers.has(rec)) readers.set(rec, stat);
        if (readers.get(rec) !== stat) uncertain();
      });
      clone.willCrit = hit.crit;
      hit.hitData = carriedHitData(move, target);
      const check = dryRow(hit, [], new Map());
      if (dependent || !readers.size || check[faces[0].value] !== real) return;
      fixed = true;
      const inputs = Array.from(readers, ([rec, stat]) => ({ rec, stat }));
      if (inputs.some(({ rec }) => rec.pokemon !== source && rec.pokemon !== target)) return;
      return training.damage(hit, inputs, values => {
        const patches = inputs.map(({ rec, stat }, i) => ({ pokemon: rec.pokemon, stats: { [stat]: values[i] } }));
        const row = dryRow(hit, patches, new Map());
        return dependent ? null : row;
      });
    } finally { for (const restore of undo.reverse()) restore(); }
  }

  // The ordinal of the draw a real hit's damage roll took, so the roll an
  // evidence path chose for it can be written back as a pin.
  let rollDraws = null;
  let subCall = null;
  let unprovedAt = Infinity;
  const origRandomizer = battle.randomizer;
  battle.randomizer = function (base) {
    if (rollDraws && !st.dry) rollDraws.push(st.draws);
    return origRandomizer.call(this, base);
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
        source, target, move, clone, crit, real, items: pre, getDamage: origGetDamage, draws: thrown, blockedBySub,
        rollAt: draws.length === 1 ? draws[0] : null,
      });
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
            return withDice(st, () => withRoll(0, () => origGetDamage.call(actions, source, target, c, true)));
          } finally {
            undo();
          }
        }), null);
        if (typeof probe?.value === 'number' && probe.thrown.every(d => d.from === ROLLS && d.to === -1)) {
          hit = independent(() => analyseHit(source, target, move, clone, false, probe.value, pre, origGetDamage, probe.thrown, hpBefore, blockedBySub),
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

  const origSpread = battle.spreadDamage;
  battle.spreadDamage = function (damage, targetArray, source, effect, instafaint) {
    if (training && !state.dry && targetArray?.length === 1) {
      const target = targetArray[0];
      const hit = pendingHits.get(target);
      if (hit && hit.source === source && hit.move === effect && hit.real === damage[0]) {
        pendingHits.delete(target);
        const apply = independent(() => trainingRows(hit), null);
        const before = target.hp;
        const start = battle.log.length;
        const result = origSpread.call(this, damage, targetArray, source, effect, instafaint);
        if (apply && result[0] === hit.real && before - target.hp === hit.real && target.hp > 0) {
          apply(start, battle.log.length);
        }
        return result;
      }
    }
    if (!state.dry && !state.ended && targetArray) {
      if (prepLooked) prepLooked.spreads++;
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
    const resolve = battle.resolvePriority;
    battle.resolvePriority = function (h, callbackName) {
      const handler = resolve.call(this, h, callbackName);
      const { effect, effectHolder: p, callback } = handler;
      if (state.dry || state.ended || callbackName !== 'onResidual' || typeof callback !== 'function' ||
          !['Item', 'Ability'].includes(effect?.effectType) || !byPokemon.has(p)) return handler;
      const rec = byPokemon.get(p);
      handler.callback = function (...args) {
        const run = () => callback.apply(this, args);
        if (state.dry || state.ended || p !== args[0] ||
            liveSlots().some(s => s.rec === rec && s.kind === effect.effectType.toLowerCase())) return run();
        const undo = [];
        let dependent = false;
        const uncertain = () => { dependent = true; };
        const start = battle.log.length;
        const single = () => channelView(battle.log.slice(start), channel).length === 1;
        const ask = (max, hp) => {
          if (!undo.length) watchTraining(undo, uncertain, uncertain, p);
          return guarded(() => {
            p.baseMaxhp = p.maxhp = max;
            p.hp = hp;
            calculating++;
            try { run(); } finally { calculating--; }
            if (dependent || p.maxhp !== max || p.baseMaxhp !== max || !single()) return null;
            return p.hp;
          });
        };
        let apply;
        try {
          apply = independent(() => training.residual(rec, effect, ask), null);
        } finally { for (const restore of undo.reverse()) restore(); }
        const out = run();
        if (apply && single()) apply();
        return out;
      };
      return handler;
    };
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
        sub: { ...sub, broke: sub.target.volatiles.substitute !== sub.sub || sub.sub.hp <= 0 },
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
    types: p.types.slice(), formeRegression: p.formeRegression, ability: p.ability,
  });
  const restoreForme = (p, f) => {
    p.species = f.species;
    p.baseSpecies = f.baseSpecies;
    p.details = f.details;
    p.types = f.types.slice();
    p.formeRegression = f.formeRegression;
    p.ability = f.ability;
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
      const ctx = { effect: probed.effect, source: pokemon, items: pre, dice: dmg.failDraws, lines: null, before: beforeHp, shown: !surv && !dmg.failDraws.length ? [] : null };
      return moveChange(rec, hit, dmg.value, ctx);
    }, null)) || band('down', hit.what);
    change.turn = battle.turn;
    change.logAt = battle.log.length;
    changeOrdinal++;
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
  const maxHpHandlers = new Map();
  const checksMaxHp = (fn) => {
    if (!maxHpHandlers.has(fn)) maxHpHandlers.set(fn, MAXHP_CHECK.test(String(fn)));
    return maxHpHandlers.get(fn);
  };
  let thresholdChecks = 0;
  function runThresholdGate(tag, target, name, hasOrig, needStep, runDry, runReal, source = null) {
    const rec = target && typeof target === 'object' ? byPokemon.get(target) : null;
    if (!rec || rec.exact || !rec.moved || rec.thresholdMarks?.[tag] === rec.moved) return runReal();
    sync();
    if (state.ended || awaited || critAwait || !rec.chain) return runReal();
    if (liveSlots().some(slot => slot.rec === rec && slot.kind === 'ability')) return runReal();
    for (const c of rec.pending.splice(0)) apply(rec, c, null);
    const steps = hasOrig ? rec.history.slice(rec.actionStep ?? 0).filter(e => !e.change.same) : null;
    if (needStep && !steps.length) return runReal();
    (rec.thresholdMarks ||= {})[tag] = rec.moved;
    const ord = thresholdChecks++;
    const probe = (M, orig, h) => independent(() => guarded(() => {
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
    // Whether the handler fires is asked of it, dry, at each candidate's own
    // max HP and HP, and the HP it entered the step on: these handlers are
    // thresholds today, but a search that assumed so would remove spreads the
    // day one is not. A max HP at which the handler does not run, or runs the
    // same at no HP and at full HP, says nothing.
    const asked = new Map();
    const fires = (M, orig, h) => {
      const key = `${M}|${orig}|${h}`;
      if (!asked.has(key)) {
        const lines = probe(M, orig, h);
        asked.set(key, lines ? lines.length > 0 : null);
      }
      return asked.get(key);
    };
    const modelled = new Map();
    let sampleLine = null;
    for (const k of rec.chain.keys()) {
      const M = maxHp(rec, KEY_HP[k]);
      if (modelled.has(M)) continue;
      const p1 = probe(M, M, 1);
      const pM = probe(M, M, M);
      const p0 = probe(M, M, 0);
      modelled.set(M, !!p1 && !!pM && !!p0 && (hasOrig ? p1.length > 0 : (p1.length > 0) !== (pM.length > 0)));
      sampleLine ||= p1?.[0] || pM?.[0] || null;
    }
    // The HP each candidate entered the step on, where one step's values say
    // it; over several hits of one single-target multi-hit move with nothing
    // else moving the target's HP in between, `lostSince` gives the entry HP.
    const origsOf = new Map();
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
      for (const k of rec.chain.keys()) {
        const preMap = steps.length === 1 ? steps[0].pre : multiPre;
        const values = preMap ? [...new Set(preMap.get(k) || [])] : [];
        origsOf.set(k, values.length ? values : null);
      }
    }
    // Every candidate is asked before the handler runs for real.
    for (const [k, hs] of rec.chain) {
      const M = maxHp(rec, KEY_HP[k]);
      if (!modelled.get(M)) continue;
      const origs = hasOrig ? origsOf.get(k) : [M];
      for (const h of origs ? hs : []) for (const orig of origs) fires(M, orig, h);
    }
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
    const perKey = hasOrig && [...origsOf.values()].some(Boolean);
    const gate = {
      same: true,
      gate: true,
      final: true,
      perKey,
      turn: battle.turn,
      what: `${name} ${replayFired ? 'fired' : 'did not fire'} on ${named(rec)}`,
      allow(M, h, k) {
        if (!modelled.get(M)) return true;
        const origs = hasOrig ? origsOf.get(k) : [M];
        if (!origs) return true;
        return origs.some((orig) => {
          const f = asked.get(`${M}|${orig}|${h}`);
          return f === undefined || f === null || f === replayFired;
        });
      },
    };
    apply(rec, gate, null);
    if (atCutThr) state.ended = true;
    return out;
  }

  const healCallHandlers = new Map();
  const callsHeal = (fn) => {
    if (!healCallHandlers.has(fn)) healCallHandlers.set(fn, /\bheal\s*\(/.test(String(fn)));
    return healCallHandlers.get(fn);
  };
  const statReadHandlers = new Map();
  const readsStats = (fn) => {
    if (!statReadHandlers.has(fn)) statReadHandlers.set(fn, /\b(getStat|calculateStat)\b/.test(String(fn)));
    return statReadHandlers.get(fn);
  };
  let residualHealOrdinal = 0;
  let statStartOrdinal = 0;
  function runResidualHealGate(effect, fn, args, runFramed) {
    const target = args[0];
    const rec = target && typeof target === 'object' ? byPokemon.get(target) : null;
    if (!rec || rec.exact || !rec.chain || !target.hp || state.dry || state.ended) return runFramed();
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
    const ord = residualHealOrdinal++;
    const probe = independent(() => memo(`resheal|${ord}|${rec.id}|${M0}${passKey}`, () => {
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
    let wantFull = null;
    let atCut = false;
    if (!printed) {
      const next = view.find(e => e.at >= from);
      if (prefix.cutoffAt === Infinity) wantFull = true;
      else if (next && next.at < prefix.cutoffAt && (!replayRest.some(l => sameButHp(probe.sampleLine, l))
        || view.some(e => e.at >= from && e.at < prefix.cutoffAt && /^\|(upkeep|turn|move|switch|drag|cant)(\||$)/.test(e.line)))) {
        wantFull = true;
      } else if ((!next || next.at === prefix.cutoffAt) && prefix.observedLine && sameButHp(probe.sampleLine, prefix.observedLine)) {
        wantFull = false;
        atCut = true;
      }
    } else {
      const printedLine = battleLines([printed.line])[0];
      if (prefix.observedLine && !/^\|(win|tie|-message)\|/.test(prefix.observedLine)
        && printedLine && !replayRest.some(l => sameButHp(printedLine, l))) {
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
        const reads = [];
        const from = battle.log.length;
        const draws = st.draws;
        const unwatch = watchStats(reads);
        let out;
        try { out = runFramed(); } finally { unwatch(); }
        if (!state.ended && reads.length && st.draws === draws) {
          const ord = statStartOrdinal++;
          independent(() => readStatStart(ord, effect, effectHolder, reads, from, effect.onSwitchIn ? 'SwitchIn' : 'Start'), null);
        }
        return out;
      }
      if (secondaryHp) {
        const [target, source, move] = args;
        if (target === effectHolder && source && source !== effectHolder && effectHolder.hp && move?.totalDamage
          && !move.smartTarget && (move.multihit || effectHolder.attackedBy?.at(-1)?.damage > 0)) {
          return runThresholdGate('AfterMoveSecondary', effectHolder, effect.name, true, true, (_M, orig, cur) => {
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
        return runThresholdGate('Residual', effectHolder, effect.name, false, false, () => {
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
      if (statStart) {
        const reads = [];
        const from = battle.log.length;
        const draws = st.draws;
        const unwatch = watchStats(reads);
        let out;
        try {
          out = framed({ kind: 'event', effect, holder: target, args, fn }, () => fn.apply(this, args));
        } finally {
          unwatch();
        }
        if (!state.ended && reads.length && st.draws === draws) {
          const ord = statStartOrdinal++;
          independent(() => readStatStart(ord, effect, target, reads, from), null);
        }
        return out;
      }
      return framed({ kind: 'event', effect, holder: target, args, fn }, () => fn.apply(this, args));
    });
  };
  const origRunAction = battle.runAction;
  battle.runAction = function (action) {
    if (state.dry || state.ended) return origRunAction.call(this, action);
    const steps = recs.map(r => r.actionStep);
    for (const r of recs) r.actionStep = r.history.length;
    try {
      return framed({ kind: 'action', effect: null, holder: action.pokemon || null, args: [action], fn: origRunAction },
        () => origRunAction.call(this, action));
    } finally {
      recs.forEach((r, i) => { r.actionStep = steps[i]; });
    }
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
    const held = p.item;
    const from = battle.log.length;
    try {
      battle.singleEvent('Update', p.getItem(), p.itemState, p);
      return p.item !== held ? (shownLines(battle.log.slice(from))[0] || '') : null;
    } finally {
      undo();
    }
  });
  const fireEdge = (rec, M, hint = -1) => {
    if (hint >= 1 && hint < M) {
      const ph = itemProbe(rec, M, hint);
      if (ph !== null) {
        const ph1 = itemProbe(rec, M, hint + 1);
        if (ph1 === null) return { edge: hint, line: ph };
        if (hint + 2 <= M && itemProbe(rec, M, hint + 2) === null) return { edge: hint + 1, line: ph };
        if (itemProbe(rec, M, M) !== null) return { edge: M, line: ph };
        let lo = hint + 1;
        let hi = M;
        while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (itemProbe(rec, M, mid) !== null) lo = mid; else hi = mid; }
        return { edge: lo, line: ph };
      }
      if (hint > 1) {
        const pm = itemProbe(rec, M, hint - 1);
        if (pm !== null) return { edge: hint - 1, line: pm };
      }
      const p1 = itemProbe(rec, M, 1);
      if (p1 === null) return { edge: 0, line: null };
      let lo = 1;
      let hi = hint;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (itemProbe(rec, M, mid) !== null) lo = mid; else hi = mid; }
      return { edge: lo, line: p1 };
    }
    const p1 = itemProbe(rec, M, 1);
    if (p1 === null) return { edge: 0, line: null };
    if (itemProbe(rec, M, M) !== null) return { edge: M, line: p1 };
    let lo = 1;
    let hi = M;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (itemProbe(rec, M, mid) !== null) lo = mid; else hi = mid; }
    return { edge: lo, line: p1 };
  };
  // The dice a real `Damage` event throws - Focus Band's - per Pokemon, for
  // every dry re-run of it to throw alike, and the lines it printed: where in
  // the log, and as the observing channel shows them.
  const damageDice = new Map();
  const damageLines = new Map();
  let itemChecks = 0;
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
    if (!rec || rec.exact || !rec.moved || rec.checked === rec.moved || !target.item || !target.getItem().onUpdate) {
      return origUpdate.call(this, eventid, target, ...rest);
    }
    const itemHidden = liveSlots().some(slot => slot.rec === rec && slot.kind === 'item');
    const hiddenKey = itemHidden ? `${rec.moved}|${target.item}` : null;
    if (itemHidden && rec.checkedHidden === hiddenKey) return origUpdate.call(this, eventid, target, ...rest);
    sync();
    if (state.ended || awaited || critAwait) return origUpdate.call(this, eventid, target, ...rest);
    const ord = itemChecks++;
    // The edge is found between 1 HP and the whole bar. A Pokemon knocked out
    // is on neither side of it: what its item does at no HP is asked as well.
    const probes = independent(() => {
      const edge = new Map();
      const out = new Map();
      let sampleLine = null;
      const ms = new Set();
      if (rec.chain instanceof KeyChain && rec.chain.groups) {
        for (const g of rec.chain.groups) ms.add(maxHp(rec, g.hp));
      } else {
        for (const k of rec.chain ? rec.chain.keys() : rec.knKeys) ms.add(maxHp(rec, KEY_HP[k]));
      }
      const sortedMs = [...ms].sort((a, b) => a - b);
      let hint = -1;
      const prevRowRun = rowRun;
      rowRun = { restore: null };
      try {
        for (const M of sortedMs) {
          const found = memo(`edge|${ord}|${rec.id}|${M}`, () => fireEdge(rec, M, hint));
          edge.set(M, found.edge);
          hint = found.edge;
          sampleLine ||= found.line;
          out.set(M, memo(`edge0|${ord}|${rec.id}|${M}`, () => itemProbe(rec, M, 0) !== null));
        }
      } finally {
        rowRun = prevRowRun;
      }
      return { edge, out, sampleLine };
    }, null);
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
    const held = target.item;
    const from = battle.log.length;
    try {
      return origUpdate.call(this, eventid, target, ...rest);
    } finally {
      const entry = { rec, gate, name, ate: target.item !== held, from, to: battle.log.length, sampleLine };
      if (updateBatch) updateBatch.push(entry);
      else settleUpdateGate(entry, battle.log.length);
    }
  };
  const origExit = battle.runEvent;
  battle.runEvent = function (eventid, target, source, sourceEffect, originalHp, ...rest) {
    const ability = eventid === 'EmergencyExit' && !state.dry && !state.ended && target && typeof target === 'object' ? target.getAbility() : null;
    if (!ability?.onEmergencyExit) return origExit.call(this, eventid, target, source, sourceEffect, originalHp, ...rest);
    return runThresholdGate('EmergencyExit', target, ability.name, true, false, (_M, orig) => {
      origExit.call(battle, 'EmergencyExit', target, source, sourceEffect, orig, ...rest);
    }, () => origExit.call(this, eventid, target, source, sourceEffect, originalHp, ...rest), source);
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
    noTrace();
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
    if (effect.id === 'strengthsap' && T && S && !T.kn.known) {
      if (T.unpinned) T.needsNaturePass = true;
    }
    if (effect.id === 'strengthsap' && T && S && !T.kn.known && !T.unpinned) {
      const ord = sapCount++;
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
  const MOVABLE = ['atk', 'def', 'spa', 'spd', 'spe'];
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
    const asked = independent(() => memo(`writes|${ord}${passKey}`, () => askWrites(involved, run)), null);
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
        if (values[k][fullEvs(owner.pokemon.set.evs).hp] === after[k]) tag = { owner, stat: 'hp', start: after[k], at: v => values[k][v] };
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
      asked = independent(() => memo(`stored|${ord}${passKey}`, () => askStored(involved, effectState, runOn)), UNRESOLVED_DRY);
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

  function readCategory(ord, move, copy, user, foe, reads, want) {
    noTrace();
    const what = `${named(byPokemon.get(user))}'s ${move.name}`;
    const groups = [];
    for (const [q, s] of reads) {
      const rec = byPokemon.get(q);
      const dep = rec && depOf(rec, s);
      if (!dep) {
        note(what, 'its category read a stat no candidate value says, so it was not read');
        return;
      }
      if (!dep.owner && !dep.deps) continue;
      if (dep.deps || dep.owner !== rec || dep.stat !== s || !(FLAT.includes(s) || KEY_DIM[s])) {
        note(what, 'its category read a stat that does not stand on its own Pokemon\'s Stat Points, so it was not read');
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
        note(what, 'its category read flat and key stats of one Pokemon together, so it was not read');
        return;
      }
      g.stats.sort((a, b) => (g.flat ? FLAT.indexOf(a) - FLAT.indexOf(b) : a.localeCompare(b)));
      const tuples = new Map();
      if (g.flat) {
        const lists = g.stats.map(s => aliveOf(g.rec.flat[s]));
        for (const x of lists[0]) {
          if (lists.length === 1) tuples.set(`${x}`, [x]);
          else for (const y of lists[1]) tuples.set(`${x},${y}`, [x, y]);
        }
      } else {
        for (const k of g.rec.chain ? g.rec.chain.keys() : g.rec.knKeys) {
          const t = g.stats.map(s => KEY_DIM[s][k]);
          tuples.set(t.join(','), t);
        }
      }
      g.tuples = [...tuples.values()];
      g.own = g.stats.map(s => fullEvs(g.rec.pokemon.set.evs)[s]);
      count *= g.tuples.length;
    }
    if (count > CATEGORY_CAP) {
      note(what, `its category depends on ${count} combinations of Stat Points, more than are run, so it was not read`);
      return;
    }
    // 0 Physical, 1 Special, 2 either (a die was thrown), 3 anything else.
    const pickFor = statPatches => memo(`cat|${ord}|${statPatches.flatMap(p => Object.values(p.stats)).join(',')}`, () => guarded(() => {
      const undo = patchAll(statPatches);
      let thrown = false;
      const chance = battle.randomChance;
      const random = battle.random;
      const offChance = override(battle, 'randomChance', function (...a) { thrown = true; return chance.apply(this, a); });
      const offRandom = override(battle, 'random', function (...a) { thrown = true; return random.apply(this, a); });
      const c = cloneMove(copy);
      try {
        moveSingle.call(battle, 'ModifyMove', c, null, user, foe, c, c);
      } finally {
        offRandom();
        offChance();
        undo();
      }
      return thrown ? 2 : CATEGORIES.includes(c.category) ? CATEGORIES.indexOf(c.category) : 3;
    }));
    const pick = (values) => {
      let i = 0;
      return pickFor(groups.map(g => ({
        pokemon: g.rec.pokemon,
        stats: Object.fromEntries(g.stats.map(s => [s, depOf(g.rec, s).at(values[i++])])),
      })));
    };
    const own = pickFor(groups.map(g => ({
      pokemon: g.rec.pokemon,
      stats: Object.fromEntries(g.stats.map(s => [s, ownAt(depOf(g.rec, s))])),
    })));
    if (own !== 2 && own !== CATEGORIES.indexOf(move.category)) {
      note(what, 'running its category again at its own Stat Points did not pick the one the real run did, so it was not read');
      return;
    }
    const keep = groups.map(g => new Uint8Array(g.tuples.length));
    const walk = (i, at, values) => {
      if (i === groups.length) {
        const code = pick(values);
        if (code === want || code === 2) at.forEach((t, j) => { keep[j][t] = 1; });
        return;
      }
      for (let t = 0; t < groups[i].tuples.length; t++) walk(i + 1, [...at, t], [...values, ...groups[i].tuples[t]]);
    };
    walk(0, [], []);
    sync();
    const turn = battle.turn;
    const said = `${what} was ${CATEGORIES[want]}`;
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
        if (had) for (let i = 0; i < had.length; i++) had[i] &= m[i];
        else rec.ties[name] = m;
        rec.tieVer = (rec.tieVer || 0) + 1;
      }
      const cut = record ? cutOf(rec, before) : null;
      if (cut) events.push({ turn, what: said, cuts: [cut] });
    }
  }

  function readStatStart(ord, effect, holder, reads, from, eventName = 'Start') {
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
    const groups = [];
    for (const [q, rawStat] of reads) {
      const s = roomStat(rawStat);
      const rec = byPokemon.get(q);
      if (!rec || couldBeDisguised(q)) return;
      if (rec.kn.known) continue;
      if (rec.unpinned) { rec.needsNaturePass = true; return; }
      const dep = depOf(rec, s);
      if (!dep) return;
      if (!dep.owner && !dep.deps) continue;
      if (dep.deps || dep.owner !== rec || dep.stat !== s || !(FLAT.includes(s) || KEY_DIM[s])) return;
      let g = groups.find(x => x.rec === rec);
      if (!g) groups.push(g = { rec, stats: [] });
      if (!g.stats.includes(s)) g.stats.push(s);
    }
    if (!groups.length) return;
    let count = 1;
    for (const g of groups) {
      g.flat = g.stats.every(s => FLAT.includes(s));
      if (g.flat ? g.stats.length > 2 : !g.stats.every(s => KEY_DIM[s])) return;
      g.stats.sort((a, b) => (g.flat ? FLAT.indexOf(a) - FLAT.indexOf(b) : a.localeCompare(b)));
      const tuples = new Map();
      if (g.flat) {
        const lists = g.stats.map(s => aliveOf(g.rec.flat[s]));
        for (const x of lists[0]) {
          if (lists.length === 1) tuples.set(`${x}`, [x]);
          else for (const y of lists[1]) tuples.set(`${x},${y}`, [x, y]);
        }
      } else {
        for (const k of g.rec.chain ? g.rec.chain.keys() : g.rec.knKeys) {
          const t = g.stats.map(s => KEY_DIM[s][k]);
          tuples.set(t.join(','), t);
        }
      }
      g.tuples = [...tuples.values()];
      count *= g.tuples.length;
    }
    if (count > CATEGORY_CAP) return;
    const realSig = realLines.join('\n');
    const sigFor = statPatches => memo(`sstart|${ord}|${statPatches.map(p => `${byPokemon.get(p.pokemon)?.id}:${Object.entries(p.stats).map(([k, v]) => `${k}=${v}`).join(',')}`).join(';')}${passKey}`, () => guarded(() => {
      const undo = patchAll(statPatches);
      let thrown = false;
      const chance = battle.randomChance;
      const random = battle.random;
      const offChance = override(battle, 'randomChance', function (...a) { thrown = true; return chance.apply(this, a); });
      const offRandom = override(battle, 'random', function (...a) { thrown = true; return random.apply(this, a); });
      const at = battle.log.length;
      try {
        origSingleEvent.call(battle, eventName, effect, { ...holder.abilityState }, holder);
        return thrown ? null : battleLines(shownLines(battle.log.slice(at))).join('\n');
      } finally {
        offRandom();
        offChance();
        undo();
      }
    }));
    const own = sigFor(groups.map(g => ({
      pokemon: g.rec.pokemon,
      stats: Object.fromEntries(g.stats.map(s => [s, ownAt(depOf(g.rec, s))])),
    })));
    if (own === null || own !== realSig) return;
    noTrace();
    const keep = groups.map(g => new Uint8Array(g.tuples.length));
    const walk = (i, at, values) => {
      if (i === groups.length) {
        let vi = 0;
        const sig = sigFor(groups.map(g => ({
          pokemon: g.rec.pokemon,
          stats: Object.fromEntries(g.stats.map(s => [s, depOf(g.rec, s).at(values[vi++])])),
        })));
        if (sig === null || (atCut ? sig.split('\n')[0] === wantSig : sig === wantSig)) at.forEach((t, j) => { keep[j][t] = 1; });
        return;
      }
      for (let t = 0; t < groups[i].tuples.length; t++) walk(i + 1, [...at, t], [...values, ...groups[i].tuples[t]]);
    };
    walk(0, [], []);
    sync();
    const turn = battle.turn;
    const said = `${what} chose ${wantSig}`;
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
        if (had) for (let i = 0; i < had.length; i++) had[i] &= m[i];
        else rec.ties[name] = m;
        rec.tieVer = (rec.tieVer || 0) + 1;
      }
      const cut = record ? cutOf(rec, before) : null;
      if (cut) events.push({ turn, what: said, cuts: [cut] });
    }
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
    if (rec.unpinned) {
      rec.needsNaturePass = true;
      return eatSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    }
    const candNat = rec.kn.nature;
    if (!candNat) return eatSingle.call(this, eventid, effect, effectState, target, source, ...rest);
    rec.natureReadExact = true;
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
      return { cand, own };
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
    if (wantConf !== null && dryPair.cand.confused !== wantConf) {
      noTrace();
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
  for (const rec of recs) {
    const transformInto = rec.pokemon.transformInto;
    override(rec.pokemon, 'transformInto', function (pokemon, ...rest) {
      const from = byPokemon.get(pokemon);
      if (state.dry || state.ended || !from) return transformInto.call(this, pokemon, ...rest);
      const copied = Object.fromEntries(MOVABLE.map(s => [s, depOf(from, s)]));
      const outer = writes;
      writes = [];
      try {
        return transformInto.call(this, pokemon, ...rest);
      } finally {
        const written = writes;
        writes = outer;
        for (const [r, s] of written) {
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
      sync();
      if (state.ended) return real;
      const what = `${named(rec)}'s highest stat`;
      // Transforming copies the stats before the copied ability starts and
      // asks this, and says what they stand on only once it returns.
      if (this.transformed || MOVABLE.some(s => !plain(rec, s))) {
        note(what, 'a stat no longer stands on its own Stat Points, so it was not read');
        return real;
      }
      if (!bestAhead(rec, battle.log.length)) return real;
      if (rec.unpinned) {
        rec.needsNaturePass = true;
        return real;
      }
      rec.natureReadMask |= 31;
      // Which of two stats wins, for every pair of their values, asked now,
      // while the Pokemon stands as it did for the pick.
      const ord = bestCount++;
      const pairWins = independent(() => memo(`best|${ord}|${rec.id}${passKey}`, () => guarded(() => {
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
  function narrowBest(rec, best, pairWins, what) {
    noTrace();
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
        if (had) for (let i = 0; i < had.length; i++) had[i] &= m[i];
        else rec.ties[name] = m;
        rec.tieVer = (rec.tieVer || 0) + 1;
      } else if (FLAT.includes(best) || FLAT.includes(o)) {
        const [flat, keyed] = FLAT.includes(best) ? [best, o] : [o, best];
        const byKey = new Map();
        for (const k of keys()) {
          const d = KEY_DIM[keyed][k];
          const vs = [];
          for (let v = 0; v < SPAN; v++) if (flat === best ? won(v, d) : won(d, v)) vs.push(v);
          byKey.set(k, vs);
        }
        tie(rec, flat, byKey);
      } else {
        dropKeys(k => won(KEY_DIM[best][k], KEY_DIM[o][k]));
      }
    }
    const cut = record ? cutOf(rec, before) : null;
    if (cut) events.push({ turn: battle.turn, what: `${what}: ${best}`, cuts: [cut] });
  }

  // Speed and priority under items and abilities the log never showed
  // (`speed.mjs`): each read under every one that bears on it.
  const speed = attachSpeed(battle, {
    state, sync, memo, guarded, recs, byPokemon, byIdent, view, prefix, record, events, label: named, measure, cutOf, note, depOf, ownValue,
    unmaskedAfter, frames, passKey, hidden: hiddenForSpeed, couldBeDisguised,
  });
  // The speed orders the last `finish` read, handed on so later rounds keep
  // them between the two Pokemon and not only as bounds on each.
  let speedOrders = [];

  /**
   * An attacking stat survives a hit only if a candidate it moved there can
   * still reach every later display of that Pokemon. The forward pass checks
   * each display on its own; walking each HP history back from what survived
   * the last one keeps only whole paths - which is what makes two unknown
   * Pokemon hitting each other consistent across turns, not just within one.
   *
   * The flat stat most of a Pokemon's changes read of itself - its Attack in a
   * confusion self-hit, its recoil or its drain - is followed along each path:
   * every HP state keeps the values of that stat that reach the end from it, as
   * a mask, so two such hits read one value between them, not one each.
   */
  function viaAliveOf(via) {
    if (!via) return null;
    const A = via.rec;
    if (!via.dim) return A.flat[via.stat];
    const ok = new Uint8Array(SPAN);
    const dimArr = via.dim === 'hp' ? KEY_HP : KEY_DIM[via.dim];
    for (const ak of A.chain ? A.chain.keys() : A.knKeys) ok[dimArr[ak]] = 1;
    return ok;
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
      if (S.chain) {
        for (const k of S.chain.keys()) {
          const M = maxHp(S, KEY_HP[k]);
          for (const h of S.chain.get(k)) liveHpSet.add(M * HP_BITS + h);
        }
      }
    }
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

  function pruneForward() {
    for (const rec of recs) {
      if (!rec.history.length || !rec.chain) continue;
      const lastProven = rec.history.findLastIndex(e => e.token !== null || e.change.gate || e.change.final || e.change.noDealt);
      if (lastProven < 0) continue;
      const hLen = rec.history.length;
      let chainOk = rec.chain instanceof KeyChain && !!rec.chain.groups;
      const lineage = chainOk ? rec.chain.groups.map(() => new Array(hLen + 1)) : null;
      if (chainOk) {
        for (let gi = 0; gi < rec.chain.groups.length; gi++) {
          let g = rec.chain.groups[gi];
          lineage[gi][hLen] = g;
          for (let i = hLen - 1; i >= 0; i--) {
            const pre = rec.history[i].pre;
            if (!(pre instanceof KeyChain) || !pre.groups || !g.parent || g.parentChainId !== pre.id) {
              chainOk = false;
              break;
            }
            g = g.parent;
            lineage[gi][i] = g;
          }
          if (!chainOk) break;
        }
        if (chainOk) {
          for (let i = 0; i <= lastProven; i++) {
            const c = rec.history[i].change;
            const tStat = tiedStat(rec, c);
            const tEx = c.sourceStates ? (c.extras || []).find(ex => ex.owner === rec.id && FLAT.includes(ex.stat))?.stat : null;
            if (c.allowDims || c.byKey || c.perKey || (c.same && c.allow && c.allow.length > 2)
              || (tStat && rec.ties[tStat]) || (tEx && rec.ties[tEx])
              || (c.dim && rec.chain.groups.some(g => g[c.dim] < 0))) {
              chainOk = false;
              break;
            }
          }
        }
      }
      if (chainOk) {
        let curGroups = rec.chain.groups.map((g, gi) => ({
          hp: g.hp, def: g.def, spd: g.spd, val: lineage[gi][0].val, keys: g.keys, parent: null, parentChainId: 0, _gi: gi,
        }));
        for (let i = 0; i < hLen; i++) {
          const entry = rec.history[i];
          const proven = i <= lastProven;
          const curChain = new KeyChain(curGroups);
          entry.pre = curChain;
          const { change, token, survived } = entry;
          if (!proven) {
            curGroups = curGroups.map(grp => ({
              hp: grp.hp, def: grp.def, spd: grp.spd, val: lineage[grp._gi][i + 1].val, keys: grp.keys,
              parent: grp, parentChainId: curChain.id, _gi: grp._gi,
            }));
            continue;
          }
          const viaOk = viaAliveOf(change.via);
          const validTags = change.allowedTags ? change.allowedTags() : null;
          const rawSiOk = sourceMaskOf(change);
          const siOk = rawSiOk && rawSiOk.includes(0) ? rawSiOk : null;
          const shared = new Map();
          const done = new Map();
          const allowAt = new Map();
          const interMemo = new Map();
          const nextGroups = [];
          let viaLo = 0xffffffff >>> 0;
          let viaHi = 1;
          if (viaOk) {
            viaLo = 0; viaHi = 0;
            for (let v = 0; v < 32; v++) if (viaOk[v]) viaLo |= (1 << v);
            if (viaOk[32]) viaHi = 1;
          }
          const fastPrune = !!(change.table && !change.dealtOf && !survived
            && !change.dealtOk && !change.dealtByHp && !validTags && !siOk);
          const fastSourcePrune = !fastPrune && !!(change.table && !change.dealtOf && !survived
            && !change.dealtOk && !change.dealtByHp && !validTags);
          for (let gi = 0; gi < curGroups.length; gi++) {
            const grp = curGroups[gi];
            const hs = grp.val;
            const oldHs = lineage[grp._gi][i + 1].val;
            const hp = grp.hp;
            const M = maxHp(rec, hp);
            let allow = null;
            if (token !== null) {
              if (!allowAt.has(M)) allowAt.set(M, allowed(rec, M, token, survived));
              allow = allowAt.get(M);
              if (!allow) continue;
            }
            const gk = hp * SPAN + (change.dim ? grp[change.dim] : 0);
            let group = shared.get(hs);
            if (!group) { group = new Map(); shared.set(hs, group); }
            let list = group.get(gk);
            if (list === undefined) {
              const out = [];
              if (++gStamp >= 0xffffffff) { grpHpStamp.fill(0); gStamp = 1; }
              for (let hi = 0; hi < hs.length; hi++) {
                const h = hs[hi];
                const g = gk * HP_BITS + h;
                let res = done.get(g);
                if (!res) {
                  res = [];
                  if (change.same) {
                    const fits = (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h));
                    if (fits && (!allow || (h >= allow[0] && h <= allow[1]))) res.push(h);
                  } else if (change.band) {
                    let lo = change.band === 'up' ? h : 0;
                    let hi2 = change.band === 'down' ? h : M;
                    if (allow) { lo = Math.max(lo, allow[0]); hi2 = Math.min(hi2, allow[1]); }
                    for (let x = lo; x <= hi2; x++) res.push(x);
                  } else if (fastPrune) {
                    if (!change._sharedRows) change._sharedRows = new Map();
                    let row = change._sharedRows.get(g);
                    if (!row) {
                      row = decodeRowCached(change.table.get(g));
                      change._sharedRows.set(g, row);
                    }
                    const { h2s, vLo, vHi } = row;
                    const aLo = allow ? allow[0] : 0;
                    const aHi = allow ? allow[1] : HP_BITS;
                    for (let j = 0; j < h2s.length; j++) {
                      const h2 = h2s[j];
                      if (h2 < aLo || h2 > aHi) continue;
                      if ((vLo[j] & viaLo) | (vHi[j] & viaHi)) res.push(h2);
                    }
                  } else if (fastSourcePrune) {
                    const sr = decodeSourceRowCached(change.table.get(g));
                    const { sis: srSis, siOff, h2s, vLo, vHi } = sr;
                    const aLo = allow ? allow[0] : 0;
                    const aHi = allow ? allow[1] : HP_BITS;
                    if (++hStamp >= 0xffffffff) { hpStamp.fill(0); hStamp = 1; }
                    for (let qi = 0; qi < srSis.length; qi++) {
                      if (siOk && !siOk[srSis[qi]]) continue;
                      for (let p = siOff[qi], end = siOff[qi + 1]; p < end; p++) {
                        const h2 = h2s[p];
                        if (h2 < aLo || h2 > aHi || hpStamp[h2] === hStamp) continue;
                        if ((vLo[p] & viaLo) | (vHi[p] & viaHi)) {
                          hpStamp[h2] = hStamp;
                          res.push(h2);
                        }
                      }
                    }
                  } else {
                    const pairs = change.table.get(g);
                    if (pairs && pairs.length) {
                      const amounts = change.dealtOf ? change.dealtOf.get(g) : null;
                      const byHpSet = change.dealtByHp ? change.dealtByHp.get(hp) : undefined;
                      const fatal = survived ? change.lethal?.get(g) : null;
                      const aLo = allow ? allow[0] : 0;
                      const aHi = allow ? allow[1] : HP_BITS;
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
                        if (hpStamp[h2] !== hStamp) { hpStamp[h2] = hStamp; res.push(h2); }
                      }
                    }
                  }
                  done.set(g, res);
                }
                for (let j = 0; j < res.length; j++) {
                  const h2 = res[j];
                  if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
                }
              }
              list = out.length ? out : null;
              group.set(gk, list);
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
            if (keptHs) {
              nextGroups.push({
                hp, def: grp.def, spd: grp.spd, val: keptHs, keys: grp.keys,
                parent: grp, parentChainId: curChain.id, _gi: grp._gi,
              });
            }
          }
          curGroups = nextGroups;
        }
        rec.chain = new KeyChain(curGroups);
        continue;
      }
      let cur = new FlatKeyMap(rec.chain.size);
      const firstPre = rec.history[0].pre;
      if (firstPre instanceof KeyChain && firstPre.groups) {
        for (const g of firstPre.groups) {
          const ks = g.keys;
          const hs = g.val;
          for (let j = 0; j < ks.length; j++) if (rec.chain.has(ks[j])) cur.set(ks[j], hs);
        }
      } else if (firstPre instanceof FlatKeyMap) {
        for (let j = 0; j < firstPre.len; j++) {
          const k = firstPre.ks[j];
          const hs = firstPre.vals[k];
          if (hs !== undefined && rec.chain.has(k)) cur.set(k, hs);
        }
      } else {
        for (const [k, hs] of firstPre) if (rec.chain.has(k)) cur.set(k, hs);
      }
      for (let i = 0; i < rec.history.length; i++) {
        const entry = rec.history[i];
        const proven = i <= lastProven;
        entry.pre = cur;
        const { change, token, survived } = entry;
        const afterMap = i + 1 < rec.history.length ? rec.history[i + 1].pre : rec.chain;
        if (!proven) {
          const next = new FlatKeyMap(cur.size);
          if (afterMap instanceof KeyChain && afterMap.groups) {
            for (const g of afterMap.groups) {
              const ks = g.keys;
              const oldHs = g.val;
              for (let j = 0; j < ks.length; j++) if (cur.vals[ks[j]] !== undefined) next.set(ks[j], oldHs);
            }
          } else if (afterMap instanceof FlatKeyMap) {
            for (let j = 0; j < afterMap.len; j++) {
              const k = afterMap.ks[j];
              const oldHs = afterMap.vals[k];
              if (oldHs !== undefined && cur.vals[k] !== undefined) next.set(k, oldHs);
            }
          } else {
            for (const [k, oldHs] of afterMap) if (cur.vals[k] !== undefined) next.set(k, oldHs);
          }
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
          ? siExtraVals.map(evs => { let m = 0; for (let ii = 0; ii < evs.length; ii++) m = maskOr(m, maskBit(evs[ii])); return m; })
          : null;
        const heldExtra = tExtraStat ? rec.ties[tExtraStat] : null;
        const tied = tiedStat(rec, change);
        const held = tied ? rec.ties[tied] : null;
        const shared = change.byKey || change.perKey ? null : new Map();
        const done = new Map();
        const allowAt = new Map();
        const interMemo = new Map();
        const next = new FlatKeyMap(cur.size);
        const afterVals = afterMap instanceof FlatKeyMap ? afterMap.vals
          : afterMap instanceof KeyChain ? afterMap._ensureMap() : null;
        let viaLo = 0xffffffff >>> 0;
        let viaHi = 1;
        if (viaOk) {
          viaLo = 0; viaHi = 0;
          for (let v = 0; v < 32; v++) if (viaOk[v]) viaLo |= (1 << v);
          if (viaOk[32]) viaHi = 1;
        }
        const fastPrune = !!(change.table && !change.dealtOf && !survived && !tExtraStat
          && !change.dealtOk && !change.dealtByHp && !validTags && !siOk && !change.perKey);
        const fastSourcePrune = !fastPrune && !!(change.table && !change.dealtOf && !survived && !tExtraStat
          && !change.dealtOk && !change.dealtByHp && !validTags && !change.perKey);
        let lastHs = null;
        let lastGKey = null;
        let lastList = undefined;
        let lastInterList = null;
        let lastInterOld = null;
        let lastKeptHs = undefined;
        const cks = cur.ks;
        const cvals = cur.vals;
        const clen = cur.len;
        for (let ci = 0; ci < clen; ci++) {
          const k = cks[ci];
          const hs = cvals[k];
          if (hs === undefined) continue;
          const oldHs = afterVals ? afterVals[k] : afterMap.get(k);
          if (!oldHs) continue;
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
          let list = null;
          let group = null;
          if (shared && hs === lastHs && gKey === lastGKey) {
            list = lastList;
          } else {
            if (shared) {
              group = shared.get(hs);
              if (!group) { group = new Map(); shared.set(hs, group); }
              list = group.get(gKey);
            }
            if (list === undefined || (list === null && !shared)) {
              const out = [];
              if (++gStamp >= 0xffffffff) { grpHpStamp.fill(0); gStamp = 1; }
              const hLo = held ? (held[2 * k] | 0) : -1;
              const hHi = held ? (held[2 * k + 1] & 1) : 1;
              for (let hi = 0; hi < hs.length; hi++) {
                const h = hs[hi];
                const g = gk * HP_BITS + h;
                let res = change.perKey ? null : done.get(g);
                if (!res) {
                  res = { hs: [], pv: null, pvx: null, h2s: null, vLo: null, vHi: null };
                  if (change.same) {
                    const fits = (!change.allowSet || change.allowSet.has(M * HP_BITS + h)) && (!change.allow || change.allow(M, h, k));
                    if (fits && (!allow || (h >= allow[0] && h <= allow[1]))) res.hs.push(h);
                  } else if (change.band) {
                    let lo = change.band === 'up' ? h : 0;
                    let hi2 = change.band === 'down' ? h : M;
                    if (allow) { lo = Math.max(lo, allow[0]); hi2 = Math.min(hi2, allow[1]); }
                    for (let x = lo; x <= hi2; x++) res.hs.push(x);
                  } else if (fastPrune) {
                    if (!change._sharedRows) change._sharedRows = new Map();
                    let row = change._sharedRows.get(g);
                    if (!row) {
                      row = decodeRowCached(change.table.get(g));
                      change._sharedRows.set(g, row);
                    }
                    const { h2s, vLo, vHi } = row;
                    const aLo = allow ? allow[0] : 0;
                    const aHi = allow ? allow[1] : HP_BITS;
                    const rhs = [];
                    const pH2s = tied ? [] : null;
                    const pLo = tied ? [] : null;
                    const pHi = tied ? [] : null;
                    for (let j = 0; j < h2s.length; j++) {
                      const h2 = h2s[j];
                      if (h2 < aLo || h2 > aHi) continue;
                      const lo = vLo[j] & viaLo;
                      const hi2 = vHi[j] & viaHi;
                      if (lo | hi2) {
                        rhs.push(h2);
                        if (tied) { pH2s.push(h2); pLo.push(lo); pHi.push(hi2); }
                      }
                    }
                    res.hs = rhs;
                    if (tied) { res.h2s = pH2s; res.vLo = pLo; res.vHi = pHi; }
                  } else if (fastSourcePrune) {
                    const sr = decodeSourceRowCached(change.table.get(g));
                    const { sis: srSis, siOff, h2s, vLo, vHi } = sr;
                    const aLo = allow ? allow[0] : 0;
                    const aHi = allow ? allow[1] : HP_BITS;
                    const rhs = [];
                    const pLo = tied ? [] : null;
                    const pHi = tied ? [] : null;
                    if (++hStamp >= 0xffffffff) { hpStamp.fill(0); hStamp = 1; }
                    for (let qi = 0; qi < srSis.length; qi++) {
                      if (siOk && !siOk[srSis[qi]]) continue;
                      for (let p = siOff[qi], end = siOff[qi + 1]; p < end; p++) {
                        const h2 = h2s[p];
                        if (h2 < aLo || h2 > aHi) continue;
                        if (!pLo && hpStamp[h2] === hStamp) continue;
                        const lo = vLo[p] & viaLo;
                        const hi2 = vHi[p] & viaHi;
                        if (!(lo | hi2)) continue;
                        if (hpStamp[h2] !== hStamp) {
                          hpStamp[h2] = hStamp;
                          const slot = rhs.length;
                          hpSlot[h2] = slot;
                          rhs.push(h2);
                          if (pLo) { pLo.push(lo); pHi.push(hi2); }
                        } else if (pLo) {
                          const slot = hpSlot[h2];
                          pLo[slot] |= lo;
                          pHi[slot] |= hi2;
                        }
                      }
                    }
                    res.hs = rhs;
                    if (tied) { res.h2s = rhs; res.vLo = pLo; res.vHi = pHi; }
                  } else {
                    const pairs = change.table.get(g);
                    if (pairs && pairs.length) {
                      const amounts = change.dealtOf ? change.dealtOf.get(g) : null;
                      const byHpSet = change.dealtByHp ? change.dealtByHp.get(hp) : undefined;
                      const fatal = survived ? change.lethal?.get(g) : null;
                      const aLo = allow ? allow[0] : 0;
                      const aHi = allow ? allow[1] : HP_BITS;
                      const rhs = [];
                      const pLo = tied && !tExtraStat ? [] : null;
                      const pHi = tied && !tExtraStat ? [] : null;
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
                        let slot;
                        if (hpStamp[h2] !== hStamp) {
                          hpStamp[h2] = hStamp;
                          slot = rhs.length;
                          hpSlot[h2] = slot;
                          rhs.push(h2);
                          if (pLo) { pLo.push(0); pHi.push(0); }
                        } else {
                          slot = hpSlot[h2];
                        }
                        if (pvx) pvx.push(h2, v, si);
                        else if (pLo) {
                          if (v < 32) pLo[slot] |= (1 << v);
                          else pHi[slot] = 1;
                        }
                      }
                      res.hs = rhs;
                      if (pLo) { res.h2s = rhs; res.vLo = pLo; res.vHi = pHi; }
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
                } else if (tied && res.h2s) {
                  const rh2s = res.h2s;
                  const rvLo = res.vLo;
                  const rvHi = res.vHi;
                  for (let j = 0; j < rh2s.length; j++) {
                    if ((rvLo[j] & hLo) | (rvHi[j] & hHi)) {
                      const h2 = rh2s[j];
                      if (grpHpStamp[h2] !== gStamp) { grpHpStamp[h2] = gStamp; out.push(h2); }
                    }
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
            if (shared) { lastHs = hs; lastGKey = gKey; lastList = list; }
          }
          if (!list) continue;
          let keptHs;
          if (list === lastInterList && oldHs === lastInterOld) {
            keptHs = lastKeptHs;
          } else {
            let byOld = interMemo.get(list);
            if (!byOld) { byOld = new Map(); interMemo.set(list, byOld); }
            keptHs = byOld.get(oldHs);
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
            lastInterList = list; lastInterOld = oldHs; lastKeptHs = keptHs;
          }
          if (keptHs) next.set(k, keptHs);
        }
        cur = next;
      }
      rec.chain = cur;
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

  function backward() {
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
      const backSpans = backSpansOf(rec);
      const stepAfter = backSpans.length > 0 ? [] : null;
      const reads = new Map();
      for (const { change } of rec.history) {
        const s = tiedStat(rec, change)
          || (change.sourceStates ? (change.extras || []).find(ex => ex.owner === rec.id && FLAT.includes(ex.stat))?.stat : null);
        if (s) reads.set(s, (reads.get(s) || 0) + 1);
      }
      const track = [...reads].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      const full = track ? maskOf(rec.flat[track]) : ALL_VALUES;
      let aliveVals = null;
      let aliveKs = null;
      let aliveLen = 0;
      let prevVals = null;
      let prevKs = null;
      let prevLen = 0;
      let aliveGroups = null;
      let aliveIsArr = false;
      // Keys with one list and one mask start from one map of states: the walk
      // writes none in place, so keys that share their inputs share answers.
      const starts = new Map();
      const initFlatAlive = () => {
        aliveVals = bwValsA;
        aliveKs = bwKsA;
        aliveLen = 0;
        prevVals = bwValsB;
        prevKs = bwKsB;
        prevLen = 0;
      };
      if (!exact && !stepAfter && !(track && rec.ties[track]) && rec.chain instanceof KeyChain && rec.chain.groups) {
        aliveGroups = [];
        if (full) {
          const groups = rec.chain.groups;
          if (!track) {
            aliveIsArr = true;
            for (let gi = 0; gi < groups.length; gi++) {
              const g = groups[gi];
              aliveGroups.push({ hp: g.hp, def: g.def, spd: g.spd, val: g.val, keys: g.keys, src: g, root: g });
            }
          } else {
            for (let gi = 0; gi < groups.length; gi++) {
              const g = groups[gi];
              const hs = g.val;
              let mMap = starts.get(hs);
              if (!mMap) { mMap = new Map(hs.map(h => [h, full])); starts.set(hs, mMap); }
              aliveGroups.push({ hp: g.hp, def: g.def, spd: g.spd, val: mMap, keys: g.keys, src: g, root: g });
            }
          }
        }
      } else {
        initFlatAlive();
        const tTie = track ? rec.ties[track] : null;
        const addStart = (k, hs) => {
          const m = tTie ? maskAnd(full, tieMask(tTie, k)) : full;
          if (!m) return;
          let byMask = starts.get(hs);
          if (!byMask) { byMask = new Map(); starts.set(hs, byMask); }
          let sm = byMask.get(m);
          if (!sm) { sm = new Map(hs.map(h => [h, m])); byMask.set(m, sm); }
          aliveVals[k] = sm;
          aliveKs[aliveLen++] = k;
        };
        if (rec.chain instanceof KeyChain && rec.chain.groups) {
          const gs = rec.chain.groups;
          for (let gi = 0; gi < gs.length; gi++) {
            const g = gs[gi];
            const ks = g.keys;
            const hs = g.val;
            for (let ki = 0; ki < ks.length; ki++) addStart(ks[ki], hs);
          }
        } else if (rec.chain instanceof FlatKeyMap) {
          const cks = rec.chain.ks;
          const cvals = rec.chain.vals;
          const clen = rec.chain.len;
          for (let ci = 0; ci < clen; ci++) {
            const k = cks[ci];
            const hs = cvals[k];
            if (hs !== undefined) addStart(k, hs);
          }
        } else {
          for (const [k, hs] of rec.chain) addStart(k, hs);
        }
      }
      const materializeAlive = () => {
        initFlatAlive();
        const conv = aliveIsArr ? new Map() : null;
        for (let gi = 0; gi < aliveGroups.length; gi++) {
          const a = aliveGroups[gi];
          const ks = a.keys;
          let v = a.val;
          if (conv) {
            let m = conv.get(v);
            if (!m) { m = new Map(v.map(h => [h, full])); conv.set(v, m); }
            v = m;
          }
          for (let j = 0; j < ks.length; j++) {
            const k = ks[j];
            aliveVals[k] = v;
            aliveKs[aliveLen++] = k;
          }
        }
        aliveGroups = null;
        aliveIsArr = false;
      };
      // The states alive after each step, for `paths`: only a pass asked for
      // exact turns reads them.
      rec.alive = exact ? [] : null;
      let alive = null;
      try {
      for (let i = rec.history.length - 1; i >= 0; i--) {
        if (exact) {
          const stateKeys = new Map();
          const map = new Map();
          for (let ai = 0; ai < aliveLen; ai++) {
            const k = aliveKs[ai];
            const states = aliveVals[k];
            let ks = stateKeys.get(states);
            if (!ks) { ks = [...states.keys()]; stateKeys.set(states, ks); }
            map.set(k, ks);
          }
          rec.alive[i] = map;
        }
        if (stepAfter) {
          const sMap = new Map();
          for (let ai = 0; ai < aliveLen; ai++) {
            const k = aliveKs[ai];
            sMap.set(k, new Set(aliveVals[k].keys()));
          }
          stepAfter[i] = sMap;
        }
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
        const wantExtraByKey = !!(tExtraStat && !extraFollows && token !== null);
        let flatExtraTieN = 0;
        const hasFlatExtra = !!(change.sourceStates && (change.extras || []).some(ex => FLAT.includes(ex.stat)));
        const seenSi = proven && token !== null && hasFlatExtra
          ? (siSeen || new Uint8Array(change.sourceStates.length)) : null;
        const siOut = siSeen || seenSi;
        const tagAllow = proven && change.allowedTags ? change.allowedTags() : null;
        const passed = token !== null && change.narrowFromPassed ? new Set() : null;
        const dealtVictimOk = proven && change.dealtOf ? change.victim.dealtOk : null;
        const dealtPassed = token !== null && change.dealtOf ? new Set() : null;
        const dealtSeen = proven && token !== null && change.feedsDealt ? new Set() : null;
        const byHpSeen = dealtSeen && change.dealtByHp ? new Map() : null;
        const rawLoop = !!(passed || dealtPassed || tagAllow || dealtVictimOk || dealtSeen || change.dealtByHp || siOk || siOut || tExtraStat);
        const tied = tiedStat(rec, change);
        const follows = tied !== null && tied === track;
        const held = tied && !follows ? rec.ties[tied] : null;
        const wantByKey = !!(tied && !follows && token !== null);
        const byKey = wantByKey && aliveGroups !== null ? new Map() : null;
        let flatTieN = 0;
        const allowAt = new Map();
        // Every key on one max HP and one value of the dimension the change
        // reads looks up one row of its table: each row decoded once - the HP
        // after, and the value it was read at.
        if (change.table && !change._sharedRows) change._sharedRows = new Map();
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
        const shareable = !change.byKey && !(change.same && change.perKey) && !sameSeen && !enterOk;
        const shared = shareable ? new Map() : null;
        const canGroupStep = aliveGroups !== null && pre instanceof KeyChain && pre.groups
          && shareable && !held && !tExtraStat && !change.allowDims && !change.allowGrid
          && aliveGroups.every(a => a.src && a.src.parentChainId === pre.id && (!change.dim || a[change.dim] >= 0));
        let prevKeyCount = 0;
        let prevGroups = null;
        if (canGroupStep && aliveIsArr) {
          prevGroups = [];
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
            const M = maxHp(rec, hp);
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
                    const { h2s, vLo, vHi } = row;
                    if (seen) {
                      for (let j = 0; j < h2s.length; j++) {
                        if (!byHpBool[h2s[j]]) continue;
                        const lo = vLo[j] & allowLo;
                        const hi = vHi[j] & allowHi;
                        if (lo | hi) { ok = true; seenLo |= lo; seenHi |= hi; }
                      }
                    } else {
                      for (let j = 0; j < h2s.length; j++) {
                        if (!byHpBool[h2s[j]]) continue;
                        if ((vLo[j] & allowLo) | (vHi[j] & allowHi)) { ok = true; break; }
                      }
                    }
                  } else {
                    const after = fatal ? row.after : row.uAfter;
                    const at = fatal ? row.at : row.uAt;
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
              prevKeyCount += a.keys.length;
            }
          }
          if (seen) {
            if (seenLo) for (let v = 0; v < 32; v++) if (seenLo & (1 << v)) seen[v] = 1;
            if (seenHi) seen[32] = 1;
          }
        } else if (canGroupStep) {
          prevGroups = [];
          for (let gi = 0; gi < aliveGroups.length; gi++) {
            const a = aliveGroups[gi];
            const p = a.src.parent;
            const hs = p.val;
            const later = a.val;
            const hp = a.hp;
            const M = maxHp(rec, hp);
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
                  if (!fatal && !change.dealtOk) {
                    const { h2s, vLo, vHi } = row;
                    let viaLo = 0xffffffff | 0;
                    let viaHi = 1;
                    if (viaAllow) {
                      viaLo = 0; viaHi = 0;
                      for (let v = 0; v < 32; v++) if (viaAllow[v]) viaLo |= (1 << v);
                      if (viaAllow[32]) viaHi = 1;
                    }
                    const fullLo = full | 0;
                    const fullHi = full >= WORD ? 1 : 0;
                    if (follows) {
                      let mLo = 0;
                      let mHi = 0;
                      for (let j = 0; j < h2s.length; j++) {
                        const h2 = h2s[j];
                        const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                        if (!mx) continue;
                        const lo = vLo[j] & viaLo & (mx | 0);
                        const hi2 = vHi[j] & viaHi & (mx >= WORD ? 1 : 0);
                        if (lo | hi2) {
                          mLo |= lo;
                          mHi |= hi2;
                          if (!seen && !vs && mLo === fullLo && mHi === fullHi) break;
                        }
                      }
                      if (mLo | mHi) {
                        m = ((mLo >>> 0) + (mHi ? WORD : 0));
                        if (seen || vs) {
                          let b = mLo;
                          while (b) {
                            const bit = b & -b;
                            const v = 31 - Math.clz32(bit);
                            if (seen) seen[v] = 1;
                            if (vs) vs.add(v);
                            b ^= bit;
                          }
                          if (mHi) { if (seen) seen[32] = 1; if (vs) vs.add(32); }
                        }
                      }
                    } else {
                      let mLo = 0;
                      let mHi = 0;
                      let sLo = 0;
                      let sHi = 0;
                      for (let j = 0; j < h2s.length; j++) {
                        const h2 = h2s[j];
                        const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                        if (!mx) continue;
                        const lo = vLo[j] & viaLo;
                        const hi2 = vHi[j] & viaHi;
                        if (lo | hi2) {
                          mLo |= (mx | 0);
                          mHi |= (mx >= WORD ? 1 : 0);
                          sLo |= lo;
                          sHi |= hi2;
                          if (!seen && !vs && mLo === fullLo && mHi === fullHi) break;
                        }
                      }
                      if (mLo | mHi) {
                        m = ((mLo >>> 0) + (mHi ? WORD : 0));
                        if (seen || vs) {
                          let b = sLo;
                          while (b) {
                            const bit = b & -b;
                            const v = 31 - Math.clz32(bit);
                            if (seen) seen[v] = 1;
                            if (vs) vs.add(v);
                            b ^= bit;
                          }
                          if (sHi) { if (seen) seen[32] = 1; if (vs) vs.add(32); }
                        }
                      }
                    }
                  } else {
                    const after = fatal ? row.after : row.uAfter;
                    const at = fatal ? row.at : row.uAt;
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
              prevKeyCount += a.keys.length;
              if (byKey) {
                const ks = a.keys;
                for (let j = 0; j < ks.length; j++) byKey.set(ks[j], had.vs);
              }
            }
          }
        } else {
        if (aliveGroups !== null) materializeAlive();
        prevLen = 0;
        let viaLo = 0xffffffff | 0;
        let viaHi = 1;
        if (viaAllow) {
          viaLo = 0; viaHi = 0;
          for (let v = 0; v < 32; v++) if (viaAllow[v]) viaLo |= (1 << v);
          if (viaAllow[32]) viaHi = 1;
        }
        const fullLo = full | 0;
        const fullHi = full >= WORD ? 1 : 0;
        let seenLoAll = 0;
        let seenHiAll = 0;
        let lastHs = null;
        let lastLater = null;
        let lastGroup = null;
        let lastGKey = null;
        let lastHad = undefined;
        const stepBackKey = (k, hs) => {
          const later = aliveVals[k];
          if (!later || !dimAllowed(change, k)) return;
          const hp = KEY_HP[k];
          const M = maxHp(rec, hp);
          let allow = null;
          if (token !== null) {
            if (!allowAt.has(M)) allowAt.set(M, allowed(rec, M, token, survived));
            allow = allowAt.get(M);
            if (!allow) return;
          }
          const gk = keyGroup(change, k);
          const heldExtraMask = heldExtra ? tieMask(heldExtra, k) : 0;
          const gKey = heldExtra
            ? (held ? `${tieMask(held, k)}|${heldExtraMask}|${gk}` : heldExtraMask * (SPAN * SPAN) + gk)
            : (held ? tieMask(held, k) * (SPAN * SPAN) + gk : gk);
          let group = null;
          if (shared) {
            if (hs === lastHs && later === lastLater) {
              if (gKey === lastGKey) {
                if (lastHad) {
                  prevVals[k] = lastHad.keep;
                  prevKs[prevLen++] = k;
                  if (wantByKey) { tieFlatKs[flatTieN] = k; tieFlatVals[flatTieN] = lastHad.vs; flatTieN++; }
                  if (wantExtraByKey) { tieFlatExtraKs[flatExtraTieN] = k; tieFlatExtraVals[flatExtraTieN] = lastHad.extraVs; flatExtraTieN++; }
                }
                return;
              }
              group = lastGroup;
            } else {
              let byLater = shared.get(hs);
              if (!byLater) { byLater = new Map(); shared.set(hs, byLater); }
              group = byLater.get(later);
              if (!group) { group = new Map(); byLater.set(later, group); }
              lastHs = hs; lastLater = later; lastGroup = group; lastGKey = null;
            }
            const had = group.get(gKey);
            if (had !== undefined) {
              lastGKey = gKey; lastHad = had;
              if (had) {
                prevVals[k] = had.keep;
                prevKs[prevLen++] = k;
                if (wantByKey) { tieFlatKs[flatTieN] = k; tieFlatVals[flatTieN] = had.vs; flatTieN++; }
                if (wantExtraByKey) { tieFlatExtraKs[flatExtraTieN] = k; tieFlatExtraVals[flatExtraTieN] = had.extraVs; flatExtraTieN++; }
              }
              return;
            }
          }
          const keep = new Map();
          const vs = wantByKey ? new Set() : null;
          const extraVs = wantExtraByKey ? new Set() : null;
          let vsLo = 0;
          let vsHi = 0;
          const aLo = held ? (viaLo & held[2 * k]) : viaLo;
          const aHi = held ? (viaHi & (held[2 * k + 1] & 1)) : viaHi;
          const span = change.band ? bandSpan(later, change.band, M, allow) : null;
          let byHp = null;
          if (!change.same && !span) {
            byHp = byHpScratch;
            for (const [x, mx] of later) if (x <= M + 1) byHp[x] = mx;
          }
          for (let hi = 0; hi < hs.length; hi++) {
            const h = hs[hi];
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
              if (!fatal && !change.dealtOk) {
                const { h2s, vLo, vHi } = row;
                if (!track) {
                  if (seen || vs) {
                    let sLo = 0;
                    let sHi = 0;
                    for (let j = 0; j < h2s.length; j++) {
                      const h2 = h2s[j];
                      if (!(h2 <= M + 1 ? byHp[h2] : later.get(h2))) continue;
                      const lo = vLo[j] & aLo;
                      const hi2 = vHi[j] & aHi;
                      if (lo | hi2) { m = full; sLo |= lo; sHi |= hi2; }
                    }
                    if (seen) { seenLoAll |= sLo; seenHiAll |= sHi; }
                    if (vs) { vsLo |= sLo; vsHi |= sHi; }
                  } else {
                    for (let j = 0; j < h2s.length; j++) {
                      const h2 = h2s[j];
                      if (!(h2 <= M + 1 ? byHp[h2] : later.get(h2))) continue;
                      if ((vLo[j] & aLo) | (vHi[j] & aHi)) { m = full; break; }
                    }
                  }
                } else if (follows) {
                  let mLo = 0;
                  let mHi = 0;
                  for (let j = 0; j < h2s.length; j++) {
                    const h2 = h2s[j];
                    const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                    if (!mx) continue;
                    const lo = vLo[j] & aLo & (mx | 0);
                    const hi2 = vHi[j] & aHi & (mx >= WORD ? 1 : 0);
                    if (lo | hi2) {
                      mLo |= lo;
                      mHi |= hi2;
                      if (!seen && !vs && mLo === fullLo && mHi === fullHi) break;
                    }
                  }
                  if (mLo | mHi) {
                    m = ((mLo >>> 0) + (mHi ? WORD : 0));
                    if (seen) { seenLoAll |= mLo; seenHiAll |= mHi; }
                    if (vs) { vsLo |= mLo; vsHi |= mHi; }
                  }
                } else {
                  let mLo = 0;
                  let mHi = 0;
                  let sLo = 0;
                  let sHi = 0;
                  for (let j = 0; j < h2s.length; j++) {
                    const h2 = h2s[j];
                    const mx = h2 <= M + 1 ? byHp[h2] : later.get(h2);
                    if (!mx) continue;
                    const lo = vLo[j] & aLo;
                    const hi2 = vHi[j] & aHi;
                    if (lo | hi2) {
                      mLo |= (mx | 0);
                      mHi |= (mx >= WORD ? 1 : 0);
                      sLo |= lo;
                      sHi |= hi2;
                      if (!seen && !vs && mLo === fullLo && mHi === fullHi) break;
                    }
                  }
                  if (mLo | mHi) {
                    m = ((mLo >>> 0) + (mHi ? WORD : 0));
                    if (seen) { seenLoAll |= sLo; seenHiAll |= sHi; }
                    if (vs) { vsLo |= sLo; vsHi |= sHi; }
                  }
                }
              } else {
                const after = fatal ? row.after : row.uAfter;
                const at = fatal ? row.at : row.uAt;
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
          if (vs && (vsLo | vsHi)) {
            let b = vsLo;
            while (b) {
              const bit = b & -b;
              vs.add(31 - Math.clz32(bit));
              b ^= bit;
            }
            if (vsHi) vs.add(32);
          }
          if (byHp) for (const x of later.keys()) if (x <= M + 1) byHp[x] = 0;
          const entry = keep.size ? { keep, vs, extraVs } : null;
          if (group) {
            group.set(gKey, entry);
            lastGKey = gKey; lastHad = entry;
          }
          if (entry) {
            prevVals[k] = keep;
            prevKs[prevLen++] = k;
            if (wantByKey) { tieFlatKs[flatTieN] = k; tieFlatVals[flatTieN] = vs; flatTieN++; }
            if (wantExtraByKey) { tieFlatExtraKs[flatExtraTieN] = k; tieFlatExtraVals[flatExtraTieN] = extraVs; flatExtraTieN++; }
          }
        };
        if (pre instanceof KeyChain && pre.groups) {
          const gs = pre.groups;
          for (let gi = 0; gi < gs.length; gi++) {
            const g = gs[gi];
            const ks = g.keys;
            const hs = g.val;
            for (let ki = 0; ki < ks.length; ki++) stepBackKey(ks[ki], hs);
          }
        } else if (pre instanceof FlatKeyMap) {
          const pks = pre.ks;
          const pvals = pre.vals;
          const plen = pre.len;
          for (let pi = 0; pi < plen; pi++) {
            const k = pks[pi];
            const hs = pvals[k];
            if (hs !== undefined) stepBackKey(k, hs);
          }
        } else {
          for (const [k, hs] of pre) stepBackKey(k, hs);
        }
        if (seen && (seenLoAll | seenHiAll)) {
          let b = seenLoAll;
          while (b) {
            const bit = b & -b;
            seen[31 - Math.clz32(bit)] = 1;
            b ^= bit;
          }
          if (seenHiAll) seen[32] = 1;
        }
        }
        if (wantByKey) {
          if (byKey && byKey.size) {
            if (tie(rec, tied, byKey)) moved = true;
          } else if (flatTieN > 0) {
            if (tieFlat(rec, tied, tieFlatKs, tieFlatVals, flatTieN)) moved = true;
            for (let ti = 0; ti < flatTieN; ti++) tieFlatVals[ti] = undefined;
          }
        }
        if (wantExtraByKey && flatExtraTieN > 0) {
          if (tieFlat(rec, tExtraStat, tieFlatExtraKs, tieFlatExtraVals, flatExtraTieN)) moved = true;
          for (let ti = 0; ti < flatExtraTieN; ti++) tieFlatExtraVals[ti] = undefined;
        }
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
          if (topAlive < 0) topAlive = prevKeyCount;
          aliveGroups = prevGroups;
        } else {
          if (topAlive < 0) topAlive = prevLen;
          for (let ai = 0; ai < aliveLen; ai++) aliveVals[aliveKs[ai]] = undefined;
          const tv = aliveVals; aliveVals = prevVals; prevVals = tv;
          const tk = aliveKs; aliveKs = prevKs; prevKs = tk;
          aliveLen = prevLen;
          prevLen = 0;
        }
      }
      if (aliveGroups !== null) {
        let finalCount = 0;
        for (let gi = 0; gi < aliveGroups.length; gi++) finalCount += aliveGroups[gi].keys.length;
        if (topAlive >= 0 && finalCount < topAlive) diedMidway = true;
        if (track) {
          let tn = 0;
          const valsMemo = new Map();
          for (let gi = 0; gi < aliveGroups.length; gi++) {
            const states = aliveGroups[gi].val;
            let vs = valsMemo.get(states);
            if (!vs) {
              let m = 0;
              for (const x of states.values()) m = maskOr(m, x);
              vs = maskValues(m);
              valsMemo.set(states, vs);
            }
            const ks = aliveGroups[gi].keys;
            for (let j = 0; j < ks.length; j++) { tieFlatKs[tn] = ks[j]; tieFlatVals[tn] = vs; tn++; }
          }
          if (tieFlat(rec, track, tieFlatKs, tieFlatVals, tn)) moved = true;
          for (let ti = 0; ti < tn; ti++) tieFlatVals[ti] = undefined;
        }
        rec.pathGroups = aliveGroups;
        rec.pathMask = null;
        continue;
      }
      if (topAlive >= 0 && aliveLen < topAlive) diedMidway = true;
      if (track) {
        const valsMemo = new Map();
        for (let ai = 0; ai < aliveLen; ai++) {
          const k = aliveKs[ai];
          const states = aliveVals[k];
          let vs = valsMemo.get(states);
          if (!vs) {
            let m = 0;
            for (const x of states.values()) m = maskOr(m, x);
            vs = maskValues(m);
            valsMemo.set(states, vs);
          }
          tieFlatKs[ai] = k;
          tieFlatVals[ai] = vs;
        }
        if (tieFlat(rec, track, tieFlatKs, tieFlatVals, aliveLen)) moved = true;
        for (let ti = 0; ti < aliveLen; ti++) tieFlatVals[ti] = undefined;
      }
      if (backSpans.length) {
        alive = new Map();
        for (let ai = 0; ai < aliveLen; ai++) alive.set(aliveKs[ai], aliveVals[aliveKs[ai]]);
      } else {
        const pathMask = new Uint8Array(KEYS);
        for (let ai = 0; ai < aliveLen; ai++) pathMask[aliveKs[ai]] = 1;
        rec.pathMask = pathMask;
        rec.pathGroups = null;
      }
      } finally {
        if (aliveVals) for (let ai = 0; ai < aliveLen; ai++) aliveVals[aliveKs[ai]] = undefined;
        if (prevVals) for (let pi = 0; pi < prevLen; pi++) prevVals[prevKs[pi]] = undefined;
      }
      if (!backSpans.length) continue;
      for (const [sIdx, eIdx, move, side] of backSpans) {
        const L = eIdx - sIdx + 1;
        const span = rec.history.slice(sIdx, eIdx + 1);
        const moveSteps = span.filter(x => x.change.move === move);
        const v0 = moveSteps[0]?.change.via;
        const sharedVia = v0 && !v0.dim && v0.rec !== rec
          && moveSteps.every(x => x.change.via && !x.change.via.dim && x.change.via.rec === v0.rec && x.change.via.stat === v0.stat)
          ? v0 : null;
        const aVals = sharedVia ? aliveOf(sharedVia.rec.flat[sharedVia.stat]) : [-1];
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
        for (const k of [...alive.keys()]) {
          const enterSet = sIdx === 0 ? new Set(alive.get(k)?.keys() || []) : stepAfter[sIdx - 1]?.get(k);
          if (!enterSet?.size) { alive.delete(k); moved = true; continue; }
          const hp = KEY_HP[k];
          const M = maxHp(rec, hp);
          const allows = span.map(st => (st.token !== null ? allowed(rec, M, st.token, st.survived) : null));
          if (span.some((st, q) => st.token !== null && !allows[q])) { alive.delete(k); moved = true; continue; }
          const postSets = span.map((_, q) => stepAfter[sIdx + q]?.get(k));
          if (postSets.some(ps => !ps?.size)) { alive.delete(k); moved = true; continue; }
          const keptStarts = new Set();
          for (const hStart of enterSet) {
            for (const a of aVals) {
              const dead = new Set();
              const dfs = (q, h, usedMask) => {
                if (q === L) return true;
                const stateKey = ((q * HP_BITS + h) * 4096) + usedMask;
                if (dead.has(stateKey)) return false;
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
                    && dfs(q + 1, h, usedMask)) {
                    return true;
                  }
                } else if (change.band) {
                  const lo = Math.max(change.band === 'up' ? h : 0, alw ? alw[0] : 0);
                  const hi = Math.min(change.band === 'down' ? h : M, alw ? alw[1] : M);
                  for (const h2 of afterSet) {
                    if (h2 >= lo && h2 <= hi && dfs(q + 1, h2, usedMask)) return true;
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
                    if (sharedVia && change.move === move && change.via && v !== a) continue;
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
                        if (dfs(q + 1, h2, usedMask | (rem & -rem))) return true;
                      }
                    } else if (dfs(q + 1, h2, usedMask)) {
                      return true;
                    }
                  }
                }
                dead.add(stateKey);
                return false;
              };
              if (!dfs(0, hStart, 0)) continue;
              keptStarts.add(hStart);
              if (okVia && a >= 0) okVia[a] = 1;
              else break;
            }
          }
          if (!keptStarts.size) {
            alive.delete(k);
            moved = true;
          } else {
            nextEnter.set(k, keptStarts);
            if (keptStarts.size < enterSet.size) {
              if (sIdx === 0) {
                const st = alive.get(k);
                for (const h of [...st.keys()]) if (!keptStarts.has(h)) st.delete(h);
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
          for (let q = 0; q < L; q++) {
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
      const pathMask = new Uint8Array(KEYS);
      for (const k of alive.keys()) pathMask[k] = 1;
      rec.pathMask = pathMask;
      rec.pathGroups = null;
    }
    return { moved, diedMidway };
  }

  /**
   * Whole-chain consistency across sequential hits on the same Substitute:
   * a holder key and each hit's attacking stat survive together only when some
   * sequence of Substitute remainders starts at `hold`, stays positive after
   * every hit that held and reaches the final hit's outcome.
   */
  function subBackward(cutRecs, keepLinks) {
    let moved = false;
    for (const track of allSubTracks) {
      if (track.steps.length < 2) continue;
      const T = track.holder;
      if (!T.chain) continue;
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
      const jointCache = joint ? new Map() : null;
      const def = joint && track.dims.has('def') ? KEY_DIM.def : null;
      const spd = joint && track.dims.has('spd') ? KEY_DIM.spd : null;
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
        if (dead) {
          T.chain.delete(k);
          cutRecs.add(T);
          moved = true;
          continue;
        }
        if (joint && covered) {
          const key = (s0 * SPAN + (def?.[k] ?? 0)) * SPAN + (spd?.[k] ?? 0);
          let mask = jointCache.get(key);
          if (mask === undefined && jointWork > 0) {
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
              jointCache.set(key, mask);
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
    const before = record ? new Map(recs.map(rec => [rec, measure(rec)])) : null;
    for (const rec of recs) {
      for (const h of rec.history) {
        delete h.backEnterOk;
        delete h.backGroup;
      }
    }
    for (let pass = 0; pass < 16; pass++) {
      if (pass > 0) pruneForward();
      const cutRecs = new Set();
      const subMoved = subBackward(cutRecs, pass === 0 && keepJoints && prefix.verifiedAll);
      const { moved, diedMidway } = backward();
      for (const rec of recs) {
        if (!rec.chain) continue;
        if (rec.pathGroups && rec.chain instanceof KeyChain && rec.chain.groups) {
          if (rec.pathGroups.length < rec.chain.groups.length) {
            rec.chain = new KeyChain(rec.pathGroups.map(a => a.root));
            cutRecs.add(rec);
          }
          continue;
        }
        if (!rec.pathMask) continue;
        const pm = rec.pathMask;
        const cks = rec.chain instanceof KeyChain || rec.chain instanceof FlatKeyMap ? rec.chain.toKeys() : [...rec.chain.keys()];
        for (let ci = 0; ci < cks.length; ci++) {
          const k = cks[ci];
          if (!pm[k]) { rec.chain.delete(k); cutRecs.add(rec); }
        }
      }
      const dimCut = cutRecs.size > 0 && recs.some(r => r.history.some(({ change }) =>
        (change.via?.dim && cutRecs.has(change.via.rec))
        || (change.spanVictim && cutRecs.has(change.spanVictim))
        || (change.sourceStates && (cutRecs.has(change.dealtBy)
          || (change.extras || []).some(ex => !FLAT.includes(ex.stat) && cutRecs.has(byId.get(ex.owner)))))));
      if (!subMoved && !moved && !diedMidway && !dimCut) break;
    }
    if (!record) return;
    const cuts = recs.map(rec => cutOf(rec, before.get(rec))).filter(Boolean);
    if (cuts.length) {
      events.push({ turn: battle.turn, what: 'every turn at once - recoil, attacker HP and later displays checked against earlier hits', cuts });
    }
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
  function paths(raw) {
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
        if (!firstSubOfTrack.has(st)) firstSubOfTrack.set(st, idx);
        const prevSub = lastSubOfTrack.get(st);
        if (prevSub !== undefined) {
          prevSubOfEntry[idx] = prevSub;
          hasLaterSub[prevSub] = 1;
        }
        lastSubOfTrack.set(st, idx);
      }
    }
    const depsOf = (idx) => {
      const { e } = entries[idx];
      const out = new Set();
      if (prevOfEntry[idx] >= 0) out.add(prevOfEntry[idx]);
      if (prevSubOfEntry[idx] >= 0) out.add(prevSubOfEntry[idx]);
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
      const M = maxHp(rec, hp);
      const subTrack = e.change.subTrack || null;
      const splitSub = !!(subTrack && hasLaterSub[idx] === 1);
      const realFace = e.change.realFace;
      const candidates = [];
      if (e.change.same) {
        if (later.includes(h) && dimAllowed(e.change, k) && (!e.change.allowSet || e.change.allowSet.has(M * HP_BITS + h)) && (!e.change.allow || e.change.allow(M, h, k))) {
          candidates.push({ h2: h, v: null, roll: undefined, backBit: 0, sNext: undefined });
        }
      } else if (e.change.band) {
        const lo = e.change.band === 'up' ? h : 0;
        const hi = e.change.band === 'down' ? h : M;
        for (const x of later) if (x >= lo && x <= hi) candidates.push({ h2: x, v: null, roll: undefined, backBit: 0, sNext: undefined });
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
        const sPrev = !subTrack ? 0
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
        if (cand.v !== null) dealtBy.set(e.change, { amount: h - h2, v: cand.v });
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
        tokens.set(secretAt.get(`${rec.id}|${hist}`), h ? `${h}/${maxHp(rec, KEY_HP[k])}` : '0');
      }
    }
    return { tokens, rolls, coupled, cutAt, stopAt, unproved };
  }

  return {
    state,
    paths,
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
      if (!lenient) wholePaths();
      speedOrders = speed.rules();
      speed.apply(speedOrders);
      for (const rec of recs) {
        if (!rec.chain || !Object.keys(rec.ties).length) continue;
        const cks = rec.chain instanceof KeyChain || rec.chain instanceof FlatKeyMap ? rec.chain.toKeys() : [...rec.chain.keys()];
        const sup = supported(cks, rec.flat, rec.ties);
        const keepMask = new Uint8Array(KEYS);
        for (let si = 0; si < sup.keys.length; si++) keepMask[sup.keys[si]] = 1;
        for (let ci = 0; ci < cks.length; ci++) if (!keepMask[cks[ci]]) rec.chain.delete(cks[ci]);
        for (const x of FLAT) rec.flat[x] = sup.dom[x];
      }
    },
    result() {
      state.watchReal('the result');
      const packedArr = new Map();
      const packArr = (t) => {
        let a = packedArr.get(t);
        if (!a) {
          a = new Array(t.length);
          for (let i = 0; i < t.length; i++) a[i] = t[i];
          packedArr.set(t, a);
        }
        return a;
      };
      const packTables = (by) => {
        if (!by) return undefined;
        const out = {};
        for (const n in by) out[n] = packArr(by[n]);
        return out;
      };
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
            natureReadMask: 31,
            natureReadExact: true,
            lent: [],
            partners: [],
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
          keys: rec.chain ? (rec.chain instanceof KeyChain || rec.chain instanceof FlatKeyMap ? rec.chain.toKeys() : [...rec.chain.keys()]) : rec.knKeys,
          flat: rec.flat,
          ties: rec.ties,
          seen: !!rec.chain,
          needsNaturePass: !!rec.needsNaturePass,
          natureReadMask: rec.natureReadMask,
          natureReadExact: !!rec.natureReadExact,
          ...(rec.natureSupport && { natureSupport: rec.natureSupport }),
          lent: [...new Set([...Object.values(rec.lent).flatMap(x => [...x]), ...rec.hpLent, ...rec.coupled])],
          partners: [...new Set([...Object.values(rec.lent).flatMap(x => [...x]), ...rec.hpLent, ...rec.coupled, ...rec.partners])],
        })),
        // In the order they were applied: every HP event as the battle ran, then
        // the whole-path check, then speed order, which needs every turn's sort.
        orders: speedOrders.map(r => ({
          fast: r.fast.id, slow: r.slow.id, tf: packArr(r.tf), ts: packArr(r.ts),
          ...(r.actors ? { actors: r.actors } : {}),
          ...(r.tfByNature ? { tfByNature: packTables(r.tfByNature) } : {}),
          ...(r.tsByNature ? { tsByNature: packTables(r.tsByNature) } : {}),
          ...(r.strict ? { strict: true } : {}), turn: r.turn, ...unmark(r.what || ''),
        })),
        // The order the rebuild itself ran in: no evidence, only what a guess must keep for its dice to play again.
        scaffoldOrders: speed.scaffold().map(r => ({
          fast: r.fast.id, slow: r.slow.id, tf: packArr(r.tf), ts: packArr(r.ts),
          ...(r.tfByNature ? { tfByNature: packTables(r.tfByNature) } : {}),
          ...(r.tsByNature ? { tsByNature: packTables(r.tsByNature) } : {}),
          ...(r.strict ? { strict: true } : {}), turn: r.turn,
        })),
        cutoffSpeeds: speed.cutoff(),
        events: events.map(e => ({ ...e, ...unmark(e.what) })),
        checks: checks.map(c => ({ ...c, ...unmark(c.what) })),
        cutoff: prefix.cutoffAt === Infinity ? null : { turn: prefix.turn, observed: prefix.observedLine },
        ...snapshotJointResult(keepJoints, recs, prefix.verifiedAll, allowed, viaAliveOf, sourceMaskOf, subJoints),
      };
    },
  };
}
