/**
 * What is known about each Pokemon's Stat Points: every spread still possible.
 *
 * A spread is six numbers, 0-32 each, at most 66 together. HP, Defence and
 * Special Defence are one joint key, because they are what decides the HP a
 * Pokemon is left on; Attack, Special Attack and Speed are flat domains, each
 * tied to the key where a hit read it against the same Pokemon's key. This
 * file holds that model, the 66-point budget pushed through it, the count of
 * whole spreads it allows, and how the next guess is picked from it. Nothing
 * here runs the simulator.
 *
 * A Pokemon marked `spent` is assumed to use all 66 points, as real sets do.
 * That is an assumption, not evidence, so it is only ever asked for.
 */

export const SPAN = 33;
export const BUDGET = 66;
export const KEYS = SPAN * SPAN * SPAN;
export const FLAT = ['atk', 'spa', 'spe'];
export const STAT_IDS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];

// HP, Defence and Special Defence travel together: they are what decides the HP
// a Pokemon is left on, so they are one joint key. Attack, Special Attack and
// Speed are independent flat domains.
export const KEY_HP = new Uint8Array(KEYS);
export const KEY_DEF = new Uint8Array(KEYS);
export const KEY_SPD = new Uint8Array(KEYS);
export const KEY_SUM = new Uint8Array(KEYS);
for (let k = 0; k < KEYS; k++) {
  KEY_HP[k] = Math.floor(k / (SPAN * SPAN));
  KEY_DEF[k] = Math.floor(k / SPAN) % SPAN;
  KEY_SPD[k] = k % SPAN;
  KEY_SUM[k] = KEY_HP[k] + KEY_DEF[k] + KEY_SPD[k];
}
export const KEY_DIM = { def: KEY_DEF, spd: KEY_SPD };
export const keyOf = (hp, def, spd) => (hp * SPAN + def) * SPAN + spd;

export const fullEvs = evs => Object.fromEntries(STAT_IDS.map(s => [s, Number(evs?.[s]) || 0]));
export const aliveOf = (mask) => {
  const out = [];
  for (let v = 0; v < mask.length; v++) if (mask[v]) out.push(v);
  return out;
};

// ------------------------------------------------------------ ties

/**
 * A tie: which values of one flat stat each key still allows, once a hit read
 * that stat against the same Pokemon's key - its own Attack against its own HP
 * and Defence, in recoil, drain, Foul Play or a confusion self-hit. Two 32-bit
 * words per key: values 0-31 in the first, 32 in the second. A stat with no tie
 * allows every value of its domain beside every key.
 *
 * A hit can also read two flat stats of one Pokemon together - a Gyro Ball
 * user's Attack and its own Speed. That pair is a tie too, named `atk|spe`:
 * one byte per pair of values, the first-named stat's value times SPAN plus the
 * other's.
 */
export const newTie = () => new Uint32Array(KEYS * 2);
export const tieHas = (tie, k, v) => (v < 32 ? (tie[2 * k] >>> v) & 1 : tie[2 * k + 1] & 1) === 1;
export function tieWords(values) {
  let lo = 0;
  let hi = 0;
  for (const v of values) {
    if (v < 32) lo |= 1 << v;
    else hi = 1;
  }
  return [lo >>> 0, hi];
}
const maskWords = mask => tieWords(aliveOf(mask));
export const pairName = (a, b) => (FLAT.indexOf(a) < FLAT.indexOf(b) ? `${a}|${b}` : `${b}|${a}`);
const pairsOf = ties => Object.entries(ties || {}).filter(([n]) => n.includes('|')).map(([n, m]) => {
  const [a, b] = n.split('|');
  return { a, b, m };
});
/** Whether every pair tie allows the flat values in `vals`. */
const pairsAllow = (pairs, vals) => pairs.every(({ a, b, m }) => m[vals[a] * SPAN + vals[b]] === 1);

/**
 * A keyed pair tie: a pair tie each key holds on its own. A partner can read
 * two flat stats of a Pokemon together and differently at different keys - its
 * hit reads the key, the key decides which of the partner's own spreads are
 * left, and those decide which Attack and Speed pairs meet a hit and a Speed
 * order back. Pair ties for all keys at once would lose that.
 *
 * Held in a ties object under the symbol KEYED, so code that copies ties by
 * name leaves them out, keeping more spreads, never fewer:
 * `ties[KEYED][name] = { at, tables }`, `at` a Uint16Array over the keys with
 * 0 for a key that holds none and otherwise its table's index, and each table
 * 33 rows of two words, the second stat's values beside each value of the
 * first, as a key tie is written. Tables are shared and never written to.
 */
export const KEYED = Symbol.for('encoreable keyed pair ties');
const MAX_KEYED_TABLES = 0xffff;
const keyedOf = ties => Object.entries(ties?.[KEYED] || {}).map(([n, { at, tables }]) => {
  const [a, b] = n.split('|');
  return { a, b, at, tables };
});
const hasTies = ties => !!ties && (Object.keys(ties).length > 0 || !!ties[KEYED]);
const keyedBit = (table, x, y) => (y < 32 ? (table[2 * x] >>> y) & 1 : table[2 * x + 1] & 1) === 1;
/** Whether every keyed pair tie allows the flat values in `vals` at key `k`. */
const keyedAllow = (keyed, k, vals) => keyed.every(({ a, b, at, tables }) => !at[k] || keyedBit(tables[at[k]], vals[a], vals[b]));
const keyedSig = (keyed, k) => {
  let sig = '';
  for (const { at } of keyed) sig += `${at[k]};`;
  return sig;
};
/**
 * The pair ties as rows of bits, the way a keyed table holds them: index 0
 * Attack beside Special Attack, 1 Attack beside Speed, 2 Special Attack beside
 * Speed, each null where no pair tie holds. `keyedRows` adds the keyed ones of
 * key `k`, on copies.
 */
function pairRows(pairs) {
  const rows = [null, null, null];
  for (const { a, b, m } of pairs) {
    const i = FLAT.indexOf(a);
    const j = FLAT.indexOf(b);
    const row = (rows[i + j - 1] ||= new Uint32Array(2 * SPAN).fill(0xffffffff));
    for (let x = 0; x < SPAN; x++) {
      let lo = 0;
      let hi = 0;
      for (let y = 0; y < SPAN; y++) {
        if ((i < j ? m[x * SPAN + y] : m[y * SPAN + x]) !== 1) continue;
        if (y < 32) lo |= 1 << y;
        else hi = 1;
      }
      row[2 * x] &= lo;
      row[2 * x + 1] &= hi;
    }
  }
  return rows;
}
// Keyed ties are named in FLAT order, as `pairName` writes them.
function keyedRows(rows, keyed, k) {
  let out = rows;
  for (const { a, b, at, tables } of keyed) {
    if (!at[k]) continue;
    if (out === rows) out = rows.slice();
    const i = FLAT.indexOf(a) + FLAT.indexOf(b) - 1;
    const table = tables[at[k]];
    out[i] = out[i] ? out[i].map((w, n) => (w & table[n]) >>> 0) : table;
  }
  return out;
}
const rowHas = (row, x, y) => ((y < 32 ? row[2 * x] >>> y : row[2 * x + 1]) & 1) === 1;

/**
 * Each whole choice of the three flat values `vals` the pair rows allow, as
 * `visit(atk, spa, spe)`.
 */
function eachTriple(vals, [r01, r02, r12], visit) {
  const [as, bs, cs] = vals;
  for (let i = 0; i < as.length; i++) {
    const a = as[i];
    for (let j = 0; j < bs.length; j++) {
      const b = bs[j];
      if (r01 && !rowHas(r01, a, b)) continue;
      for (let n = 0; n < cs.length; n++) {
        const c = cs[n];
        if (r02 && !rowHas(r02, a, c)) continue;
        if (r12 && !rowHas(r12, b, c)) continue;
        visit(a, b, c);
      }
    }
  }
}

const cloneTies = ties => {
  const out = Object.fromEntries(Object.entries(ties || {}).map(([s, t]) => [s, t.slice()]));
  if (ties?.[KEYED]) {
    out[KEYED] = Object.fromEntries(Object.entries(ties[KEYED]).map(([n, { at, tables }]) => [n, { at: at.slice(), tables: tables.slice() }]));
  }
  return out;
};

/**
 * Narrow the keyed pair tie `name` of `kn`: each entry's `table` holds at each
 * of its `keys`, beside any table that key holds already. Returns how many
 * live keys it narrowed.
 */
export function narrowKeyedPair(kn, name, entries) {
  const all = ((kn.ties ||= {})[KEYED] ||= {});
  const tie = (all[name] ||= { at: new Uint16Array(KEYS), tables: [null] });
  const { at, tables } = tie;
  const ids = new Map(tables.map((t, i) => [t && t.join(','), i]));
  let narrowed = 0;
  for (const { keys, table } of entries) {
    const fresh = new Map();
    for (const k of keys) {
      if (!kn.keys[k]) continue;
      const old = at[k];
      let id = fresh.get(old);
      if (id === undefined) {
        let next = table;
        if (old) {
          const had = tables[old];
          next = had.map((w, i) => (w & table[i]) >>> 0);
          if (next.every((w, i) => w === had[i])) next = null;
        }
        if (next) {
          const sig = next.join(',');
          id = ids.get(sig);
          if (id === undefined && tables.length < MAX_KEYED_TABLES) {
            id = tables.length;
            tables.push(next);
            ids.set(sig, id);
          }
        }
        if (id === undefined) id = old;
        fresh.set(old, id);
      }
      if (id !== old) { at[k] = id; narrowed++; }
    }
  }
  return narrowed;
}

/** The keyed pair ties of `from` added to `kn`'s. Returns how many live keys they narrowed. */
function intersectKeyed(kn, from) {
  let narrowed = 0;
  for (const [name, { at, tables }] of Object.entries(from || {})) {
    const byTable = new Map();
    for (let k = 0; k < KEYS; k++) {
      if (!at[k] || !kn.keys[k]) continue;
      if (!byTable.has(at[k])) byTable.set(at[k], []);
      byTable.get(at[k]).push(k);
    }
    narrowed += narrowKeyedPair(kn, name, [...byTable].map(([id, keys]) => ({ keys, table: tables[id] })));
  }
  return narrowed;
}
const wordValues = (lo, hi) => {
  const out = [];
  for (let v = 0; v < 32; v++) if ((lo >>> v) & 1) out.push(v);
  if (hi & 1) out.push(32);
  return out;
};

/**
 * The keys and flat values that still make a whole spread together: a key
 * needs a value each tie allows beside it, and a tied value needs a key that
 * allows it.
 */
