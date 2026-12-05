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
 */

import {
  BUDGET, FLAT, KEY_DEF, KEY_HP, KEY_SPD, KEY_SUM, aliveOf, containsSpread, keyOf, tieWords, tighten,
} from './knowledge.mjs';

const bit = (row, v) => (v < 32 ? (row[0] >>> v) & 1 : row[1] & 1) === 1;

/** `joints` from an evidence pass, indexed so a team can be checked quickly. */
export function indexJoints(joints) {
  return (joints || []).map(j => ({
    attacker: j.attacker,
    defender: j.defender,
    stat: j.stat,
    byKey: new Map((j.rows || []).map(([k, lo, hi]) => [k, [lo >>> 0, hi & 1]])),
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
    const row = j.byKey.get(keyOf(def.hp, def.def, def.spd));
    if (!row) continue;
    if (!bit(row, atk[j.stat])) return false;
  }
  return true;
}

const firstValue = (lo, hi) => lo ? 31 - Math.clz32(lo & -lo) : hi ? 32 : Infinity;

/** A defender key needs one attacker that fits all its links in the same budget. */
function applyLinkedBudget(A, B, links) {
  const values = FLAT.map(s => aliveOf(A.dom[s]));
  if (values.some(vs => !vs.length)) return 0;
  const open = values.map(vs => vs[0]);
  let base = Infinity;
  for (let k = 0; k < A.keys.length && base; k++) {
    if (A.keys[k] && KEY_SUM[k] < base) base = KEY_SUM[k];
  }
  if (!Number.isFinite(base)) return 0;
  const bound = BUDGET - base - open.reduce((sum, value) => sum + value, 0);
  const linked = links.map(j => ({ ...j, i: FLAT.indexOf(j.stat) }));
  const maxExtra = linked.reduce((sum, { i }) => sum + values[i].at(-1) - open[i], 0);
  if (maxExtra <= bound) return 0;
  const domains = values.map(tieWords);
  // Use only recorded rows. An unrecorded stat is free to use its domain minimum.
  const costs = new Uint8Array(B.keys.length);
  let removed = 0;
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
  return removed;
}

/**
 * Drop spreads the links say nothing completes. Returns how many keys and
 * flat values that removed. A defender key goes when its row shares nothing
 * with the attacker's remaining values. An attacker value goes only when
 * every remaining defender key has a row and none of them allow it: a key
 * the pass did not record stays a partner, so the value stays too.
 */
export function applyJoints(knowledge, joints) {
  const index = indexJoints(joints);
  const byPair = new Map();
  for (const j of index) {
    const pair = `${j.attacker}|${j.defender}`;
    if (!byPair.has(pair)) byPair.set(pair, []);
    byPair.get(pair).push(j);
  }
  const multiStat = [...byPair.values()].filter(links => links.length > 1
    && new Set(links.map(j => j.stat)).size === links.length);
  let removed = 0;
  for (let round = 0; round < 8; round++) {
    const before = removed;
    for (const j of index) {
      const A = knowledge.get(j.attacker);
      const B = knowledge.get(j.defender);
      if (!A || !B || A.known || B.known || A.natures || B.natures) continue;
      const alive = A.dom?.[j.stat];
      if (!alive || !B.keys) continue;
      const [aliveLo, aliveHi] = tieWords(aliveOf(alive));
      let free = 0;
      let constrained = 0;
      let lo = 0;
      let hi = 0;
      for (let k = 0; k < B.keys.length; k++) {
        if (!B.keys[k]) continue;
        const row = j.byKey.get(k);
        if (!row) { free++; continue; }
        if (!((row[0] & aliveLo) | (row[1] & aliveHi))) {
          B.keys[k] = 0;
          removed++;
          continue;
        }
        constrained++;
        lo |= row[0];
        hi |= row[1];
      }
      if (constrained && !free) {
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
  const out = [];
  const seen = new Set();
  for (let t = 0; out.length < n && t < n * 80; t++) {
    const k = keys[rnd() % keys.length];
    const evs = {
      hp: KEY_HP[k], def: KEY_DEF[k], spd: KEY_SPD[k],
      atk: flats.atk[rnd() % flats.atk.length],
      spa: flats.spa[rnd() % flats.spa.length],
      spe: flats.spe[rnd() % flats.spe.length],
    };
    if (!containsSpread(kn, evs)) continue;
    const sig = `${evs.hp},${evs.atk},${evs.def},${evs.spa},${evs.spd},${evs.spe}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(evs);
  }
  return out;
}

/**
 * Nudge `members` (`{ id, kn, spread }`) until every link allows the team.
 * The attacker's linked stat moves first, to the nearest value that still
 * fits; failing that, the defender's HP, Defence and Special Defence move
 * to the nearest key that allows the attacker's value. Returns whether
 * anything moved.
 */
export function repairLinkedTeam(index, members) {
  if (!index?.length) return false;
  const spreads = new Map(members.map(m => [m.id, { ...m.spread }]));
  const byId = new Map(members.map(m => [m.id, m]));
  let moved = false;
  for (let round = 0; round < index.length + 1; round++) {
    if (linksAllow(index, spreads)) break;
    let changed = false;
    for (const j of index) {
      const def = spreads.get(j.defender);
      const atk = spreads.get(j.attacker);
      const A = byId.get(j.attacker);
      const B = byId.get(j.defender);
      if (!def || !atk || !A || !B) continue;
      const row = j.byKey.get(keyOf(def.hp, def.def, def.spd));
      if (!row || bit(row, atk[j.stat])) continue;
      let best = null;
      let bestD = 1e9;
      for (let v = 0; v < 33; v++) {
        if (!bit(row, v)) continue;
        const next = { ...atk, [j.stat]: v };
        if (!containsSpread(A.kn, next)) continue;
        const d = Math.abs(v - atk[j.stat]);
        if (d < bestD) { bestD = d; best = next; }
      }
      if (best) {
        spreads.set(j.attacker, best);
        changed = true;
        moved = true;
        continue;
      }
      best = null;
      bestD = 1e9;
      for (let k = 0; k < B.kn.keys.length; k++) {
        if (!B.kn.keys[k]) continue;
        const rowK = j.byKey.get(k);
        if (rowK && !bit(rowK, atk[j.stat])) continue;
        const next = { ...def, hp: KEY_HP[k], def: KEY_DEF[k], spd: KEY_SPD[k] };
        if (!containsSpread(B.kn, next)) continue;
        const d = Math.abs(next.hp - def.hp) + Math.abs(next.def - def.def) + Math.abs(next.spd - def.spd);
        if (d < bestD) { bestD = d; best = next; }
      }
      if (best) {
        spreads.set(j.defender, best);
        changed = true;
        moved = true;
      }
    }
    if (!changed) break;
  }
  for (const m of members) m.spread = spreads.get(m.id);
  return moved;
}
