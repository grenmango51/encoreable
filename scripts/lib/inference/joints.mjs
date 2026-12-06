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
  BUDGET, FLAT, KEY_DEF, KEY_HP, KEY_SPD, KEY_SUM, SPAN, aliveOf, containsSpread, keyOf, tieWords, tighten,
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
  const hpLink = links.find(j => j.stat === 'hp');
  const baseByHp = hpLink ? new Uint8Array(SPAN).fill(BUDGET + 1) : null;
  let base = Infinity;
  for (let k = 0; k < A.keys.length && (base || baseByHp); k++) {
    if (!A.keys[k]) continue;
    base = Math.min(base, KEY_SUM[k]);
    if (baseByHp) {
      const hp = KEY_HP[k];
      baseByHp[hp] = Math.min(baseByHp[hp], KEY_SUM[k]);
    }
  }
  if (!Number.isFinite(base)) return 0;
  const bound = BUDGET - base - open.reduce((sum, value) => sum + value, 0);
  const linked = links.filter(j => j !== hpLink).map(j => ({ ...j, i: FLAT.indexOf(j.stat) }));
  const maxExtra = linked.reduce((sum, { i }) => sum + values[i].at(-1) - open[i], 0);
  if (!hpLink && maxExtra <= bound) return 0;
  const domains = values.map(tieWords);
  // Use only recorded rows. An unrecorded stat is free to use its domain minimum.
  const costs = new Uint8Array(B.keys.length);
  let removed = 0;
  if (hpLink) {
    // A linked HP value spends the cheapest surviving defensive key with
    // that HP. The same attacker must still be able to afford its attacks.
    const hpCosts = new Map();
    for (const [k, row] of hpLink.byKey) {
      if (!B.keys[k]) continue;
      const mask = row[0] + row[1] * 2 ** 32;
      let extra = hpCosts.get(mask);
      if (extra === undefined) {
        let min = BUDGET + 1;
        for (let hp = 0; hp < SPAN && min !== base; hp++) {
          if (bit(row, hp)) min = Math.min(min, baseByHp[hp]);
        }
        extra = min - base;
        hpCosts.set(mask, extra);
      }
      if (extra > bound) {
        B.keys[k] = 0;
        removed++;
      } else {
        costs[k] = extra;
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
  return removed;
}

// If they hit each other, the defending key must also afford the points
// required by its own hit. For each value B could spend, find the cheapest
// attack A needs against a B key that can afford it.
function applyReciprocalBudget(A, B, outgoing, incoming) {
  const budget = (kn, stat) => {
    let spare = BUDGET;
    for (const other of FLAT) {
      if (other === stat) continue;
      const min = kn.dom[other].indexOf(1);
      if (min < 0) return -1;
      spare -= min;
    }
    return spare;
  };
  const roomA = budget(A, outgoing.stat);
  const roomB = budget(B, incoming.stat);
  if (roomA < 0 || roomB < 0) return 0;
  const [aLo, aHi] = tieWords(aliveOf(A.dom[outgoing.stat]));
  const bValues = aliveOf(B.dom[incoming.stat]);
  const [bLo, bHi] = tieWords(bValues);
  const leastA = firstValue(aLo, aHi);
  const leastB = firstValue(bLo, bHi);
  if (!Number.isFinite(leastA + leastB)) return 0;

  const need = new Uint8Array(SPAN).fill(SPAN);
  for (let k = 0; k < B.keys.length; k++) {
    if (!B.keys[k]) continue;
    const spare = Math.min(bValues.at(-1), roomB - KEY_SUM[k]);
    if (spare < leastB) continue;
    const row = outgoing.byKey.get(k);
    const cost = row ? firstValue(aLo & row[0], aHi & row[1]) : leastA;
    if (cost === leastA && spare === bValues.at(-1)) return 0;
    if (cost < need[spare]) need[spare] = cost;
  }
  for (let v = SPAN - 2; v >= leastB; v--) need[v] = Math.min(need[v], need[v + 1]);

  let removed = 0;
  for (const [k, row] of incoming.byKey) {
    if (!A.keys[k]) continue;
    const v = firstValue(bLo & row[0], bHi & row[1]);
    if (v >= SPAN || need[v] >= SPAN || KEY_SUM[k] + need[v] > roomA) {
      A.keys[k] = 0;
      removed++;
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
  const reciprocal = [];
  for (const links of byPair.values()) {
    const outgoing = links.find(j => j.stat !== 'hp');
    if (!outgoing) continue;
    const incoming = byPair.get(`${outgoing.defender}|${outgoing.attacker}`)?.find(j => j.stat !== 'hp');
    if (incoming) reciprocal.push([outgoing, incoming]);
  }
  let removed = 0;
  for (let round = 0; round < 8; round++) {
    const before = removed;
    for (const j of index) {
      const A = knowledge.get(j.attacker);
      const B = knowledge.get(j.defender);
      if (!A || !B || A.known || B.known || A.natures || B.natures) continue;
      const hp = j.stat === 'hp';
      const alive = hp ? new Uint8Array(SPAN) : A.dom?.[j.stat];
      if (!alive || !B.keys) continue;
      if (hp) for (let k = 0; k < A.keys.length; k++) if (A.keys[k]) alive[KEY_HP[k]] = 1;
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
        if (hp) {
          const supported = [lo, hi];
          for (let k = 0; k < A.keys.length; k++) {
            if (A.keys[k] && !bit(supported, KEY_HP[k])) { A.keys[k] = 0; removed++; }
          }
        } else {
          for (let v = 0; v < 32; v++) if (alive[v] && !((lo >>> v) & 1)) { alive[v] = 0; removed++; }
          if (alive[32] && !(hi & 1)) { alive[32] = 0; removed++; }
        }
      }
    }
    for (const links of multiStat) {
      const A = knowledge.get(links[0].attacker);
      const B = knowledge.get(links[0].defender);
      if (!A || !B || A.known || B.known || A.natures || B.natures) continue;
      removed += applyLinkedBudget(A, B, links);
    }
    for (const [outgoing, incoming] of reciprocal) {
      const A = knowledge.get(outgoing.attacker);
      const B = knowledge.get(outgoing.defender);
      if (!A || !B || A.known || B.known || A.natures || B.natures) continue;
      removed += applyReciprocalBudget(A, B, outgoing, incoming);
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