const supBufA = new Int32Array(KEYS);
const supBufB = new Int32Array(KEYS);
export function supported(keys, dom, ties = {}) {
  const tied = FLAT.filter(s => ties?.[s]);
  const pairs = pairsOf(ties);
  const keyed = keyedOf(ties);
  if (!tied.length && !pairs.length && !keyed.length) {
    return { keys: (Array.isArray(keys) || ArrayBuffer.isView(keys)) ? keys : [...keys], dom };
  }
  let cur = supBufA;
  let nxt = supBufB;
  let len = 0;
  if (Array.isArray(keys) || ArrayBuffer.isView(keys)) {
    len = keys.length;
    for (let i = 0; i < len; i++) cur[i] = keys[i];
  } else {
    for (const k of keys) cur[len++] = k;
  }
  const out = { ...dom };
  const nTied = tied.length;
  for (let round = 0; round < 8; round++) {
    let changed = false;
    if (nTied === 1) {
      const s0 = tied[0];
      const t0 = ties[s0];
      const [w0Lo, w0Hi] = maskWords(out[s0]);
      let n = 0;
      let lo0 = 0, hi0 = 0;
      for (let i = 0; i < len; i++) {
        const k = cur[i];
        const aLo = t0[2 * k];
        const aHi = t0[2 * k + 1];
        if ((aLo & w0Lo) | (aHi & w0Hi)) {
          nxt[n++] = k;
          lo0 |= aLo;
          hi0 |= aHi;
        }
      }
      if (n !== len) changed = true;
      len = n;
      const tmp = cur; cur = nxt; nxt = tmp;
      const mask = out[s0].slice();
      for (let v = 0; v < SPAN; v++) {
        if (mask[v] && !(v < 32 ? (lo0 >>> v) & 1 : hi0 & 1)) { mask[v] = 0; changed = true; }
      }
      out[s0] = mask;
    } else if (nTied === 2) {
      const s0 = tied[0], s1 = tied[1];
      const t0 = ties[s0], t1 = ties[s1];
      const [w0Lo, w0Hi] = maskWords(out[s0]);
      const [w1Lo, w1Hi] = maskWords(out[s1]);
      let n = 0;
      let lo0 = 0, hi0 = 0, lo1 = 0, hi1 = 0;
      for (let i = 0; i < len; i++) {
        const k = cur[i];
        const aLo = t0[2 * k], aHi = t0[2 * k + 1];
        if (!((aLo & w0Lo) | (aHi & w0Hi))) continue;
        const bLo = t1[2 * k], bHi = t1[2 * k + 1];
        if (!((bLo & w1Lo) | (bHi & w1Hi))) continue;
        nxt[n++] = k;
        lo0 |= aLo; hi0 |= aHi;
        lo1 |= bLo; hi1 |= bHi;
      }
      if (n !== len) changed = true;
      len = n;
      const tmp = cur; cur = nxt; nxt = tmp;
      const m0 = out[s0].slice();
      for (let v = 0; v < SPAN; v++) if (m0[v] && !(v < 32 ? (lo0 >>> v) & 1 : hi0 & 1)) { m0[v] = 0; changed = true; }
      out[s0] = m0;
      const m1 = out[s1].slice();
      for (let v = 0; v < SPAN; v++) if (m1[v] && !(v < 32 ? (lo1 >>> v) & 1 : hi1 & 1)) { m1[v] = 0; changed = true; }
      out[s1] = m1;
    } else if (nTied > 2) {
      const tArr = tied.map(s => ties[s]);
      const wLo = new Int32Array(nTied);
      const wHi = new Int32Array(nTied);
      const uLo = new Int32Array(nTied);
      const uHi = new Int32Array(nTied);
      for (let j = 0; j < nTied; j++) {
        const [a, b] = maskWords(out[tied[j]]);
        wLo[j] = a; wHi[j] = b;
      }
      let n = 0;
      for (let i = 0; i < len; i++) {
        const k = cur[i];
        let ok = true;
        for (let j = 0; j < nTied; j++) {
          const t = tArr[j];
          if (!((t[2 * k] & wLo[j]) | (t[2 * k + 1] & wHi[j]))) { ok = false; break; }
        }
        if (ok) {
          nxt[n++] = k;
          for (let j = 0; j < nTied; j++) {
            const t = tArr[j];
            uLo[j] |= t[2 * k];
            uHi[j] |= t[2 * k + 1];
          }
        }
      }
      if (n !== len) changed = true;
      len = n;
      const tmp = cur; cur = nxt; nxt = tmp;
      for (let j = 0; j < nTied; j++) {
        const s = tied[j];
        const mask = out[s].slice();
        const lo = uLo[j], hi = uHi[j];
        for (let v = 0; v < SPAN; v++) if (mask[v] && !(v < 32 ? (lo >>> v) & 1 : hi & 1)) { mask[v] = 0; changed = true; }
        out[s] = mask;
      }
    }
    for (const { a, b, m } of pairs) {
      const ma = out[a].slice();
      const mb = out[b].slice();
      for (let x = 0; x < SPAN; x++) {
        if (!ma[x]) continue;
        let ok = false;
        for (let y = 0; y < SPAN && !ok; y++) ok = out[b][y] === 1 && m[x * SPAN + y] === 1;
        if (!ok) { ma[x] = 0; changed = true; }
      }
      for (let y = 0; y < SPAN; y++) {
        if (!mb[y]) continue;
        let ok = false;
        for (let x = 0; x < SPAN && !ok; x++) ok = ma[x] === 1 && m[x * SPAN + y] === 1;
        if (!ok) { mb[y] = 0; changed = true; }
      }
      out[a] = ma;
      out[b] = mb;
    }
    // A keyed pair tie keeps a key only beside a pair its table allows, and
    // a value only where some key keeps it.
    for (const { a, b, at, tables } of keyed) {
      const [aLo, aHi] = maskWords(out[a]);
      const [bLo, bHi] = maskWords(out[b]);
      const ta = ties[a];
      const tb = ties[b];
      const memo = new Map();
      let keepA0 = 0, keepA1 = 0, keepB0 = 0, keepB1 = 0;
      let n = 0;
      for (let i = 0; i < len; i++) {
        const k = cur[i];
        const xLo = ta ? (ta[2 * k] & aLo) >>> 0 : aLo;
        const xHi = ta ? ta[2 * k + 1] & aHi : aHi;
        const yLo = tb ? (tb[2 * k] & bLo) >>> 0 : bLo;
        const yHi = tb ? tb[2 * k + 1] & bHi : bHi;
        let g0, g1, g2, g3;
        if (!at[k]) {
          g0 = xLo; g1 = xHi; g2 = yLo; g3 = yHi;
        } else {
          const sig = `${at[k]}|${xLo}|${xHi}|${yLo}|${yHi}`;
          let got = memo.get(sig);
          if (!got) {
            const table = tables[at[k]];
            got = [0, 0, 0, 0];
            for (const x of wordValues(xLo, xHi)) {
              const lo = (table[2 * x] & yLo) >>> 0;
              const hi = table[2 * x + 1] & yHi;
              if (!(lo | hi)) continue;
              if (x < 32) got[0] = (got[0] | (1 << x)) >>> 0;
              else got[1] = 1;
              got[2] = (got[2] | lo) >>> 0;
              got[3] |= hi;
            }
            memo.set(sig, got);
          }
          g0 = got[0]; g1 = got[1]; g2 = got[2]; g3 = got[3];
        }
        if (!((g0 | g1) && (g2 | g3))) { changed = true; continue; }
        nxt[n++] = k;
        keepA0 |= g0; keepA1 |= g1;
        keepB0 |= g2; keepB1 |= g3;
      }
      len = n;
      const tmp = cur; cur = nxt; nxt = tmp;
      const mA = out[a].slice();
      for (let v = 0; v < SPAN; v++) if (mA[v] && !(v < 32 ? (keepA0 >>> v) & 1 : keepA1 & 1)) { mA[v] = 0; changed = true; }
      out[a] = mA;
      const mB = out[b].slice();
      for (let v = 0; v < SPAN; v++) if (mB[v] && !(v < 32 ? (keepB0 >>> v) & 1 : keepB1 & 1)) { mB[v] = 0; changed = true; }
      out[b] = mB;
    }
    if (!changed) break;
  }
  return { keys: cur.slice(0, len), dom: out };
}

// ------------------------------------------------------------ what is known

const NEUTRAL_NATURES = new Set(['hardy', 'docile', 'serious', 'bashful', 'quirky']);
const CANONICAL_NATURE_CACHE = new Map();

export const canonicalNatureName = (nature) => {
  if (!nature) return 'Serious';
  const hit = CANONICAL_NATURE_CACHE.get(nature);
  if (hit !== undefined) return hit;
  const low = String(nature).trim().toLowerCase();
  const out = !low || NEUTRAL_NATURES.has(low) ? 'Serious' : `${low[0].toUpperCase()}${low.slice(1)}`;
  CANONICAL_NATURE_CACHE.set(nature, out);
  return out;
};

export const candidateNatures = dex => ['Serious', ...dex.natures.all().filter(n => n.exists && n.plus).map(n => n.name)];

function freshSingleKnowledge(set, known, spent = false) {
  const keys = new Uint8Array(KEYS);
  const dom = { atk: new Uint8Array(SPAN), spa: new Uint8Array(SPAN), spe: new Uint8Array(SPAN) };
  if (known) {
    const e = fullEvs(set.evs);
    keys[keyOf(e.hp, e.def, e.spd)] = 1;
    for (const s of FLAT) dom[s][e[s]] = 1;
  } else {
    for (let k = 0; k < KEYS; k++) if (KEY_SUM[k] <= BUDGET) keys[k] = 1;
    for (const s of FLAT) dom[s].fill(1);
  }
  return { known, spent: !known && spent, keys, dom, ties: {} };
}

function cloneSingle(kn) {
  return {
    known: kn.known,
    spent: kn.spent,
    ...(kn.nature ? { nature: kn.nature } : {}),
    keys: kn.keys.slice(),
    dom: { atk: kn.dom.atk.slice(), spa: kn.dom.spa.slice(), spe: kn.dom.spe.slice() },
    ties: cloneTies(kn.ties),
  };
}

/** Keep `kn`'s flat and key summary equal to the union of its surviving natures. */
export function syncKnowledge(kn) {
  if (!kn?.natures) return;
  kn.keys.fill(0);
  for (const s of FLAT) kn.dom[s].fill(0);
  kn.ties = {};
  const live = [];
  let anyTies = false;
  for (const sub of kn.natures.values()) {
    if (sub.keys.indexOf(1) < 0 || FLAT.some(s => sub.dom[s].indexOf(1) < 0)) continue;
    live.push(sub);
    if (!anyTies && hasTies(sub.ties)) anyTies = true;
  }
  if (!live.length) return;
  if (!anyTies) {
    const dst = kn.keys;
    dst.set(live[0].keys);
    for (const s of FLAT) kn.dom[s].set(live[0].dom[s]);
    for (let li = 1; li < live.length; li++) {
      const src = live[li].keys;
      for (let k = 0; k < KEYS; k++) if (src[k]) dst[k] = 1;
      for (const s of FLAT) {
        const d = kn.dom[s];
        const o = live[li].dom[s];
        for (let v = 0; v < SPAN; v++) if (o[v]) d[v] = 1;
      }
    }
    return;
  }
  kn.keys.set(live[0].keys);
  for (const s of FLAT) kn.dom[s].set(live[0].dom[s]);
  kn.ties = cloneTies(live[0].ties);
  for (let li = 1; li < live.length; li++) uniteSingleKnowledge(kn, live[li]);
}

export function freshKnowledge(set, known, spent = false, dex = null) {
  const kn = freshSingleKnowledge(set, known, spent);
  if (!known && !set?.nature && dex) {
    kn.natures = new Map(candidateNatures(dex).map(n => [n, { ...freshSingleKnowledge(set, false, spent), nature: n }]));
  }
  return kn;
}

export function cloneKnowledge(map) {
  const out = new Map();
  for (const [id, kn] of map) {
    const copy = cloneSingle(kn);
    if (kn.natures) copy.natures = new Map([...kn.natures].map(([n, sub]) => [n, cloneSingle(sub)]));
    out.set(id, copy);
  }
  return out;
}

export function pinKnowledge(kn, evs) {
  const e = fullEvs(evs);
  if (kn.natures) {
    if (evs?.nature) {
      kn.nature = canonicalNatureName(evs.nature);
      kn.natures = null;
    } else {
      for (const sub of kn.natures.values()) {
        if (containsSpread(sub, e)) pinKnowledge(sub, e);
        else { sub.keys.fill(0); for (const s of FLAT) sub.dom[s].fill(0); sub.ties = {}; }
      }
      syncKnowledge(kn);
      return;
    }
  }
  kn.keys.fill(0);
  kn.keys[keyOf(e.hp, e.def, e.spd)] = 1;
  for (const s of FLAT) { kn.dom[s].fill(0); kn.dom[s][e[s]] = 1; }
  kn.ties = {};
}

const intersectKeep = new Uint32Array(KEYS);
let intersectStamp = 0;
function stampKeys(keys) {
  if (++intersectStamp >= 0xffffffff) { intersectKeep.fill(0); intersectStamp = 1; }
  const st = intersectStamp;
  if (Array.isArray(keys) || ArrayBuffer.isView(keys)) {
    for (let i = 0; i < keys.length; i++) intersectKeep[keys[i]] = st;
  } else {
    for (const k of keys) intersectKeep[k] = st;
  }
  return st;
}

