/**
 * Links a hit proved between two Pokémon, kept after the evidence pass the way
 * a speed order is. The pass already asked the simulator which of one
 * Pokémon's stat values reach a displayed HP beside which of the other's
 * HP, Defence and Special Defence, then kept only each side's own list.
 * A link is that pairing. It never adds a spread. Applied to what the pass
 * returned, it drops a spread no remaining partner completes.
 *
 * A row is one defender key and the attacker values that still reach it:
 * two words, values 0-31 and 32. A key with no row is not constrained.
 * A pair of successive hits can also leave a minimum total for two stats.
 */

import {
  BUDGET, FLAT, KEY_DEF, KEY_DIM, KEY_HP, KEY_SPD, KEY_SUM, SPAN, aliveOf, containsSpread, keyOf, newTie, tieWords, tighten,
} from './knowledge.mjs';

const bit = (row, v) => (v < 32 ? (row[0] >>> v) & 1 : row[1] & 1) === 1;

/** `joints` from an evidence pass, indexed so a team can be checked quickly. */
export function indexJoints(joints) {
  return (joints || []).map(j => ({
    attacker: j.attacker,
    defender: j.defender,
    stat: j.stat,
    byKey: new Map((j.rows || []).map(([k, lo, hi]) => [k, [lo >>> 0, hi & 1]])),
    minimumTotals: j.minimumTotals?.map(([other, rows]) => [other, new Map(rows)]),
  }));
}

/**
 * Whether `spreads` (id to Stat Points) is a combination the links still
 * allow. A Pokémon the links do not mention is free. A key with no row is
 * free: the pass did not record a pairing for it, and a missing row is not
 * a reason to remove it.
 */
export function linksAllow(index, spreads) {
  for (const j of index) {
    const def = spreads.get(j.defender);
    const atk = spreads.get(j.attacker);
    if (!def || !atk) continue;
    const key = keyOf(def.hp, def.def, def.spd);
    const row = j.byKey.get(key);
    if (!row) continue;
    if (!bit(row, atk[j.stat])) return false;
    if (j.minimumTotals?.some(([other, totals]) => atk[j.stat] + atk[other] < (totals.get(key) || 0))) return false;
  }
  return true;
}

const firstValue = (lo, hi) => lo ? 31 - Math.clz32(lo & -lo) : hi ? 32 : Infinity;
const keyDimensions = { hp: KEY_HP, ...KEY_DIM };

// Project a linked stat pair back onto the attacker. For each value in the
// attacker's key, union the flat values completed by any surviving defender.
function projectAttacker(A, B, keyed, flat, [lo, hi], otherFlatCost) {
  const forward = keyed.minimumTotals?.find(([stat]) => stat === flat.stat)?.[1];
  const reverse = flat.minimumTotals?.find(([stat]) => stat === keyed.stat)?.[1];
  if ((!forward && !reverse) || !B.keys.includes(1)) return 0;
  const live = [];
  for (let v = 0; v < SPAN; v++) if (keyed.baseByValue[v] <= BUDGET) live.push(v);
  const supported = new Uint32Array(SPAN * 2);
  let pending = live.length;
  let prevKeyLo, prevKeyHi, prevFlatLo, prevFlatHi, prevMinimum;
  for (let k = 0; k < B.keys.length && pending; k++) {
    if (!B.keys[k]) continue;
    const keyRow = keyed.byKey.get(k);
    const row = flat.byKey.get(k);
    const rowLo = row ? row[0] & lo : lo;
    const rowHi = row ? row[1] & hi : hi;
    const minimum = Math.max(forward?.get(k) || 0, reverse?.get(k) || 0);
    // Keys differing only in an unread defensive stat often share both rows.
    const keyLo = keyRow?.[0] ?? 0xFFFFFFFF;
    const keyHi = keyRow?.[1] ?? 1;
    if (keyLo === prevKeyLo && keyHi === prevKeyHi && rowLo === prevFlatLo && rowHi === prevFlatHi && minimum === prevMinimum) continue;
    prevKeyLo = keyLo;
    prevKeyHi = keyHi;
    prevFlatLo = rowLo;
    prevFlatHi = rowHi;
    prevMinimum = minimum;
    for (const v of live) {
      const i = 2 * v;
      if (supported[i] === lo && supported[i + 1] === hi) continue;
      if (keyRow && !bit(keyRow, v)) continue;
      const floor = Math.max(0, minimum - v);
      if (floor >= SPAN) continue;
      supported[i] |= floor < 32 ? rowLo & (-1 << floor) : 0;
      supported[i + 1] |= rowHi;
      if (supported[i] === lo && supported[i + 1] === hi) pending--;
    }
  }
  if (!pending) return 0;
  // Avoid storing a tie if every unsupported pair is already over budget.
  if (!live.some(v => firstValue(lo & ~supported[2 * v], hi & ~supported[2 * v + 1])
    <= BUDGET - keyed.baseByValue[v] - otherFlatCost)) return 0;
  const before = A.ties?.[flat.stat];
  const tie = before || newTie();
  let changed = 0;
  for (let k = 0; k < A.keys.length; k++) {
    if (!A.keys[k]) continue;
    const i = 2 * k;
    const from = 2 * keyed.dim[k];
    const oldLo = before ? before[i] : lo;
    const oldHi = before ? before[i + 1] : hi;
    tie[i] = oldLo & supported[from];
    tie[i + 1] = oldHi & supported[from + 1];
    if (tie[i] !== oldLo || tie[i + 1] !== oldHi) changed++;
  }
  if (changed) (A.ties ||= {})[flat.stat] = tie;
  return changed;
}