function intersectSingle(kn, keys, flat, ties = {}, support = null, preStamp = 0) {
  let moved = false;
  const isMask = !preStamp && keys instanceof Uint8Array && keys.length === KEYS;
  const st = preStamp || (isMask ? 0 : stampKeys(keys));
  const knKeys = kn.keys;
  // A nature-specific hit can tie a defence to the same key's HP.
  const supDef = support?.def;
  const supSpd = support?.spd;
  if (isMask) {
    if (supDef || supSpd) {
      for (let k = 0; k < KEYS; k++) {
        if (!knKeys[k]) continue;
        if (!keys[k] || (supDef && !supDef[KEY_HP[k] * SPAN + KEY_DEF[k]]) || (supSpd && !supSpd[KEY_HP[k] * SPAN + KEY_SPD[k]])) {
          knKeys[k] = 0;
          moved = true;
        }
      }
    } else {
      for (let k = 0; k < KEYS; k++) if (knKeys[k] && !keys[k]) { knKeys[k] = 0; moved = true; }
    }
  } else if (supDef || supSpd) {
    for (let k = 0; k < KEYS; k++) {
      if (!knKeys[k]) continue;
      if (intersectKeep[k] !== st || (supDef && !supDef[KEY_HP[k] * SPAN + KEY_DEF[k]]) || (supSpd && !supSpd[KEY_HP[k] * SPAN + KEY_SPD[k]])) {
        knKeys[k] = 0;
        moved = true;
      }
    }
  } else {
    for (let k = 0; k < KEYS; k++) if (knKeys[k] && intersectKeep[k] !== st) { knKeys[k] = 0; moved = true; }
  }
  for (const s of FLAT) {
    const allowed = support?.[s];
    const dom = kn.dom[s];
    const f = flat[s];
    for (let v = 0; v < SPAN; v++) if (dom[v] && (!f[v] || (allowed && !allowed[v]))) { dom[v] = 0; moved = true; }
  }
  kn.ties ||= {};
  for (const [s, tie] of Object.entries(ties || {})) {
    const mine = kn.ties[s];
    if (!mine) { kn.ties[s] = tie.slice(); moved = true; continue; }
    const pair = s.includes('|');
    for (let i = 0; i < mine.length; i++) {
      const both = (mine[i] & tie[i]) >>> 0;
      if (both === mine[i]) continue;
      if (pair || knKeys[i >> 1]) moved = true;
      mine[i] = both;
    }
  }
  if (ties?.[KEYED] && intersectKeyed(kn, ties[KEYED])) moved = true;
  return moved;
}

/** Narrow `kn` to what a pass left alive. Returns whether anything moved. */
export function intersectKnowledge(kn, keys, flat, ties = {}, natures = null, natureSupport = null) {
  if (!kn.natures) return intersectSingle(kn, keys, flat, ties);
  let moved = false;
  if (natures) {
    for (const [n, sub] of kn.natures) {
      const other = natures.get(n);
      if (!other) {
        if (sub.keys.indexOf(1) >= 0 || FLAT.some(s => sub.dom[s].indexOf(1) >= 0)) {
          sub.keys.fill(0);
          for (const s of FLAT) sub.dom[s].fill(0);
          sub.ties = {};
          moved = true;
        }
      } else {
        moved = intersectSingle(sub, other.keys, other.dom, other.ties) || moved;
      }
    }
  } else {
    const preStamp = keys instanceof Uint8Array && keys.length === KEYS ? 0 : stampKeys(keys);
    for (const [n, sub] of kn.natures) moved = intersectSingle(sub, keys, flat, ties, natureSupport?.get(n), preStamp) || moved;
  }
  if (moved) syncKnowledge(kn);
  return moved;
}

/** Which totals a set of stats can reach, one surviving value from each. */
function reach(masks) {
  let out = Uint8Array.of(1);
  for (const mask of masks) {
    const next = new Uint8Array(out.length + mask.length - 1);
    for (let t = 0; t < out.length; t++) {
      if (!out[t]) continue;
      for (let v = 0; v < mask.length; v++) if (mask[v]) next[t + v] = 1;
    }
    out = next;
  }
  return out;
}

// Keys sorted by ascending KEY_SUM so !spent budget checks find min/max key
// sums in O(1) expected time instead of scanning all 35,937 keys.
const KEYS_BY_SUM = (() => {
  const maxS = 3 * (SPAN - 1);
  const cnt = new Int32Array(maxS + 1);
  for (let k = 0; k < KEYS; k++) cnt[KEY_SUM[k]]++;
  const off = new Int32Array(maxS + 1);
  for (let s = 1; s <= maxS; s++) off[s] = off[s - 1] + cnt[s - 1];
  const out = new Int32Array(KEYS);
  for (let k = 0; k < KEYS; k++) out[off[KEY_SUM[k]]++] = k;
  return out;
})();

function budgetTestFromMask(mask, dom, spent) {
  if (!spent) {
    const firstOf = (arr) => {
      for (let v = 0; v < SPAN; v++) if (arr[v]) return v;
      return -1;
    };
    const m0 = firstOf(dom.atk);
    const m1 = firstOf(dom.spa);
    const m2 = firstOf(dom.spe);
    let minKey = -1;
    for (let i = 0; i < KEYS; i++) {
      const k = KEYS_BY_SUM[i];
      if (mask[k]) { minKey = KEY_SUM[k]; break; }
    }
    let maxKey = -1;
    if (minKey >= 0) {
      for (let i = KEYS - 1; i >= 0; i--) {
        const k = KEYS_BY_SUM[i];
        if (mask[k]) { maxKey = KEY_SUM[k]; break; }
      }
    }
    const flatOk = m0 >= 0 && m1 >= 0 && m2 >= 0;
    const maxOkKeySum = flatOk ? BUDGET - (m0 + m1 + m2) : -1;
    const anyKeyCut = maxKey > maxOkKeySum;
    const keyOkBySum = new Uint8Array(3 * (SPAN - 1) + 1);
    if (flatOk) {
      const lim = Math.min(maxOkKeySum, keyOkBySum.length - 1);
      for (let s = 0; s <= lim; s++) keyOkBySum[s] = 1;
    }
    const max0 = (minKey >= 0 && m1 >= 0 && m2 >= 0) ? BUDGET - minKey - m1 - m2 : -1;
    const max1 = (minKey >= 0 && m0 >= 0 && m2 >= 0) ? BUDGET - minKey - m0 - m2 : -1;
    const max2 = (minKey >= 0 && m0 >= 0 && m1 >= 0) ? BUDGET - minKey - m0 - m1 : -1;
    return {
      anyKeyCut,
      keyOkBySum,
      flat: [v => v <= max0, v => v <= max1, v => v <= max2],
    };
  }
  const keySums = new Uint8Array(3 * (SPAN - 1) + 1);
  for (let k = 0; k < KEYS; k++) if (mask[k]) keySums[KEY_SUM[k]] = 1;
  const within = (sums) => {
    return need => need >= 0 && need < sums.length && sums[need] === 1;
  };
  const flatFits = within(reach(FLAT.map(s => dom[s])));
  const keyOkBySum = new Uint8Array(3 * (SPAN - 1) + 1);
  let anyKeyCut = false;
  for (let s = 0; s < keySums.length; s++) {
    if (!keySums[s]) continue;
    if (flatFits(BUDGET - s)) keyOkBySum[s] = 1;
    else anyKeyCut = true;
  }
  return {
    anyKeyCut,
    keyOkBySum,
    flat: FLAT.map((s, j) => {
      const rest = within(reach([keySums, ...FLAT.filter((_, i) => i !== j).map(x => dom[x])]));
      return v => rest(BUDGET - v);
    }),
  };
}
function budgetTest(keys, dom, spent) {
  const keySums = new Uint8Array(3 * (SPAN - 1) + 1);
  for (const k of keys) keySums[KEY_SUM[k]] = 1;
  const within = (sums) => {
    if (spent) return need => need >= 0 && need < sums.length && sums[need] === 1;
    const upTo = new Uint8Array(sums.length);
    for (let t = 0, any = 0; t < sums.length; t++) { any |= sums[t]; upTo[t] = any; }
    return need => need >= 0 && upTo[Math.min(need, sums.length - 1)] === 1;
  };
  const flatFits = within(reach(FLAT.map(s => dom[s])));
  return {
    key: k => flatFits(BUDGET - KEY_SUM[k]),
    flat: FLAT.map((s, j) => {
      const rest = within(reach([keySums, ...FLAT.filter((_, i) => i !== j).map(x => dom[x])]));
      return v => rest(BUDGET - v);
    }),
  };
}

/**
 * `budgetTest` where ties hold: a key fits if some choice of flat values it
 * allows fits the budget beside it, and a flat value fits if some key allows
 * it with the rest fitting. With one tie on a key this is read off the sums of
 * the untied stats; with more, or a pair tie, each distinct set of choices
 * the keys allow is enumerated once, for the totals each value reaches.
 */
// Which keys a `tiedBudget` call kept, marked with the call's own stamp: its
// answer holds until the next call, and every caller reads it before then.
const keyOkStamps = new Uint32Array(KEYS);
let keyOkStamp = 0;

function tiedBudget(keys, dom, ties, spent) {
  const tied = FLAT.filter(s => ties[s]);
  const pairs = pairsOf(ties);
  const keyed = keyedOf(ties);
  const words = FLAT.map(s => maskWords(dom[s]));
  if (++keyOkStamp >= 0xffffffff) { keyOkStamps.fill(0); keyOkStamp = 1; }
  const stampOf = keyOkStamp;
  const flatOk = Object.fromEntries(FLAT.map(s => [s, new Uint8Array(SPAN)]));
  const fit = (total, room) => (spent ? total === room : total <= room);
  if (tied.length === 1 && !pairs.length && !keyed.length) {
    const t = tied[0];
    const free = FLAT.filter(x => x !== t);
    const vals = Object.fromEntries(free.map(x => [x, aliveOf(dom[x])]));
    if (free.some(x => !vals[x].length)) return { key: () => false, flat: FLAT.map(() => () => false) };
    // Every total the two untied stats reach, and each one's with the other's.
    const both = reach(free.map(x => dom[x]));
    const other = Object.fromEntries(free.map((x, i) => [x, reach([dom[free[1 - i]]])]));
    // Whether some total `totals` reaches, added to `base`, fits `room`: within
    // it, the least total does; spent to the point, the one total that lands
    // on it.
    const least = totals => totals.indexOf(1);
    const lowBoth = least(both);
    const lowOther = Object.fromEntries(free.map(x => [x, least(other[x])]));
    const fitsWith = (totals, low, base, room) => {
      if (!spent) return low >= 0 && base + low <= room;
      const need = room - base;
      return need >= 0 && need < totals.length && totals[need] === 1;
    };
    // Which tied values fit each room beside the untied stats: precomputed as a
    // bitmask per room so every key tests all 33 values at once, and the untied
    // stats are marked once per (room, value) that any surviving key reached.
    const j = FLAT.indexOf(t);
    const tie = ties[t];
    const w0 = words[j][0];
    const w1 = words[j][1] & 1;
    const fitLo = new Uint32Array(BUDGET + 1);
    const fitHi = new Uint8Array(BUDGET + 1);
    for (let room = 0; room <= BUDGET; room++) {
      let lo = 0;
      for (let v = 0; v < 32; v++) if (fitsWith(both, lowBoth, v, room)) lo |= 1 << v;
      fitLo[room] = lo >>> 0;
      if (fitsWith(both, lowBoth, 32, room)) fitHi[room] = 1;
    }
    const roomLo = new Uint32Array(BUDGET + 1);
    const roomHi = new Uint8Array(BUDGET + 1);
    for (const k of keys) {
      const room = BUDGET - KEY_SUM[k];
      if (room < 0) continue;
      const lo = (tie[2 * k] & w0 & fitLo[room]) >>> 0;
      const hi = tie[2 * k + 1] & w1 & fitHi[room];
      if (lo === 0 && hi === 0) continue;
      keyOkStamps[k] = stampOf;
      roomLo[room] = (roomLo[room] | lo) >>> 0;
      roomHi[room] |= hi;
    }
    for (let room = 0; room <= BUDGET; room++) {
      const rLo = roomLo[room];
      const rHi = roomHi[room];
      if (rLo === 0 && rHi === 0) continue;
      for (let v = 0; v < SPAN; v++) {
        if (!(v < 32 ? (rLo >>> v) & 1 : rHi & 1)) continue;
        flatOk[t][v] = 1;
        for (const x of free) {
          for (const w of vals[x]) {
            if (!flatOk[x][w] && fitsWith(other[x], lowOther[x], v + w, room)) flatOk[x][w] = 1;
          }
        }
      }
    }
  } else {
    // Per signature, the totals the whole choices reach, and each flat value's
    // own; per signature and room, what fits.
    const TOTALS = 3 * (SPAN - 1) + 1;
    const rows = pairRows(pairs);
    const memo = new Map();
    for (const k of keys) {
      const room = BUDGET - KEY_SUM[k];
      if (room < 0) continue;
      const sig = sigFor(k, ties, words) + keyedSig(keyed, k);
      let by = memo.get(sig);
      if (!by) {
        const { lists } = listsFor(k, dom, ties, words);
        const vals = FLAT.map(x => lists[x] || aliveOf(dom[x]));
        if (!spent) {
          let minAny = TOTALS;
          const minAt = [new Uint8Array(SPAN).fill(TOTALS), new Uint8Array(SPAN).fill(TOTALS), new Uint8Array(SPAN).fill(TOTALS)];
          eachTriple(vals, keyedRows(rows, keyed, k), (a, b, c) => {
            const t = a + b + c;
            if (t < minAny) minAny = t;
            if (t < minAt[0][a]) minAt[0][a] = t;
            if (t < minAt[1][b]) minAt[1][b] = t;
            if (t < minAt[2][c]) minAt[2][c] = t;
          });
          by = { minAny, minAt, rooms: new Map() };
        } else {
          const any = new Uint8Array(TOTALS);
          const at = FLAT.map(() => new Array(SPAN).fill(null));
          eachTriple(vals, keyedRows(rows, keyed, k), (a, b, c) => {
            const t = a + b + c;
            any[t] = 1;
            (at[0][a] ||= new Uint8Array(TOTALS))[t] = 1;
            (at[1][b] ||= new Uint8Array(TOTALS))[t] = 1;
            (at[2][c] ||= new Uint8Array(TOTALS))[t] = 1;
          });
          by = { any, at, rooms: new Map() };
        }
        memo.set(sig, by);
      }
      let ok = by.rooms.get(room);
      if (ok === undefined) {
        if (!spent) {
          ok = by.minAny <= room;
          by.rooms.set(room, ok);
          if (ok) {
            for (let j = 0; j < 3; j++) {
              const x = FLAT[j];
              const m = by.minAt[j];
              const fo = flatOk[x];
              for (let w = 0; w < SPAN; w++) if (m[w] <= room) fo[w] = 1;
            }
          }
        } else {
          ok = room < TOTALS && by.any[room] === 1;
          by.rooms.set(room, ok);
          if (ok) {
            for (let j = 0; j < 3; j++) {
              const x = FLAT[j];
              const a = by.at[j];
              const fo = flatOk[x];
              for (let w = 0; w < SPAN; w++) if (a[w] && a[w][room] === 1) fo[w] = 1;
            }
          }
        }
      }
      if (ok) keyOkStamps[k] = stampOf;
    }
  }
  return { key: k => keyOkStamps[k] === stampOf, flat: FLAT.map(x => v => flatOk[x][v] === 1) };
}

function uniteSingleKnowledge(kn, other) {
  const tied = new Set([...Object.keys(kn.ties || {}), ...Object.keys(other.ties || {})]);
  const ties = {};
  for (const s of [...tied].filter(n => n.includes('|'))) {
    const [a, b] = s.split('|');
    const m = new Uint8Array(SPAN * SPAN);
    for (const src of [kn, other]) {
      const own = src.ties?.[s];
      for (let x = 0; x < SPAN; x++) {
        for (let y = 0; y < SPAN; y++) if (src.dom[a][x] && src.dom[b][y] && (!own || own[x * SPAN + y])) m[x * SPAN + y] = 1;
      }
    }
    ties[s] = m;
  }
  for (const s of [...tied].filter(n => !n.includes('|'))) {
    const tie = newTie();
    for (const src of [kn, other]) {
      const [lo, hi] = maskWords(src.dom[s]);
      const own = src.ties?.[s];
      for (let k = 0; k < KEYS; k++) {
        if (!src.keys[k]) continue;
        tie[2 * k] |= own ? own[2 * k] & lo : lo;
        tie[2 * k + 1] |= own ? own[2 * k + 1] & hi : hi;
      }
    }
    ties[s] = tie;
  }
  const keyedNames = new Set([...Object.keys(kn.ties?.[KEYED] || {}), ...Object.keys(other.ties?.[KEYED] || {})]);
  if (keyedNames.size) {
    const outKeyed = {};
    for (const name of keyedNames) {
      const [a, b] = name.split('|');
      const aMask = [maskWords(kn.dom[a]), maskWords(other.dom[a])];
      const bMask = [maskWords(kn.dom[b]), maskWords(other.dom[b])];
      const srcs = [kn, other];
      const globalPair = ties[name];
      const at = new Uint16Array(KEYS);
      const tables = [null];
      const ids = new Map();
      const memo = new Map();
      let anyKeyed = false;
      for (let k = 0; k < KEYS; k++) {
        const k0 = kn.keys[k];
        const k1 = other.keys[k];
        if (!k0 && !k1) continue;
        const t0 = k0 ? (kn.ties?.[KEYED]?.[name]?.at[k] || 0) : -1;
        const t1 = k1 ? (other.ties?.[KEYED]?.[name]?.at[k] || 0) : -1;
        // If neither surviving side restricts this key via keyed pair tie, skip unless one side has a tighter key/pair tie.
        if (t0 <= 0 && t1 <= 0 && (!k0 || !k1)) continue;
        const sig = `${t0}|${t1}|${k0 ? `${kn.ties?.[a]?.[2 * k] ?? -1},${kn.ties?.[a]?.[2 * k + 1] ?? -1},${kn.ties?.[b]?.[2 * k] ?? -1},${kn.ties?.[b]?.[2 * k + 1] ?? -1}` : 'x'}|${k1 ? `${other.ties?.[a]?.[2 * k] ?? -1},${other.ties?.[a]?.[2 * k + 1] ?? -1},${other.ties?.[b]?.[2 * k] ?? -1},${other.ties?.[b]?.[2 * k + 1] ?? -1}` : 'x'}`;
        let id = memo.get(sig);
        if (id === undefined) {
          const table = new Uint32Array(2 * SPAN);
          for (let si = 0; si < 2; si++) {
            const src = srcs[si];
            if (!src.keys[k]) continue;
            const ta = src.ties?.[a];
            const tb = src.ties?.[b];
            const xLo = ta ? (ta[2 * k] & aMask[si][0]) >>> 0 : aMask[si][0];
            const xHi = ta ? ta[2 * k + 1] & aMask[si][1] : aMask[si][1];
            const yLo = tb ? (tb[2 * k] & bMask[si][0]) >>> 0 : bMask[si][0];
            const yHi = tb ? tb[2 * k + 1] & bMask[si][1] : bMask[si][1];
            const gp = src.ties?.[name];
            const kt = src.ties?.[KEYED]?.[name];
            const ktab = kt && kt.at[k] ? kt.tables[kt.at[k]] : null;
            for (const x of wordValues(xLo, xHi)) {
              let lo = yLo;
              let hi = yHi;
              if (gp) {
                let plo = 0;
                let phi = 0;
                const off = x * SPAN;
                for (let y = 0; y < 32; y++) if (gp[off + y]) plo |= 1 << y;
                if (gp[off + 32]) phi = 1;
                lo &= plo;
                hi &= phi;
              }
              if (ktab) {
                lo &= ktab[2 * x];
                hi &= ktab[2 * x + 1];
              }
              table[2 * x] = (table[2 * x] | lo) >>> 0;
              table[2 * x + 1] |= hi;
            }
          }
          // Check whether `table` is strictly tighter than unioned key ties + global pair tie.
          const uALo = ties[a] ? ties[a][2 * k] : ((aMask[0][0] | aMask[1][0]) >>> 0);
          const uAHi = ties[a] ? ties[a][2 * k + 1] : (aMask[0][1] | aMask[1][1]);
          const uBLo = ties[b] ? ties[b][2 * k] : ((bMask[0][0] | bMask[1][0]) >>> 0);
          const uBHi = ties[b] ? ties[b][2 * k + 1] : (bMask[0][1] | bMask[1][1]);
          let tighter = false;
          for (const x of wordValues(uALo, uAHi)) {
            let expLo = uBLo;
            let expHi = uBHi;
            if (globalPair) {
              let plo = 0;
              let phi = 0;
              const off = x * SPAN;
              for (let y = 0; y < 32; y++) if (globalPair[off + y]) plo |= 1 << y;
              if (globalPair[off + 32]) phi = 1;
              expLo &= plo;
              expHi &= phi;
            }
            if ((expLo & ~table[2 * x]) || (expHi & ~table[2 * x + 1])) { tighter = true; break; }
          }
          if (!tighter) {
            id = 0;
          } else {
            const tsig = table.join(',');
            id = ids.get(tsig);
            if (id === undefined && tables.length < MAX_KEYED_TABLES) {
              id = tables.length;
              tables.push(table);
              ids.set(tsig, id);
            }
            if (id === undefined) id = 0;
          }
          memo.set(sig, id);
        }
        if (id) { at[k] = id; anyKeyed = true; }
      }
      if (anyKeyed) outKeyed[name] = { at, tables };
    }
    if (Object.keys(outKeyed).length) ties[KEYED] = outKeyed;
  }
  for (let k = 0; k < KEYS; k++) if (other.keys[k]) kn.keys[k] = 1;
  for (const s of FLAT) for (let v = 0; v < SPAN; v++) if (other.dom[s][v]) kn.dom[s][v] = 1;
  kn.ties = ties;
}

/**
 * Every spread `other` leaves added to `kn`, a stat at a time: it holds every
 * spread either leaves, and can hold more. A tie either holds is kept, as what
 * each key allows in one or the other.
 */
export function uniteKnowledge(kn, other) {
  if (kn.natures && other.natures) {
    for (const [n, sub] of other.natures) {
      if (kn.natures.has(n)) uniteSingleKnowledge(kn.natures.get(n), sub);
      else kn.natures.set(n, cloneSingle(sub));
    }
    syncKnowledge(kn);
    return;
  }
  if (kn.natures && other.nature) {
    const nat = canonicalNatureName(other.nature);
    if (kn.natures.has(nat)) uniteSingleKnowledge(kn.natures.get(nat), other);
    else kn.natures.set(nat, cloneSingle({ ...other, nature: nat }));
    syncKnowledge(kn);
    return;
  }
  uniteSingleKnowledge(kn, other);
}

function tightenSingle(kn) {
  let moved = false;
  for (let round = 0; round < 8; round++) {
    if (!kn.keys.includes(1) || FLAT.some(s => !kn.dom[s].includes(1))) {
      const any = kn.keys.includes(1) || FLAT.some(s => kn.dom[s].includes(1));
      kn.keys.fill(0);
      for (const s of FLAT) kn.dom[s].fill(0);
      return moved || any;
    }
    let changed = false;
    const tied = hasTies(kn.ties);
    if (!tied) {
      const fits = budgetTestFromMask(kn.keys, kn.dom, kn.spent);
      if (fits.anyKeyCut) {
        const okBySum = fits.keyOkBySum;
        for (let k = 0; k < KEYS; k++) if (kn.keys[k] && !okBySum[KEY_SUM[k]]) { kn.keys[k] = 0; changed = true; }
      }
      for (const [j, s] of FLAT.entries()) {
        for (let v = 0; v < SPAN; v++) if (kn.dom[s][v] && !fits.flat[j](v)) { kn.dom[s][v] = 0; changed = true; }
      }
      if (!changed) break;
      moved = true;
      continue;
    }
    const keys = maskKeys(kn.keys);
    if (tied) {
      const sup = supported(keys, kn.dom, kn.ties);
      if (sup.keys.length < keys.length) {
        const keep = new Uint8Array(KEYS);
        for (const k of sup.keys) keep[k] = 1;
        for (const k of keys) if (!keep[k]) { kn.keys[k] = 0; changed = true; }
      }
      for (const s of FLAT) {
        for (let v = 0; v < SPAN; v++) if (kn.dom[s][v] && !sup.dom[s][v]) { kn.dom[s][v] = 0; changed = true; }
      }
      if (changed) { moved = true; continue; }
    }
    const fits = tied ? tiedBudget(keys, kn.dom, kn.ties, kn.spent) : budgetTest(keys, kn.dom, kn.spent);
    for (const k of keys) if (!fits.key(k)) { kn.keys[k] = 0; changed = true; }
    for (const [j, s] of FLAT.entries()) {
      for (let v = 0; v < SPAN; v++) if (kn.dom[s][v] && !fits.flat[j](v)) { kn.dom[s][v] = 0; changed = true; }
    }
    if (!changed) break;
    moved = true;
  }
  return moved;
}

/**
 * The 66-point budget and the ties, pushed through every stat: a value that
 * cannot fit beside any surviving choice for everything else is gone.
 */