/** A defender key needs one attacker that fits all its links in the same budget. */
function applyLinkedBudget(A, B, links) {
  const values = FLAT.map(s => aliveOf(A.dom[s]));
  if (values.some(vs => !vs.length)) return 0;
  const open = values.map(vs => vs[0]);
  const keyed = links.filter(j => keyDimensions[j.stat]).map(j => ({
    ...j, dim: keyDimensions[j.stat], baseByValue: new Uint8Array(SPAN).fill(BUDGET + 1),
  }));
  const totals = links.flatMap(j => (j.minimumTotals || []).map(([other, byKey]) => ({
    byKey,
    dims: [keyDimensions[j.stat], keyDimensions[other]].filter(Boolean),
    flatCost: open.reduce((sum, v, i) => sum + (FLAT[i] === j.stat || FLAT[i] === other ? 0 : v), 0),
    keyCost: Infinity,
  })));
  const keyedTotals = totals.filter(total => total.dims.length);
  let base = Infinity;
  for (let k = 0; k < A.keys.length && (base || keyed.length || keyedTotals.length); k++) {
    if (!A.keys[k]) continue;
    base = Math.min(base, KEY_SUM[k]);
    for (const { dim, baseByValue } of keyed) {
      const value = dim[k];
      baseByValue[value] = Math.min(baseByValue[value], KEY_SUM[k]);
    }
    for (const total of keyedTotals) {
      let cost = KEY_SUM[k];
      for (const dim of total.dims) cost -= dim[k];
      total.keyCost = Math.min(total.keyCost, cost);
    }
  }
  if (!Number.isFinite(base)) return 0;
  const flatFloor = open.reduce((sum, value) => sum + value, 0);
  const bound = BUDGET - base - flatFloor;
  const linked = links.filter(j => !keyDimensions[j.stat]).map(j => ({ ...j, i: FLAT.indexOf(j.stat) }));
  const maxExtra = linked.reduce((sum, { i }) => sum + values[i].at(-1) - open[i], 0);
  if (!totals.length && !keyed.length && maxExtra <= bound) return 0;
  const domains = values.map(tieWords);
  // Use only recorded rows. An unrecorded stat is free to use its domain minimum.
  const costs = new Uint8Array(B.keys.length);
  let removed = 0;
  // Each pair's minimum has to fit beside the cheapest allocation for the
  // stats outside it. Check it on its own because it overlaps the row costs.
  for (const { byKey, dims, flatCost, keyCost } of totals) {
    const spare = BUDGET - (dims.length ? keyCost : base) - flatCost;
    if (spare >= 2 * (SPAN - 1)) continue;
    for (const [k, minimum] of byKey) {
      if (B.keys[k] && minimum > spare) {
        B.keys[k] = 0;
        removed++;
      }
    }
  }
  for (const { byKey, baseByValue } of keyed) {
    // The attacker's key must fit all the linked dimensions. The largest
    // minimum across those dimensions is a lower bound on what it costs.
    const keyCosts = new Map();
    for (const [k, row] of byKey) {
      if (!B.keys[k]) continue;
      const mask = row[0] + row[1] * 2 ** 32;
      let extra = keyCosts.get(mask);
      if (extra === undefined) {
        let min = BUDGET + 1;
        for (let v = 0; v < SPAN && min !== base; v++) {
          if (bit(row, v)) min = Math.min(min, baseByValue[v]);
        }
        extra = min - base;
        keyCosts.set(mask, extra);
      }
      if (extra > bound) {
        B.keys[k] = 0;
        removed++;
      } else {
        costs[k] = Math.max(costs[k], extra);
      }
    }
  }
  for (const { i, byKey } of linked) {
    const [lo, hi] = domains[i];
    for (const [k, row] of byKey) {
      if (!B.keys[k]) continue;
      const extra = firstValue(lo & row[0], hi & row[1]) - open[i];
      if (costs[k] + extra > bound) {
        B.keys[k] = 0;
        removed++;
      } else {
        costs[k] += extra;
      }
    }
  }
  if (totals.length) {
    for (const field of keyed) {
      for (const flat of linked) removed += projectAttacker(A, B, field, flat, domains[flat.i], flatFloor - open[flat.i]);
    }
  }
  return removed;
}