export function tighten(kn) {
  if (!kn.natures) return tightenSingle(kn);
  let moved = false;
  for (const sub of kn.natures.values()) moved = tightenSingle(sub) || moved;
  syncKnowledge(kn);
  return moved;
}

const natureTableKeys = new WeakMap();
const natureTableKey = tables => {
  if (!tables) return '';
  let key = natureTableKeys.get(tables);
  if (key === undefined) {
    key = Object.keys(tables).sort().map(n => `${n}:${tables[n]}`).join(';');
    natureTableKeys.set(tables, key);
  }
  return key;
};

const orderKeyCache = new WeakMap();
export function speedOrderKey(o, byTurn = false) {
  let base = orderKeyCache.get(o);
  if (base === undefined) {
    const nature = o.tfByNature || o.tsByNature ? `|${natureTableKey(o.tfByNature)}|${natureTableKey(o.tsByNature)}` : '';
    base = `${o.fast}|${o.slow}|${o.strict ? '>' : '>='}|${o.tf}|${o.ts}${nature}`;
    orderKeyCache.set(o, base);
  }
  return byTurn ? `${base}|${o.turn}` : base;
}

const hasAnyTie = (t) => {
  if (!t) return false;
  if (t[KEYED]) return true;
  for (const k in t) if (t[k]) return true;
  return false;
};

/**
 * Lightweight per-nature Speed view of `kn` intersected with `(keys, flat, ties)`,
 * for `applySpeed` which only reads back the union `dom.spe`. Avoids cloning or
 * scanning 35,937-byte key arrays across all 25 natures unless a nature actually
 * narrows and has ties.
 */
export function intersectSpeByNature(kn, keys, flat, ties = {}) {
  const isMask = keys instanceof Uint8Array && keys.length === KEYS;
  const recHasTies = hasAnyTie(ties);
  const fSpe = flat.spe;
  let preStamp = 0;
  const outNatures = new Map();
  for (const [nat, sub] of kn.natures) {
    const sSpe = sub.dom.spe;
    let anySpe = false;
    for (let v = 0; v < SPAN; v++) if (sSpe[v] && fSpe[v]) { anySpe = true; break; }
    if (!anySpe) continue;
    const sKeys = sub.keys;
    let anyKey = false;
    if (isMask) {
      for (let k = 0; k < KEYS; k++) if (sKeys[k] && keys[k]) { anyKey = true; break; }
    } else {
      for (let i = 0; i < keys.length; i++) if (sKeys[keys[i]]) { anyKey = true; break; }
    }
    if (!anyKey) continue;
    const spe = new Uint8Array(SPAN);
    for (let v = 0; v < SPAN; v++) if (sSpe[v] && fSpe[v]) spe[v] = 1;
    let lazyCopy = null;
    const tightenLazy = () => {
      if (!recHasTies && !hasAnyTie(sub.ties)) {
        const sAtk = sub.dom.atk;
        const fAtk = flat.atk;
        const sSpa = sub.dom.spa;
        const fSpa = flat.spa;
        if (!sub.spent) {
          let minA = SPAN;
          for (let v = 0; v < SPAN; v++) if (sAtk[v] && fAtk[v]) { minA = v; break; }
          if (minA === SPAN) { spe.fill(0); return; }
          let minS = SPAN;
          for (let v = 0; v < SPAN; v++) if (sSpa[v] && fSpa[v]) { minS = v; break; }
          if (minS === SPAN) { spe.fill(0); return; }
          let minK = BUDGET + 1;
          if (isMask) {
            for (let k = 0; k < KEYS; k++) {
              if (sKeys[k] && keys[k]) {
                const ks = KEY_SUM[k];
                if (ks < minK) { minK = ks; if (minK === 0) break; }
              }
            }
          } else {
            for (let i = 0; i < keys.length; i++) {
              const k = keys[i];
              if (sKeys[k]) {
                const ks = KEY_SUM[k];
                if (ks < minK) { minK = ks; if (minK === 0) break; }
              }
            }
          }
          const maxSpe = BUDGET - minK - minA - minS;
          for (let v = Math.max(0, maxSpe + 1); v < SPAN; v++) spe[v] = 0;
          if (maxSpe < 0) spe.fill(0);
          return;
        }
      }
      if (!lazyCopy) {
        lazyCopy = cloneSingle(sub);
        if (!isMask && !preStamp) preStamp = stampKeys(keys);
        intersectSingle(lazyCopy, keys, flat, ties, null, preStamp);
      }
      lazyCopy.dom.spe.set(spe);
      tightenSingle(lazyCopy);
      if (!lazyCopy.keys.includes(1)) spe.fill(0);
      else spe.set(lazyCopy.dom.spe);
    };
    outNatures.set(nat, { dom: { spe }, _speOnly: true, _tightenLazy: tightenLazy });
  }
  const domSpe = new Uint8Array(SPAN);
  for (const s of outNatures.values()) {
    const sp = s.dom.spe;
    for (let v = 0; v < SPAN; v++) if (sp[v]) domSpe[v] = 1;
  }
  return { natures: outNatures, dom: { spe: domSpe }, _speOnly: true };
}

/**
 * Speed orders kept from earlier rounds, each `{ fast, slow, tf, ts }` as
 * evidence.mjs hands them on: the ids of the Pokemon whose Stat Points the two
 * speeds stand on, and each one's speed at every Speed Stat Point at that
 * sort. Bounds each Speed by the other the way speed.mjs does, all of them
 * again until none moves: an order between two Pokemon holds whatever was
 * guessed, so it is kept beside them, not only as the bounds it left on each
 * - a tie needs both orders at once, and a guess can rebuild only one of the
 * two lines that prove it. Returns whether anything went.
 */
export function orderSpeeds(map, orders) {
  const sliceCache = new Map();
  const buildSlices = (kn) => {
    if (!kn) return null;
    if (!kn.natures) return kn.dom?.spe ? [{ sub: null, dom: kn.dom.spe, nat: kn.nature ? canonicalNatureName(kn.nature) : null }] : null;
    const out = [];
    for (const [nat, sub] of kn.natures) {
      if ((sub._speOnly || sub.keys.includes(1)) && sub.dom.spe.includes(1)) out.push({ sub, dom: sub.dom.spe, nat });
    }
    return out;
  };
  const slicesFor = (kn) => {
    if (!kn) return null;
    let list = sliceCache.get(kn);
    if (list === undefined) {
      list = buildSlices(kn);
      sliceCache.set(kn, list);
      return list;
    }
    if (!list || !kn.natures) return list;
    let w = 0;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.dom.includes(1) && (s.sub._speOnly || s.sub.keys.includes(1))) list[w++] = s;
    }
    list.length = w;
    return list;
  };
  const tableFor = (nat, table, byNature) => (nat && byNature?.[nat]) || table;
  const tightenSub = (sub, kn) => {
    if (sub._speOnly) sub._tightenLazy();
    else tightenSingle(sub);
    touched.add(kn);
  };
  const self = [];
  const byPair = new Map();
  const seenRule = new Set();
  for (const o of orders) {
    if (!o.tf || !o.ts) continue;
    const rk = speedOrderKey(o);
    if (seenRule.has(rk)) continue;
    seenRule.add(rk);
    if (o.fast === o.slow) { self.push(o); continue; }
    const [a, b] = o.fast < o.slow ? [o.fast, o.slow] : [o.slow, o.fast];
    let entry = byPair.get(`${a}|${b}`);
    if (!entry) { entry = { a, b, rules: [] }; byPair.set(`${a}|${b}`, entry); }
    entry.rules.push(o);
  }
  let any = false;
  const touched = new Set();
  for (const { fast, tf, ts, tfByNature, tsByNature, strict } of self) {
    const fKn = map.get(fast);
    const slices = slicesFor(fKn);
    if (!slices) continue;
    for (const { sub, dom, nat } of slices) {
      const tFast = tableFor(nat, tf, tfByNature);
      const tSlow = tableFor(nat, ts, tsByNature);
      let subMoved = false;
      for (let v = 0; v < SPAN; v++) {
        if (dom[v] && (strict ? tFast[v] <= tSlow[v] : tFast[v] < tSlow[v])) { dom[v] = 0; any = true; subMoved = true; }
      }
      if (subMoved && sub) tightenSub(sub, fKn);
    }
  }
  const tblIds = new WeakMap();
  let nextTblId = 1;
  const tid = (t) => {
    let id = tblIds.get(t);
    if (id === undefined) { id = nextTblId++; tblIds.set(t, id); }
    return id;
  };
  for (let moved = true; moved;) {
    moved = false;
    for (const { a, b, rules } of byPair.values()) {
      const aKn = map.get(a);
      const bKn = map.get(b);
      const saList = slicesFor(aKn);
      const sbList = slicesFor(bKn);
      if (!saList || !sbList) continue;
      if (rules.length === 1) {
        const { fast, tf, ts, tfByNature, tsByNature, strict } = rules[0];
        const [fKn, sKn, fList, sList] = fast === a ? [aKn, bKn, saList, sbList] : [bKn, aKn, sbList, saList];
        let maxFast = -Infinity;
        let minSlow = Infinity;
        for (let i = 0; i < fList.length; i++) {
          const { dom, nat } = fList[i];
          const t = tableFor(nat, tf, tfByNature);
          for (let v = 0; v < SPAN; v++) if (dom[v] && t[v] > maxFast) maxFast = t[v];
        }
        for (let i = 0; i < sList.length; i++) {
          const { dom, nat } = sList[i];
          const t = tableFor(nat, ts, tsByNature);
          for (let v = 0; v < SPAN; v++) if (dom[v] && t[v] < minSlow) minSlow = t[v];
        }
        for (let i = 0; i < fList.length; i++) {
          const { sub, dom, nat } = fList[i];
          const t = tableFor(nat, tf, tfByNature);
          let subMoved = false;
          for (let v = 0; v < SPAN; v++) {
            if (dom[v] && (strict ? t[v] <= minSlow : t[v] < minSlow)) { dom[v] = 0; moved = true; subMoved = true; }
          }
          if (subMoved && sub) tightenSub(sub, fKn);
        }
        for (let i = 0; i < sList.length; i++) {
          const { sub, dom, nat } = sList[i];
          const t = tableFor(nat, ts, tsByNature);
          let subMoved = false;
          for (let v = 0; v < SPAN; v++) {
            if (dom[v] && (strict ? t[v] >= maxFast : t[v] > maxFast)) { dom[v] = 0; moved = true; subMoved = true; }
          }
          if (subMoved && sub) tightenSub(sub, sKn);
        }
        continue;
      }
      const nr = rules.length;
      const aIsFast = new Uint8Array(nr);
      const stricts = new Uint8Array(nr);
      for (let r = 0; r < nr; r++) {
        aIsFast[r] = rules[r].fast === a ? 1 : 0;
        stricts[r] = rules[r].strict ? 1 : 0;
      }
      const groupSlices = (list, isA) => {
        const gMap = new Map();
        const groups = [];
        for (let idx = 0; idx < list.length; idx++) {
          const s = list[idx];
          const dom = s.dom;
          let dLo = 0;
          for (let v = 0; v < 32; v++) if (dom[v]) dLo |= (1 << v);
          const dHi = dom[32] ? 1 : 0;
          const tbls = new Array(nr);
          let sig = `${dLo}:${dHi}`;
          for (let r = 0; r < nr; r++) {
            const o = rules[r];
            const t = (isA ? aIsFast[r] : !aIsFast[r])
              ? tableFor(s.nat, o.tf, o.tfByNature)
              : tableFor(s.nat, o.ts, o.tsByNature);
            tbls[r] = t;
            sig += `|${tid(t)}`;
          }
          let grp = gMap.get(sig);
          if (!grp) {
            const vals = [];
            for (let v = 0; v < SPAN; v++) if (dom[v]) vals.push(v);
            grp = { vals, tbls, members: [], ok: new Uint8Array(SPAN) };
            gMap.set(sig, grp);
            groups.push(grp);
          }
          grp.members.push(idx);
        }
        return groups;
      };
      const gaList = groupSlices(saList, true);
      const gbList = groupSlices(sbList, false);
      for (let ga = 0; ga < gaList.length; ga++) {
        const A = gaList[ga];
        const aVals = A.vals;
        const tA = A.tbls;
        const okA = A.ok;
        for (let gb = 0; gb < gbList.length; gb++) {
          const B = gbList[gb];
          const bVals = B.vals;
          const tB = B.tbls;
          const okB = B.ok;
          for (let ai = 0; ai < aVals.length; ai++) {
            const va = aVals[ai];
            const aDone = okA[va];
            for (let bi = 0; bi < bVals.length; bi++) {
              const vb = bVals[bi];
              if (aDone && okB[vb]) continue;
              let ok = true;
              for (let r = 0; r < nr; r++) {
                const av = tA[r][va];
                const bv = tB[r][vb];
                if (aIsFast[r]) {
                  if (stricts[r] ? av <= bv : av < bv) { ok = false; break; }
                } else if (stricts[r] ? bv <= av : bv < av) { ok = false; break; }
              }
              if (ok) { okA[va] = 1; okB[vb] = 1; }
            }
          }
        }
      }
      for (let ga = 0; ga < gaList.length; ga++) {
        const { members, ok } = gaList[ga];
        for (let mi = 0; mi < members.length; mi++) {
          const { sub, dom } = saList[members[mi]];
          let subMoved = false;
          for (let v = 0; v < SPAN; v++) {
            if (dom[v] && !ok[v]) { dom[v] = 0; moved = true; subMoved = true; }
          }
          if (subMoved && sub) tightenSub(sub, aKn);
        }
      }
      for (let gb = 0; gb < gbList.length; gb++) {
        const { members, ok } = gbList[gb];
        for (let mi = 0; mi < members.length; mi++) {
          const { sub, dom } = sbList[members[mi]];
          let subMoved = false;
          for (let v = 0; v < SPAN; v++) {
            if (dom[v] && !ok[v]) { dom[v] = 0; moved = true; subMoved = true; }
          }
          if (subMoved && sub) tightenSub(sub, bKn);
        }
      }
    }
    any = any || moved;
  }
  for (const kn of touched) {
    if (kn._speOnly) {
      const domSpe = kn.dom.spe;
      domSpe.fill(0);
      for (const s of kn.natures.values()) {
        const sp = s.dom.spe;
        for (let v = 0; v < SPAN; v++) if (sp[v]) domSpe[v] = 1;
      }
    } else {
      syncKnowledge(kn);
    }
  }
  return any;
}

/** How many ways each total can be made, one value from each list. */
function sums(lists) {
  let out = Float64Array.of(1);
  for (const list of lists) {
    const next = new Float64Array(out.length + SPAN - 1);
    for (let t = 0; t < out.length; t++) if (out[t]) for (const v of list) next[t + v] += out[t];
    out = next;
  }
  return out;
}

/**
 * How many whole spreads survive: every alive (hp, def, spd) beside every alive
 * (atk, spa, spe) that fits the budget and every tie. `spent` counts the ones
 * using all 66.
 */
export function spreadCount(keys, dom, ties = {}) {
  if (pairsOf(ties).length || ties?.[KEYED]) return pairedCount(keys, dom, ties);
  const tied = FLAT.filter(s => ties?.[s]);
  const flat = sums(FLAT.filter(s => !tied.includes(s)).map(s => aliveOf(dom[s])));
  const upTo = new Float64Array(flat.length);
  let run = 0;
  for (let t = 0; t < flat.length; t++) { run += flat[t]; upTo[t] = run; }
  const words = tied.map(s => maskWords(dom[s]));
  const memo = new Map();
  let total = 0;
  let spent = 0;
  for (const k of keys) {
    const room = BUDGET - KEY_SUM[k];
    if (room < 0) continue;
    if (!tied.length) {
      total += upTo[Math.min(room, flat.length - 1)];
      if (room < flat.length) spent += flat[room];
      continue;
    }
    let sig = `${room}`;
    for (let j = 0; j < tied.length; j++) {
      const t = ties[tied[j]];
      sig += `|${(t[2 * k] & words[j][0]) >>> 0},${t[2 * k + 1] & words[j][1]}`;
    }
    let got = memo.get(sig);
    if (!got) {
      const own = sums(tied.map((s, j) => wordValues((ties[s][2 * k] & words[j][0]) >>> 0, ties[s][2 * k + 1] & words[j][1])));
      got = [0, 0];
      for (let x = 0; x < own.length; x++) {
        if (!own[x] || x > room) continue;
        got[0] += own[x] * upTo[Math.min(room - x, upTo.length - 1)];
        if (room - x < flat.length) got[1] += own[x] * flat[room - x];
      }
      memo.set(sig, got);
    }
    total += got[0];
    spent += got[1];
  }
  return { total, spent };
}

const maskKeysBuf = new Int32Array(KEYS);
export const maskKeys = (mask) => {
  let n = 0;
  for (let k = 0; k < KEYS; k++) if (mask[k]) maskKeysBuf[n++] = k;
  return maskKeysBuf.slice(0, n);
};

/** Signature shared by two keys whose ties allow the same flat values. */
function sigFor(k, ties, words) {
  let sig = '';
  for (let j = 0; j < FLAT.length; j++) {
    const t = ties?.[FLAT[j]];
    if (t) sig += `${(t[2 * k] & words[j][0]) >>> 0}.${t[2 * k + 1] & words[j][1]}|`;
    else sig += '-|';
  }
  return sig;
}

/**
 * The flat values each key allows - its domain, cut by any tie on that key -
 * as lists, with a signature that two keys allowing the same share.
 */
function listsFor(k, dom, ties, words) {
  const lists = {};
  let sig = '';
  for (const [j, s] of FLAT.entries()) {
    if (ties?.[s]) {
      const lo = (ties[s][2 * k] & words[j][0]) >>> 0;
      const hi = ties[s][2 * k + 1] & words[j][1];
      lists[s] = wordValues(lo, hi);
      sig += `${lo}.${hi}|`;
    } else {
      lists[s] = null;
      sig += '-|';
    }
  }
  return { lists, sig };
}

/** For each total of the three flat stats, the whole choices of them every pair tie allows at key `k`. */
function pairedSums(lists, dom, rows) {
  const vals = FLAT.map(s => lists[s] || aliveOf(dom[s]));
  const out = new Float64Array(3 * (SPAN - 1) + 1);
  eachTriple(vals, rows, (x, y, z) => { out[x + y + z]++; });
  return out;
}

/** `spreadCount` with a pair tie: every key's own choices of the flat stats, enumerated. */
function pairedCount(keys, dom, ties) {
  const rows = pairRows(pairsOf(ties));
  const keyed = keyedOf(ties);
  const words = FLAT.map(s => maskWords(dom[s]));
  const memo = new Map();
  let total = 0;
  let spent = 0;
  for (const k of keys) {
    const room = BUDGET - KEY_SUM[k];
    if (room < 0) continue;
    const sig = sigFor(k, ties, words) + keyedSig(keyed, k);
    let by = memo.get(sig);
    if (!by) {
      const { lists } = listsFor(k, dom, ties, words);
      const at = pairedSums(lists, dom, keyedRows(rows, keyed, k));
      const upTo = new Float64Array(at.length);
      let run = 0;
      for (let t = 0; t < at.length; t++) { run += at[t]; upTo[t] = run; }
      by = { at, upTo };
      memo.set(sig, by);
    }
    total += by.upTo[Math.min(room, by.upTo.length - 1)];
    if (room < by.at.length) spent += by.at[room];
  }
  return { total, spent };
}

/** The whole spreads left for one Pokemon, counted the way it is assumed to spend. */
export function spreadsLeft(kn, keys, dom) {
  if (kn.natures && keys === undefined && dom === undefined) {
    let sum = 0;
    for (const sub of kn.natures.values()) sum += spreadsLeft(sub);
    return sum;
  }
  if (keys === undefined && !hasTies(kn.ties)) {
    const d = dom ?? kn.dom;
    const flat = sums(FLAT.map(s => aliveOf(d[s])));
    const upTo = new Float64Array(flat.length);
    let run = 0;
    for (let t = 0; t < flat.length; t++) { run += flat[t]; upTo[t] = run; }
    const mask = kn.keys;
    const last = flat.length - 1;
    let total = 0;
    let spent = 0;
    if (kn.spent) {
      for (let k = 0; k < KEYS; k++) {
        if (!mask[k]) continue;
        const room = BUDGET - KEY_SUM[k];
        if (room >= 0 && room < flat.length) spent += flat[room];
      }
      return spent;
    }
    for (let k = 0; k < KEYS; k++) {
      if (!mask[k]) continue;
      const room = BUDGET - KEY_SUM[k];
      if (room >= 0) total += upTo[room < last ? room : last];
    }
    return total;
  }
  const count = spreadCount(keys ?? maskKeys(kn.keys), dom ?? kn.dom, kn.ties);
  return kn.spent ? count.spent : count.total;
}

/**
 * Which values each stat takes across the whole spreads that survive, and which
 * HP-Defence and HP-Special Defence pairs do, each pair at HP times SPAN plus
 * the other. A value counts only if it fits the budget beside some surviving
 * choice for everything else - the rule `tighten` pushes through, read here
 * without moving anything.
 */
export function valuesOf(keys, dom, spent = false, ties = {}) {
  const values = Object.fromEntries(STAT_IDS.map(s => [s, new Uint8Array(SPAN)]));
  const grids = { def: new Uint8Array(SPAN * SPAN), spd: new Uint8Array(SPAN * SPAN) };
  const { keys: list, dom: flat } = supported(keys, dom, ties);
  if (!list.length || FLAT.some(s => !flat[s].includes(1))) return { values, grids };
  const fits = hasTies(ties) ? tiedBudget(list, flat, ties, spent) : budgetTest(list, flat, spent);
  let any = false;
  for (const k of list) {
    if (!fits.key(k)) continue;
    any = true;
    values.hp[KEY_HP[k]] = 1;
    values.def[KEY_DEF[k]] = 1;
    values.spd[KEY_SPD[k]] = 1;
    grids.def[KEY_HP[k] * SPAN + KEY_DEF[k]] = 1;
    grids.spd[KEY_HP[k] * SPAN + KEY_SPD[k]] = 1;
  }
  if (!any) return { values, grids };
  for (const [j, s] of FLAT.entries()) for (const v of aliveOf(flat[s])) if (fits.flat[j](v)) values[s][v] = 1;
  return { values, grids };
}

function accumulateValues(sub, values, grids) {
  if (sub.keys.indexOf(1) < 0 || FLAT.some(s => sub.dom[s].indexOf(1) < 0)) return;
  if (!hasTies(sub.ties)) {
    const bt = budgetTestFromMask(sub.keys, sub.dom, sub.spent);
    const keyOk = bt.keyOkBySum;
    const mask = sub.keys;
    let any = false;
    const vHp = values.hp, vDef = values.def, vSpd = values.spd, gDef = grids.def, gSpd = grids.spd;
    for (let k = 0; k < KEYS; k++) {
      if (!mask[k] || !keyOk[KEY_SUM[k]]) continue;
      any = true;
      const hp = KEY_HP[k], def = KEY_DEF[k], spd = KEY_SPD[k];
      vHp[hp] = 1;
      vDef[def] = 1;
      vSpd[spd] = 1;
      gDef[hp * SPAN + def] = 1;
      gSpd[hp * SPAN + spd] = 1;
    }
    if (!any) return;
    for (let j = 0; j < 3; j++) {
      const s = FLAT[j];
      const d = sub.dom[s];
      const fn = bt.flat[j];
      const vs = values[s];
      for (let v = 0; v < SPAN; v++) if (d[v] && fn(v)) vs[v] = 1;
    }
    return;
  }
  const got = valuesOf(maskKeys(sub.keys), sub.dom, sub.spent, sub.ties);
  for (const s of STAT_IDS) for (let v = 0; v < SPAN; v++) if (got.values[s][v]) values[s][v] = 1;
  for (const d of ['def', 'spd']) for (let i = 0; i < SPAN * SPAN; i++) if (got.grids[d][i]) grids[d][i] = 1;
}

/** `valuesOf` across every surviving nature of `kn`, or on `kn` directly when its nature is fixed. */
export function valuesOfKnowledge(kn) {
  const values = Object.fromEntries(STAT_IDS.map(s => [s, new Uint8Array(SPAN)]));
  const grids = { def: new Uint8Array(SPAN * SPAN), spd: new Uint8Array(SPAN * SPAN) };
  if (!kn.natures) {
    accumulateValues(kn, values, grids);
    return { values, grids };
  }
  for (const sub of kn.natures.values()) accumulateValues(sub, values, grids);
  return { values, grids };
}

/** Each stat's range across the whole spreads that survive, as `{ min, max }`, or null for a stat with nothing left. */
export function rangesOf(keys, dom, spent = false, ties = {}) {
  return rangesOfValues(valuesOf(keys, dom, spent, ties).values);
}