/**
 * Drop spreads the links say nothing completes. Returns how many keys and
 * flat values or rows it narrowed. A defender key goes when its row shares nothing
 * with the attacker's remaining values. An attacker value goes only when
 * every remaining defender key has a row and none of them allow it: a key
 * the pass did not record stays a partner, so the value stays too.
 */
export function applyJoints(knowledge, index) {
  const byPair = new Map();
  for (const j of index) {
    const pair = `${j.attacker}|${j.defender}`;
    if (!byPair.has(pair)) byPair.set(pair, []);
    byPair.get(pair).push(j);
  }
  const multiStat = [...byPair.values()].filter(links => links.length > 1
    && links.some(j => FLAT.includes(j.stat) || j.minimumTotals?.length)
    && new Set(links.map(j => j.stat)).size === links.length);
  let removed = 0;
  for (let round = 0; round < 8; round++) {
    const before = removed;
    for (const j of index) {
      const A = knowledge.get(j.attacker);
      const B = knowledge.get(j.defender);
      if (!A || !B || A.known || B.known || A.natures || B.natures) continue;
      const dim = keyDimensions[j.stat];
      const alive = dim ? new Uint8Array(SPAN) : A.dom?.[j.stat];
      if (!alive || !B.keys) continue;
      if (dim) for (let k = 0; k < A.keys.length; k++) if (A.keys[k]) alive[dim[k]] = 1;
      const [aliveLo, aliveHi] = tieWords(aliveOf(alive));
      let lo = 0;
      let hi = 0;
      for (const [k, row] of j.byKey) {
        if (!B.keys[k]) continue;
        if (!((row[0] & aliveLo) | (row[1] & aliveHi))) {
          B.keys[k] = 0;
          removed++;
          continue;
        }
        lo |= row[0];
        hi |= row[1];
      }
      if (!(lo | hi) || !((aliveLo & ~lo) | (aliveHi & ~hi))) continue;
      if (B.keys.some((live, k) => live && !j.byKey.has(k))) continue;
      if (dim) {
        const supported = [lo, hi];
        for (let k = 0; k < A.keys.length; k++) {
          if (A.keys[k] && !bit(supported, dim[k])) { A.keys[k] = 0; removed++; }
        }
      } else {
        for (let v = 0; v < 32; v++) if (alive[v] && !((lo >>> v) & 1)) { alive[v] = 0; removed++; }
        if (alive[32] && !(hi & 1)) { alive[32] = 0; removed++; }
      }
    }
    for (const links of multiStat) {
      const A = knowledge.get(links[0].attacker);
      const B = knowledge.get(links[0].defender);
      if (!A || !B || A.known || B.known || A.natures || B.natures) continue;
      removed += applyLinkedBudget(A, B, links);
    }
    if (removed === before) break;
    for (const kn of knowledge.values()) tighten(kn);
  }
  return removed;
}

/** Up to `n` spreads `kn` still contains, drawn from `seed`. Fewer when the draw keeps missing. */
export function sampleSpreads(kn, n, seed = 1) {
  if (!kn || kn.known || kn.natures || !(n > 0)) return [];
  const keys = [];
  for (let k = 0; k < kn.keys.length; k++) if (kn.keys[k]) keys.push(k);
  if (!keys.length) return [];
  const flats = Object.fromEntries(FLAT.map(s => [s, aliveOf(kn.dom[s])]));
  if (FLAT.some(s => !flats[s].length)) return [];
  let x = (seed >>> 0) || 1;
  const rnd = () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x; };
  const pick = values => values[Math.floor(rnd() * values.length / 2 ** 32)];
  const out = [];
  const seen = new Set();
  for (let t = 0; out.length < n && t < n * 80; t++) {
    const k = pick(keys);
    const evs = {
      hp: KEY_HP[k], def: KEY_DEF[k], spd: KEY_SPD[k],
      atk: pick(flats.atk),
      spa: pick(flats.spa),
      spe: pick(flats.spe),
    };
    if (!containsSpread(kn, evs)) continue;
    const sig = `${evs.hp},${evs.atk},${evs.def},${evs.spa},${evs.spd},${evs.spe}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(evs);
  }
  return out;
}