/** The ends of each stat's values from `valuesOf`. */
export function rangesOfValues(values) {
  const out = {};
  for (const s of STAT_IDS) {
    const alive = aliveOf(values[s]);
    out[s] = alive.length ? { min: alive[0], max: alive[alive.length - 1] } : null;
  }
  return out;
}

/** What survives for one Pokemon, as a range per stat plus the spread count. */
export function summarise(kn) {
  if (kn.natures) {
    let total = 0;
    let allSpent = 0;
    for (const sub of kn.natures.values()) {
      const c = spreadCount(maskKeys(sub.keys), sub.dom, sub.ties);
      total += c.total;
      allSpent += c.spent;
    }
    const { values } = valuesOfKnowledge(kn);
    const stats = {};
    for (const s of STAT_IDS) {
      const list = aliveOf(values[s]);
      stats[s] = list.length ? { min: list[0], max: list[list.length - 1], count: list.length } : null;
    }
    return { spreads: kn.spent ? allSpent : total, allSpent, stats };
  }
  const { keys, dom } = supported(maskKeys(kn.keys), kn.dom, kn.ties);
  const count = spreadCount(keys, dom, kn.ties);
  const seen = { hp: new Uint8Array(SPAN), def: new Uint8Array(SPAN), spd: new Uint8Array(SPAN) };
  for (const k of keys) { seen.hp[KEY_HP[k]] = 1; seen.def[KEY_DEF[k]] = 1; seen.spd[KEY_SPD[k]] = 1; }
  const stats = {};
  for (const s of STAT_IDS) {
    const values = aliveOf(FLAT.includes(s) ? dom[s] : seen[s]);
    stats[s] = values.length ? { min: values[0], max: values[values.length - 1], count: values.length } : null;
  }
  return { spreads: kn.spent ? count.spent : count.total, allSpent: count.spent, stats };
}

// ------------------------------------------------------------ the next guess

/** A first guess: bulk and the stat the nature boosts, the way most sets are built. */
export function defaultSpread(dex, set, hp, cap = SPAN - 1, budget = BUDGET) {
  const nature = dex.natures.get(set.nature || 'Serious');
  const base = dex.species.get(set.species || set.name).baseStats;
  const evs = { hp: Math.max(0, Math.min(cap, hp ?? cap)), atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
  let room = budget - evs.hp;
  const put = (stat) => { const add = Math.max(0, Math.min(cap - evs[stat], room)); evs[stat] += add; room -= add; };
  put(nature.plus || (base.atk >= base.spa ? 'atk' : 'spa'));
  for (const stat of ['spe', 'def', 'spd', 'atk', 'spa']) if (stat !== nature.minus) put(stat);
  return evs;
}

const STEP = 1_000_000;

/**
 * Per-stat step cost for `closestSpread`: one `STEP` per Stat Point moved, plus
 * a tie-breaker so equal-distance moves shed unconstrained offensive stats
 * (`atk`, `spa`) before defences or Speed, and `hp` last.
 */
function statWeights(kn) {
  const pairs = pairsOf(kn.ties);
  const flatWidth = (s) => {
    let n = 0;
    for (let v = 0; v < SPAN; v++) n += kn.dom[s][v];
    const tied = Boolean(kn.ties?.[s]) || pairs.some(p => p.a === s || p.b === s);
    return tied && n === SPAN ? SPAN - 1 : n;
  };
  const seenHp = new Uint8Array(SPAN);
  const seenDef = new Uint8Array(SPAN);
  const seenSpd = new Uint8Array(SPAN);
  let floorHp = false;
  let floorDef = false;
  let floorSpd = false;
  for (let k = 0; k < KEYS; k++) {
    if (!kn.keys[k]) continue;
    const hp = KEY_HP[k];
    const def = KEY_DEF[k];
    const spd = KEY_SPD[k];
    seenHp[hp] = 1;
    seenDef[def] = 1;
    seenSpd[spd] = 1;
    if (!kn.spent) {
      if (!floorHp && hp > 0 && !kn.keys[k - SPAN * SPAN]) floorHp = true;
      if (!floorDef && def > 0 && !kn.keys[k - SPAN]) floorDef = true;
      if (!floorSpd && spd > 0 && !kn.keys[k - 1]) floorSpd = true;
    }
  }
  const count = (arr) => { let n = 0; for (let v = 0; v < SPAN; v++) n += arr[v]; return n; };
  const wAtk = flatWidth('atk');
  const wSpa = flatWidth('spa');
  const wSpe = flatWidth('spe');
  const wHp = count(seenHp);
  const wDef = count(seenDef);
  const wSpd = count(seenSpd);
  if (kn.spent) {
    floorHp = wHp < SPAN;
    floorDef = wDef < SPAN;
    floorSpd = wSpd < SPAN;
  }
  return {
    atk: STEP + (wAtk < SPAN ? 10 + (SPAN - wAtk) * 2 : 2),
    spa: STEP + (wSpa < SPAN ? 11 + (SPAN - wSpa) * 2 : 3),
    def: STEP + (floorDef ? 300 + (SPAN - wDef) * 2 : 100),
    spd: STEP + (floorSpd ? 301 + (SPAN - wSpd) * 2 : 101),
    spe: STEP + (wSpe < SPAN ? 210 + (SPAN - wSpe) * 2 : 200),
    hp: STEP + (floorHp ? 500 + (SPAN - wHp) * 2 : 400),
  };
}

/** The surviving spread nearest `prev`, counting Stat Points moved. */
export function closestSpread(kn, prev) {
  if (kn.natures) {
    let best = null;
    for (const [n, sub] of kn.natures) {
      const cand = closestSpread(sub, prev);
      if (!cand) continue;
      const cost = STAT_IDS.reduce((t, s) => t + Math.abs(cand[s] - prev[s]), 0);
      const sameNat = prev?.nature && n === canonicalNatureName(prev.nature) ? 0 : 1;
      if (!best || cost < best.cost || (cost === best.cost && sameNat < best.sameNat)) {
        best = { cost, sameNat, spread: { ...cand, nature: n } };
      }
    }
    return best ? best.spread : null;
  }
  if (pairsOf(kn.ties).length || kn.ties?.[KEYED]) return closestPaired(kn, prev);
  if (FLAT.some(s => kn.ties?.[s])) return closestTied(kn, prev);
  const A = aliveOf(kn.dom.atk);
  const S = aliveOf(kn.dom.spa);
  const E = aliveOf(kn.dom.spe);
  if (!A.length || !S.length || !E.length) return null;
  const w = statWeights(kn);
  const best = new Array(3 * (SPAN - 1) + 1).fill(null);
  for (const a of A) {
    const ca = Math.abs(a - prev.atk) * w.atk;
    for (const s of S) {
      const cas = ca + Math.abs(s - prev.spa) * w.spa;
      for (const e of E) {
        const cost = cas + Math.abs(e - prev.spe) * w.spe;
        const sum = a + s + e;
        if (!best[sum] || cost < best[sum].cost) best[sum] = { cost, a, s, e };
      }
    }
  }
  const upTo = [];
  let run = null;
  for (let r = 0; r < best.length; r++) {
    if (best[r] && (!run || best[r].cost < run.cost)) run = best[r];
    upTo[r] = run;
  }
  let win = null;
  for (let k = 0; k < KEYS; k++) {
    if (!kn.keys[k]) continue;
    const room = BUDGET - KEY_SUM[k];
    if (room < 0) continue;
    const f = kn.spent ? best[room] : upTo[Math.min(room, upTo.length - 1)];
    if (!f) continue;
    const cost = Math.abs(KEY_HP[k] - prev.hp) * w.hp + Math.abs(KEY_DEF[k] - prev.def) * w.def + Math.abs(KEY_SPD[k] - prev.spd) * w.spd + f.cost;
    if (!win || cost < win.cost || (cost === win.cost && k > win.k)) win = { cost, k, f };
  }
  if (!win) return null;
  return { hp: KEY_HP[win.k], atk: win.f.a, def: KEY_DEF[win.k], spa: win.f.s, spd: KEY_SPD[win.k], spe: win.f.e };
}

/** `closestSpread` where a tie lets each key keep its own values of a stat. */
function closestTied(kn, prev) {
  const w = statWeights(kn);
  const tied = FLAT.filter(s => kn.ties[s]);
  const free = FLAT.filter(s => !tied.includes(s));
  // The cheapest values of the untied stats for each exact total, and for each
  // total or less.
  let best = [{ cost: 0, vals: {} }];
  for (const s of free) {
    const values = aliveOf(kn.dom[s]);
    if (!values.length) return null;
    const next = [];
    best.forEach((b, t) => {
      if (!b) return;
      for (const v of values) {
        const cost = b.cost + Math.abs(v - prev[s]) * w[s];
        if (!next[t + v] || cost < next[t + v].cost) next[t + v] = { cost, vals: { ...b.vals, [s]: v } };
      }
    });
    best = next;
  }
  const upTo = [];
  let run = null;
  for (let r = 0; r <= 3 * (SPAN - 1); r++) {
    if (best[r] && (!run || best[r].cost < run.cost)) run = best[r];
    upTo[r] = run;
  }
  const words = tied.map(s => maskWords(kn.dom[s]));
  const memo = new Map();
  let win = null;
  for (let k = 0; k < KEYS; k++) {
    if (!kn.keys[k]) continue;
    const room = BUDGET - KEY_SUM[k];
    if (room < 0) continue;
    const keyCost = Math.abs(KEY_HP[k] - prev.hp) * w.hp + Math.abs(KEY_DEF[k] - prev.def) * w.def + Math.abs(KEY_SPD[k] - prev.spd) * w.spd;
    if (win && keyCost > win.cost) continue;
    let sig = `${room}`;
    let empty = false;
    for (let j = 0; j < tied.length; j++) {
      const t = kn.ties[tied[j]];
      const lo = (t[2 * k] & words[j][0]) >>> 0;
      const hi = t[2 * k + 1] & words[j][1];
      if (lo === 0 && (hi & 1) === 0) { empty = true; break; }
      sig += `|${lo},${hi}`;
    }
    if (empty) continue;
    let got = memo.get(sig);
    if (got === undefined) {
      const lists = tied.map((s, j) => wordValues((kn.ties[s][2 * k] & words[j][0]) >>> 0, kn.ties[s][2 * k + 1] & words[j][1]));
      got = null;
      const pick = (j, sum, cost, vals) => {
        if (j === tied.length) {
          const r = room - sum;
          if (r < 0) return;
          const f = kn.spent ? best[r] : upTo[Math.min(r, upTo.length - 1)];
          if (!f) return;
          const flatCost = cost + f.cost;
          if (!got || flatCost < got.cost) got = { cost: flatCost, vals: { ...vals, ...f.vals } };
          return;
        }
        for (const v of lists[j]) pick(j + 1, sum + v, cost + Math.abs(v - prev[tied[j]]) * w[tied[j]], { ...vals, [tied[j]]: v });
      };
      pick(0, 0, 0, {});
      memo.set(sig, got);
    }
    if (!got) continue;
    const total = keyCost + got.cost;
    if (!win || total < win.cost || (total === win.cost && k > win.k)) win = { cost: total, k, vals: got.vals };
  }
  if (!win) return null;
  return { hp: KEY_HP[win.k], atk: win.vals.atk, def: KEY_DEF[win.k], spa: win.vals.spa, spd: KEY_SPD[win.k], spe: win.vals.spe };
}

/** `closestSpread` with a pair tie: the cheapest whole choice of flat values per total, per key. */
function closestPaired(kn, prev) {
  const w = statWeights(kn);
  const pairs = pairsOf(kn.ties);
  const keyed = keyedOf(kn.ties);
  const words = FLAT.map(s => maskWords(kn.dom[s]));
  const memo = new Map();
  let win = null;
  for (let k = 0; k < KEYS; k++) {
    if (!kn.keys[k]) continue;
    const room = BUDGET - KEY_SUM[k];
    if (room < 0) continue;
    const keyCost = Math.abs(KEY_HP[k] - prev.hp) * w.hp + Math.abs(KEY_DEF[k] - prev.def) * w.def + Math.abs(KEY_SPD[k] - prev.spd) * w.spd;
    if (win && keyCost > win.cost) continue;
    const sig = sigFor(k, kn.ties, words) + keyedSig(keyed, k);
    let best = memo.get(sig);
    if (!best) {
      const { lists } = listsFor(k, kn.dom, kn.ties, words);
      const vals = FLAT.map(s => lists[s] || aliveOf(kn.dom[s]));
      const at = [];
      const v = {};
      for (const x of vals[0]) {
        v.atk = x;
        const cx = Math.abs(x - prev.atk) * w.atk;
        for (const y of vals[1]) {
          v.spa = y;
          const cxy = cx + Math.abs(y - prev.spa) * w.spa;
          for (const z of vals[2]) {
            v.spe = z;
            if (!pairsAllow(pairs, v) || !keyedAllow(keyed, k, v)) continue;
            const cost = cxy + Math.abs(z - prev.spe) * w.spe;
            if (!at[x + y + z] || cost < at[x + y + z].cost) at[x + y + z] = { cost, vals: { ...v } };
          }
        }
      }
      const upTo = [];
      let run = null;
      for (let r = 0; r <= 3 * (SPAN - 1); r++) {
        if (at[r] && (!run || at[r].cost < run.cost)) run = at[r];
        upTo[r] = run;
      }
      best = { at, upTo };
      memo.set(sig, best);
    }
    const f = kn.spent ? best.at[room] : best.upTo[Math.min(room, best.upTo.length - 1)];
    if (!f) continue;
    const total = keyCost + f.cost;
    if (!win || total < win.cost || (total === win.cost && k > win.k)) win = { cost: total, k, vals: f.vals };
  }
  if (!win) return null;
  return { hp: KEY_HP[win.k], atk: win.vals.atk, def: KEY_DEF[win.k], spa: win.vals.spa, spd: KEY_SPD[win.k], spe: win.vals.spe };
}

export const sameSpread = (a, b) => STAT_IDS.every(s => a[s] === b[s]);


/**
 * Where to aim the next guess. The nearest survivor to a guess the evidence
 * just removed sits on the edge of what survives, where the next observation
 * is most likely to cut again - so a stat the evidence has narrowed aims at the
 * middle of its range, except a zero stat where zero still survives (whose top
 * end the 66-point budget alone can trim), and a stat nothing has touched keeps
 * the old value.
 */
export function aimFor(kn, prev, q = 0.5) {
  const seen = { hp: new Uint8Array(SPAN), def: new Uint8Array(SPAN), spd: new Uint8Array(SPAN) };
  for (let k = 0; k < KEYS; k++) {
    if (!kn.keys[k]) continue;
    seen.hp[KEY_HP[k]] = 1;
    seen.def[KEY_DEF[k]] = 1;
    seen.spd[KEY_SPD[k]] = 1;
  }
  const aim = {};
  for (const s of STAT_IDS) {
    const mask = FLAT.includes(s) ? kn.dom[s] : seen[s];
    const values = aliveOf(mask);
    const at = (values.length - 1) * q;
    const i = q < 0.5 ? Math.floor(at) : q > 0.5 ? Math.ceil(at) : Math.round(at);
    const keepZero = prev[s] === 0 && mask[0] === 1 && q === 0.5;
    aim[s] = values.length && values.length < SPAN && !keepZero ? values[i] : prev[s];
  }
  return aim;
}

// ------------------------------------------------------------ one spread

export function legalSpread(evs, spent = false) {
  if (!STAT_IDS.every(s => Number.isInteger(evs?.[s]) && evs[s] >= 0 && evs[s] < SPAN)) return false;
  const sum = STAT_IDS.reduce((total, s) => total + evs[s], 0);
  return spent ? sum === BUDGET : sum <= BUDGET;
}

/** Whether `evs` is one of the spreads `kn` still allows. */
export function containsSpread(kn, evs, nature = null) {
  if (kn.natures) {
    if (nature) {
      const sub = kn.natures.get(canonicalNatureName(nature));
      return !!sub && containsSpread(sub, evs);
    }
    for (const sub of kn.natures.values()) if (containsSpread(sub, evs)) return true;
    return false;
  }
  const e = fullEvs(evs);
  if (!legalSpread(e, kn.spent)) return false;
  const k = keyOf(e.hp, e.def, e.spd);
  return kn.keys[k] === 1
    && FLAT.every(x => kn.dom[x][e[x]] === 1 && (!kn.ties?.[x] || tieHas(kn.ties[x], k, e[x])))
    && pairsAllow(pairsOf(kn.ties), e)
    && keyedAllow(keyedOf(kn.ties), k, e);
}

/** A copy of `kn` with `stat` held at `value`, and the budget and ties pushed through. */
export function restrictKnowledge(kn, stat, value) {
  const at = cloneKnowledge(new Map([['x', kn]])).get('x');
  if (at.natures) {
    for (const sub of at.natures.values()) {
      if (FLAT.includes(stat)) {
        const keep = sub.dom[stat][value];
        sub.dom[stat].fill(0);
        sub.dom[stat][value] = keep;
      } else {
        const of = { hp: KEY_HP, def: KEY_DEF, spd: KEY_SPD }[stat];
        for (let k = 0; k < KEYS; k++) if (of[k] !== value) sub.keys[k] = 0;
      }
      tightenSingle(sub);
    }
    syncKnowledge(at);
    return at;
  }
  if (FLAT.includes(stat)) {
    at.dom[stat].fill(0);
    at.dom[stat][value] = kn.dom[stat][value];
  } else {
    const of = { hp: KEY_HP, def: KEY_DEF, spd: KEY_SPD }[stat];
    for (let k = 0; k < KEYS; k++) if (of[k] !== value) at.keys[k] = 0;
  }
  tighten(at);
  return at;
}

/**
 * A surviving spread with `stat` at `value`, the rest as near `prev` as the
 * knowledge allows - or null when none survives there.
 */
export function spreadAt(kn, stat, value, prev) {
  return closestSpread(restrictKnowledge(kn, stat, value), { ...prev, [stat]: value });
}

const OFFENSIVE = ['atk', 'spa', 'spe'];

/**
 * The spread the Stat Point sliders open on, inside what survives: the most the
 * nature's raised stat can have, then the most HP beside it, then the most a
 * third stat can have - the weaker of Defence and Special Defence when the
 * raised stat is Attack, Special Attack or Speed, the stronger of Attack and
 * Special Attack when it is a defence. A neutral nature starts from the
 * stronger attacking stat. The other stats then take the most they can,
 * highest base stat first and the nature's lowered stat last.
 */
export function typicalSpread(kn, baseStats, nature = {}) {
  const stronger = baseStats.atk >= baseStats.spa ? 'atk' : 'spa';
  const weaker = baseStats.def <= baseStats.spd ? 'def' : 'spd';
  const first = nature.plus || stronger;
  const order = [first, 'hp', OFFENSIVE.includes(first) ? weaker : stronger];
  const rest = STAT_IDS.filter(s => !order.includes(s))
    .sort((a, b) => (a === nature.minus) - (b === nature.minus) || baseStats[b] - baseStats[a]);
  let at = kn;
  const out = {};
  for (const stat of [...order, ...rest]) {
    const alive = aliveOf(valuesOfKnowledge(at).values[stat]);
    if (!alive.length) return null;
    out[stat] = alive[alive.length - 1];
    at = restrictKnowledge(at, stat, out[stat]);
  }
  return out;
}

// ------------------------------------------------------------ in a recording

const toBase64 = (bytes) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
const fromBase64 = (text) => {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
};

/** A 0/1 array as base64, eight to a byte. */
export function packBits(mask) {
  const out = new Uint8Array(Math.ceil(mask.length / 8));
  for (let i = 0; i < mask.length; i++) if (mask[i]) out[i >> 3] |= 1 << (i & 7);
  return toBase64(out);
}

export function unpackBits(text, length) {
  const bytes = fromBase64(text);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (bytes[i >> 3] >> (i & 7)) & 1;
  return out;
}

/**
 * What is known about one Pokemon as JSON a recording can carry: the keys, the
 * flat domains and each pair tie as bits, and each key tie as the distinct
 * words it holds with, per alive key in order, which one that key has.
 */
function packSingleKnowledge(kn) {
  const alive = maskKeys(kn.keys);
  const ties = {};
  for (const [name, tie] of Object.entries(kn.ties || {})) {
    if (name.includes('|')) { ties[name] = packBits(tie); continue; }
    const words = [];
    const seen = new Map();
    const at = new Uint16Array(alive.length);
    alive.forEach((k, i) => {
      const sig = `${tie[2 * k]}.${tie[2 * k + 1]}`;
      if (!seen.has(sig)) { seen.set(sig, words.length); words.push([tie[2 * k], tie[2 * k + 1]]); }
      at[i] = seen.get(sig);
    });
    ties[name] = { words, at: toBase64(new Uint8Array(at.buffer)) };
  }
  const out = { spent: kn.spent, keys: packBits(kn.keys), dom: Object.fromEntries(FLAT.map(s => [s, packBits(kn.dom[s])])), ties };
  // Keyed pair ties: the tables the alive keys use, each as the two words of
  // its rows that hold any value and then those rows' words; which alive keys
  // hold one, as bits over the alive keys in order; and, for those, the
  // table's place among them.
  for (const [name, { at, tables }] of Object.entries(kn.ties?.[KEYED] || {})) {
    const used = [];
    const seen = new Map();
    const held = new Uint8Array(alive.length);
    const index = [];
    alive.forEach((k, i) => {
      if (!at[k]) return;
      if (!seen.has(at[k])) { seen.set(at[k], used.length); used.push(tables[at[k]]); }
      held[i] = 1;
      index.push(seen.get(at[k]));
    });
    if (!used.length) continue;
    const words = [];
    for (const t of used) {
      const rows = [];
      for (let x = 0; x < SPAN; x++) if (t[2 * x] | t[2 * x + 1]) rows.push(x);
      words.push(...tieWords(rows), ...rows.flatMap(x => [t[2 * x], t[2 * x + 1]]));
    }
    const places = used.length <= 0x100 ? Uint8Array.from(index) : new Uint8Array(Uint16Array.from(index).buffer);
    (out.keyed ||= {})[name] = { tables: toBase64(new Uint8Array(Uint32Array.from(words).buffer)), held: packBits(held), at: toBase64(places) };
  }
  return out;
}

export function packKnowledge(kn) {
  const base = packSingleKnowledge(kn);
  if (!kn.natures) return base;
  const natures = {};
  for (const [n, sub] of kn.natures) {
    if (sub.keys.includes(1) && FLAT.every(s => sub.dom[s].includes(1))) natures[n] = packSingleKnowledge(sub);
  }
  return { ...base, natures };
}

function unpackSingleKnowledge(packed) {
  const keys = unpackBits(packed.keys, KEYS);
  const alive = maskKeys(keys);
  const ties = {};
  for (const [name, t] of Object.entries(packed.ties || {})) {
    if (name.includes('|')) { ties[name] = unpackBits(t, SPAN * SPAN); continue; }
    const raw = fromBase64(t.at);
    const at = new Uint16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
    const tie = newTie();
    alive.forEach((k, i) => { [tie[2 * k], tie[2 * k + 1]] = t.words[at[i]]; });
    ties[name] = tie;
  }
  for (const [name, t] of Object.entries(packed.keyed || {})) {
    const bytes = fromBase64(t.tables);
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const tables = [null];
    for (let i = 0; i < words.length;) {
      const table = new Uint32Array(2 * SPAN);
      const rows = wordValues(words[i], words[i + 1]);
      i += 2;
      for (const x of rows) { table[2 * x] = words[i++]; table[2 * x + 1] = words[i++]; }
      tables.push(table);
    }
    const raw = fromBase64(t.at);
    const places = tables.length - 1 <= 0x100 ? raw : new Uint16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
    const held = unpackBits(t.held, alive.length);
    const at = new Uint16Array(KEYS);
    for (let i = 0, j = 0; i < alive.length; i++) if (held[i]) at[alive[i]] = places[j++] + 1;
    (ties[KEYED] ||= {})[name] = { at, tables };
  }
  const dom = Object.fromEntries(FLAT.map(s => [s, unpackBits(packed.dom[s], SPAN)]));
  return { known: false, spent: !!packed.spent, keys, dom, ties };
}

export function unpackKnowledge(packed) {
  const base = unpackSingleKnowledge(packed);
  if (packed.natures && typeof packed.natures === 'object') {
    base.natures = new Map(Object.entries(packed.natures).map(([n, p]) => [n, { ...unpackSingleKnowledge(p), nature: n }]));
  }
  return base;
}
