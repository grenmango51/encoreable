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
 * A pair can also leave a minimum total or an exact relation for two stats.
 * Exact rows store alternating first values and 33-bit masks of second
 * values. Missing pair rows are wildcards, including when a unary row is
 * missing. An empty exact row allows no pair.
 * A cross row keeps source buckets for a hit that also read a defender flat
 * stat. Each bucket has pairs of extra values and each key records the
 * attacking values that reach it through those buckets.
 */

import { count } from './census.mjs';
import {
  BUDGET, FLAT, KEYED, KEYS, KEY_DEF, KEY_DIM, KEY_HP, KEY_SPD, KEY_SUM, SPAN, aliveOf, canonicalNatureName, cloneKnowledge, containsSpread, intersectKnowledge, keyOf, narrowKeyedPair, newTie, pairName, speedOrderKey, tieWords, tighten,
} from './knowledge.mjs';

const bit = (row, v, at = 0) => ((row[at + (v >>> 5)] >>> (v & 31)) & 1) === 1;
const openWords = [0xFFFFFFFF, 1];
// Every Speed of one Pokemon compatible with every Speed of another.
const openSpeeds = Uint32Array.from({ length: 2 * SPAN }, (_, i) => (i & 1 ? 1 : 0xFFFFFFFF));

/** `joints` from an evidence pass, indexed so a team can be checked quickly. */
export function indexJoints(joints) {
  const masks = new Map([[2 ** 33 - 1, openWords]]);
  const maskWords = (low, high) => {
    const lo = low >>> 0;
    const hi = high & 1;
    const id = lo + hi * 2 ** 32;
    let words = masks.get(id);
    if (!words) masks.set(id, words = [lo, hi]);
    return words;
  };
  let tables;
  const pairTable = (entries, reverse) => {
    const sig = `${+reverse}|${entries}`;
    let table = (tables ||= new Map()).get(sig);
    if (table) return table;
    table = new Uint32Array(SPAN * 2);
    for (let i = 0; i < entries.length; i += 2) {
      const v = entries[i];
      const mask = entries[i + 1];
      if (reverse) {
        for (const w of wordValues(mask | 0, mask >= 2 ** 32)) table[2 * w + (v >>> 5)] |= 1 << (v & 31);
      } else {
        table[2 * v] = mask;
        table[2 * v + 1] = mask >= 2 ** 32;
      }
    }
    tables.set(sig, table);
    return table;
  };
  return (joints || []).map(j => ({
    attacker: j.attacker,
    defender: j.defender,
    stat: j.stat,
    byKey: new Map((j.rows || []).map(([k, lo, hi]) => [k, maskWords(lo, hi)])),
    minimumTotals: j.minimumTotals?.map(([other, rows]) => [other, new Map(rows)]),
    pairRows: j.pairRows?.map(([other, rows]) => {
      const reverse = pairFieldOrder(j.stat) > pairFieldOrder(other);
      return {
        a: reverse ? other : j.stat, b: reverse ? j.stat : other,
        byKey: new Map(rows.map(([k, pairs]) => [k, pairTable(pairs, reverse)])),
      };
    }),
    crossRows: j.crossRows?.map(({ target, other, otherOnDefender, members, rows }) => {
      const byMember = new Map();
      members.forEach((entries, bucket) => {
        for (let i = 0; i < entries.length; i += 2) {
          const mask = entries[i + 1];
          for (const v of wordValues(mask | 0, mask >= 2 ** 32)) {
            const id = entries[i] * SPAN + v;
            let buckets = byMember.get(id);
            if (!buckets) byMember.set(id, buckets = []);
            buckets.push(bucket);
          }
        }
      });
      const fields = { via: fieldIndex[j.stat], target: fieldIndex[target], other: fieldIndex[other] ?? -1, otherOnDefender };
      const byKey = new Map();
      for (const [keys, entries] of rows) {
        const masks = new Map();
        for (let i = 0; i < entries.length; i += 2) {
          const mask = entries[i + 1];
          masks.set(entries[i], maskWords(mask, mask >= 2 ** 32));
        }
        const row = { ...fields, byMember, masks };
        for (const k of keys) byKey.set(k, row);
      }
      return { ...fields, byKey };
    }),
  }));
}

function crossAllows({ byMember, masks }, via, other, target, work) {
  const buckets = byMember.get(other * SPAN + target);
  // A pair the pass never had in a live source state is unread.
  if (!buckets) return true;
  if (work && (work.cross -= buckets.length) < 0) return false;
  return buckets.some(bucket => {
    const mask = masks.get(bucket);
    return mask && bit(mask, via);
  });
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
    if (j.pairRows?.some(({ a, b, byKey }) => {
      const pairs = byKey.get(key);
      return pairs && !bit(pairs, atk[b], 2 * atk[a]);
    })) return false;
    if (j.crossRows?.some(({ target, other, otherOnDefender, byKey }) => {
      const cross = byKey.get(key);
      const x = other < 0 ? 0 : (otherOnDefender ? def : atk)[fields[other]];
      return cross && !crossAllows(cross, atk[j.stat], x, def[fields[target]]);
    })) return false;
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
    const minimum = Math.max((keyRow && forward?.get(k)) || 0, (row && reverse?.get(k)) || 0);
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
  const totals = links.flatMap(j => (j.minimumTotals || []).filter(([other]) => other !== j.stat).map(([other, byKey]) => ({
    byKey, rows: j.byKey,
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
  for (const { byKey, rows, dims, flatCost, keyCost } of totals) {
    const spare = BUDGET - (dims.length ? keyCost : base) - flatCost;
    if (spare >= 2 * (SPAN - 1)) continue;
    for (const [k, minimum] of byKey) {
      if (B.keys[k] && minimum > spare && rows.has(k)) {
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

// Bound both the class product and the work and storage inside its memo.
const MAX_CLASS_PAIRS = 800_000;
const MAX_FLAT_PROFILES = 32_768;
const MAX_FLAT_PAIRS = 2_400_000;
const MAX_CROSS_TESTS = 2_400_000;
// Class and partner-profile steps of one pair's profile search. On the
// corpus's spectator views a pair needed up to 23 million.
const MAX_PROFILE_STEPS = 32_000_000;
// The profile search spends its flat work once per class and profile, not per
// class pair, so it can afford sixteen times the class-pair search's, and
// twice that for its flat pairs.
const MAX_PROFILE_FLAT_PROFILES = 16 * MAX_FLAT_PROFILES;
const MAX_PROFILE_FLAT_PAIRS = 32 * MAX_FLAT_PAIRS;
// Work shared by every shared-attacker triangle of one rebuild. Across the
// corpus's spectator views, the most any needed was 14 million.
const MAX_SHARED_ATTACK_WORK = 32_000_000;
// All focal Pokémon in one sweep share this smaller work budget.
const MAX_STAR_CLASSES = 7_680_000;
const MAX_STAR_KEYS = 35_840_000;
// A Regidrago's 695 thousand slack spreads in a corpus spectator view needed
// twice the flat work this once had.
const MAX_STAR_FLAT_WORK = 245_760_000;
const MAX_STAR_SPEED_TESTS = 6_400_000;
const MAX_STAR_PROFILES = 524_288;
const MAX_STAR_PLANES = 1_200; // Per star. Each memo entry holds two planes.
const fields = [...FLAT, 'hp', 'def', 'spd'];
const fieldIndex = Object.fromEntries(fields.map((s, i) => [s, i]));
const keyFields = [KEY_HP, KEY_DEF, KEY_SPD];
// Place a mixed pair's keyed stat first for a direct lookup of its flat mask.
const pairFieldOrder = stat => (fieldIndex[stat] + 3) % fields.length;
const flatPairs = [[0, 1], [0, 2], [1, 2]];
const pairNames = flatPairs.map(([a, b]) => pairName(FLAT[a], FLAT[b]));
const allWords = fields.flatMap(() => [0xFFFFFFFF, 1]);
const openRow = { words: allWords, minimums: [] };
const outgoingFields = links => new Set(links.flatMap(j => [
  j.stat, ...(j.minimumTotals || []).map(([s]) => s), ...(j.pairRows || []).flatMap(({ a, b }) => [a, b]),
]));
const keyedFitFields = links => new Set(links.flatMap(j => [
  ...(j.minimumTotals || []).flatMap(([s]) => [j.stat, s]),
  ...(j.pairRows || []).filter(({ b }) => fieldIndex[b] < 3).map(({ a }) => a),
]));

function spendStar(work, kind, n = 1) {
  if (work[kind] < n) {
    work.capped = kind;
    return false;
  }
  work[kind] -= n;
  return true;
}

function wordValues(lo, hi) {
  const values = [];
  for (; lo; lo &= lo - 1) values.push(31 - Math.clz32(lo & -lo));
  if (hi) values.push(32);
  return values;
}

function readRows(links, withCross, flatDomains) {
  const incoming = links.map(({ stat, byKey, minimumTotals, pairRows }) => ({
    byKey, i: fieldIndex[stat],
    totals: (minimumTotals || []).map(([s, rows]) => [fieldIndex[s], rows]),
    pairs: (pairRows || []).map(({ a, b, byKey }) => [fieldIndex[a], fieldIndex[b], byKey]),
  }));
  const crossLinks = withCross && links.flatMap(j => (j.crossRows || []).map(({ byKey }) => [j.byKey, byKey]));
  const rows = new Map();
  let profiles = 0;
  const descend = (node, part) => {
    let child = node.get(part);
    if (!child) node.set(part, child = new Map());
    return child;
  };
  const flatRows = new Map();
  const tableIds = new Map();
  const tableId = table => {
    if (!tableIds.has(table)) tableIds.set(table, tableIds.size);
    return tableIds.get(table);
  };
  const unary = incoming.every(({ totals, pairs }) => !totals.length && !pairs.length);
  const unaryProfiles = unary && flatDomains ? new Map() : null;
  const reads = flatDomains && outgoingFields(links);
  const readFlats = reads ? FLAT.map(stat => reads.has(stat)) : null;
  const read = k => {
    let node = rows;
    if (unary) {
      for (const { byKey } of incoming) node = descend(node, byKey.get(k) || openWords);
    } else {
      for (const { byKey, totals, pairs } of incoming) {
        const row = byKey.get(k);
        node = descend(node, row || openWords);
        for (const [, minimums] of totals) node = descend(node, (row && minimums.get(k)) || 0);
        for (const [, , byKey] of pairs) node = descend(node, (row && byKey.get(k)) || null);
      }
    }
    if (crossLinks) {
      for (const [unary, byKey] of crossLinks) node = descend(node, (unary.has(k) && byKey.get(k)) || null);
    }
    if (node.profile) return node.profile;
    const words = allWords.slice();
    const minimums = [];
    let keyedPairs;
    let mixedPairs;
    let linkedFlats;
    let pairSignature = '';
    for (const { i, byKey, totals, pairs } of incoming) {
      const row = byKey.get(k);
      if (!row) continue;
      words[2 * i] &= row[0];
      words[2 * i + 1] &= row[1];
      for (const [b, byKey] of totals) {
        const min = byKey.get(k);
        if (min) minimums.push([i, b, min]);
      }
      for (const [a, b, byKey] of pairs) {
        const table = byKey.get(k);
        if (!table) continue;
        if (a >= 3 && b >= 3) {
          (keyedPairs ||= []).push([a - 3, b - 3, table]);
          continue;
        }
        pairSignature += `|${a},${b},${tableId(table)}`;
        if (a >= 3) {
          (mixedPairs ||= []).push([a - 3, b, table]);
          continue;
        }
        if (a === b) {
          const diagonal = tieWords(wordValues(words[2 * a], words[2 * a + 1]).filter(v => bit(table, v, 2 * v)));
          words[2 * a] = diagonal[0];
          words[2 * a + 1] = diagonal[1];
          continue;
        }
        const i = a + b - 1;
        const held = (linkedFlats ||= [])[i];
        linkedFlats[i] = held ? held.map((word, j) => word & table[j]) : table;
      }
    }
    const flatWords = words.slice(0, 6);
    // Star arms use zero for an unused stat when joining the other flats.
    if (readFlats) for (let i = 0; i < flatWords.length; i++) {
      if (readFlats[i >> 1]) flatWords[i] &= flatDomains[i];
    }
    const flatSignature = `${flatWords.map((word, i) => i % 2 ? word : word >>> 0)}|${minimums}${pairSignature}`;
    let flat = flatRows.get(flatSignature);
    if (!flat) {
      flat = { words: flatWords, minimums, mixedPairs, linkedFlats };
      flatRows.set(flatSignature, flat);
    }
    const keyedWords = words.slice(6);
    const signature = unaryProfiles && `${flatSignature}|${keyedWords}`;
    if (unaryProfiles?.has(signature)) return node.profile = unaryProfiles.get(signature);
    const profile = { id: profiles++, words: keyedWords, keyedPairs, flat };
    if (unaryProfiles) unaryProfiles.set(signature, profile);
    if (crossLinks) {
      for (const [unary, byKey] of crossLinks) {
        const cross = unary.has(k) && byKey.get(k);
        if (cross) (profile.cross ||= []).push(cross);
      }
    }
    return node.profile = profile;
  };
  if (incoming.length) return read;
  const open = read(0);
  return () => open;
}

// Only incoming rows, linked key dimensions, local ties and the available
// budget can distinguish keys here. Cache flat fits separately from the
// incoming rows and from keyed values read only by a link's bit check.
const flatDomainsOf = kn => FLAT.map(s => tieWords(aliveOf(kn.dom[s]))).flat();

function groupKeys(kn, incoming, outgoing, hasOrders, maxClasses, starWork = null, arms = null, withCross = false, rowDomains) {
  // Only a focal key needs a separate row profile for each neighbor.
  const rowsAt = arms ? null : readRows(incoming, withCross, rowDomains);
  const armRowsAt = arms?.map(arm => arm.incoming.length ? readRows(arm.incoming, false, flatDomainsOf(arm.partner)) : null);
  const hasArmRows = armRowsAt?.some(Boolean);
  const fieldsUsed = outgoingFields(outgoing);
  if (withCross) {
    for (const j of incoming) for (const { target, other, otherOnDefender } of j.crossRows || []) {
      fieldsUsed.add(fields[target]);
      if (otherOnDefender) fieldsUsed.add(fields[other]);
    }
    for (const j of outgoing) for (const { other, otherOnDefender } of j.crossRows || []) {
      if (other >= 0 && !otherOnDefender) fieldsUsed.add(fields[other]);
    }
  }
  const keyed = keyFields.map((_, i) => i).filter(i => fieldsUsed.has(fields[i + 3]));
  const keyedInFlatFits = keyedFitFields(outgoing);
  const totalDims = keyed.filter(i => keyedInFlatFits.has(fields[i + 3]));
  const keyedTies = pairNames.map(n => kn.ties?.[KEYED]?.[n] || null);
  const hasKeyedTies = keyedTies.some(Boolean);
  const locallyTied = FLAT.map((s, i) => !!kn.ties?.[s]
    || flatPairs.some((p, j) => p.includes(i) && (kn.ties?.[pairNames[j]] || keyedTies[j])));
  const flatUsed = FLAT.map((s, i) => fieldsUsed.has(s) || locallyTied[i] || (i === 2 && hasOrders));
  const usesPairs = outgoing.some(j => j.pairRows?.length || (withCross && j.crossRows?.length));
  const tieToKey = incoming.length > 0 || hasArmRows || keyed.length > 0 || usesPairs;
  const keyTies = locallyTied.map((local, i) => local || (tieToKey && flatUsed[i]));
  const pairTies = flatPairs.map(([a, b]) => flatUsed[a] && flatUsed[b]);
  const pairWords = pairNames.map(name => {
    const tie = kn.ties?.[name];
    return tie && Array.from({ length: SPAN }, (_, v) => tieWords(aliveOf(tie.subarray(v * SPAN, (v + 1) * SPAN))));
  });
  const domains = flatDomainsOf(kn);
  const flatTies = FLAT.map(s => kn.ties?.[s]);
  const hasKeyTies = flatTies.some(Boolean);
  const locals = new Map();
  const groups = new Map();
  for (let k = kn.keys.indexOf(1); k >= 0; k = kn.keys.indexOf(1, k + 1)) {
    if (starWork && !spendStar(starWork, 'keys')) return null;
    const room = BUDGET - KEY_SUM[k];
    let localKey = room;
    const words = hasKeyTies ? domains.map((word, i) => {
      const tie = flatTies[i >> 1];
      return tie ? (word & tie[2 * k + (i & 1)]) >>> 0 : word;
    }) : domains;
    if (hasKeyTies) localKey += `|${words}`;
    if (hasKeyedTies) localKey += `|K${keyedTies[0]?.at[k] || 0},${keyedTies[1]?.at[k] || 0},${keyedTies[2]?.at[k] || 0}`;
    for (const i of totalDims) localKey += `|${keyFields[i][k]}`;
    let local = locals.get(localKey);
    if (!local) {
      const localKeyed = hasKeyedTies ? keyedTies.map(t => (t && t.at[k] ? t.tables[t.at[k]] : null)) : null;
      local = {
        id: locals.size, room, words, key: k, fits: new Map(),
        ...(localKeyed && (localKeyed[0] || localKeyed[1] || localKeyed[2]) ? { keyed: localKeyed } : {}),
      };
      locals.set(localKey, local);
    }
    const rows = armRowsAt ? (hasArmRows ? armRowsAt.map(read => read && read(k)) : armRowsAt) : rowsAt(k);
    let signature = local.id;
    if (hasArmRows) {
      for (const row of rows) if (row) signature += `|${row.id}`;
    } else if (!armRowsAt) {
      signature += `|${rows.id}`;
    }
    for (const i of keyed) signature += `|${keyFields[i][k]}`;
    let group = groups.get(signature);
    if (!group) {
      if (groups.size === maxClasses) {
        if (starWork) starWork.capped = 'classes';
        return null;
      }
      group = { keys: [], rows, local, matches: new Map() };
      groups.set(signature, group);
    }
    group.keys.push(k);
  }
  return { kn, groups: [...groups.values()], domains, keyed, keyTies, pairTies, pairWords, fitCount: 0 };
}

function keyedAllow(endpoint, group, { words, keyedPairs }) {
  const key = group.keys[0];
  for (const i of endpoint.keyed) {
    const v = keyFields[i][key];
    if (!(v === 32 ? words[2 * i + 1] : words[2 * i] & (1 << v))) return false;
  }
  for (const [a, b, table] of keyedPairs || []) {
    if (!bit(table, keyFields[b][key], 2 * keyFields[a][key])) return false;
  }
  return true;
}

function flatChoices(local, flat, domains) {
  if (local.room < 0) return null;
  const floor = [0, 0, 0];
  const sums = [0, 0, 0];
  for (const [a, b, min] of flat.minimums) {
    if (a >= 3 && b >= 3) {
      if (keyFields[a - 3][local.key] + keyFields[b - 3][local.key] < min) return null;
    } else if (a >= 3 || b >= 3) {
      const i = Math.min(a, b);
      const keyed = keyFields[Math.max(a, b) - 3][local.key];
      floor[i] = Math.max(floor[i], min - keyed);
    } else if (a === b) {
      floor[a] = Math.max(floor[a], Math.ceil(min / 2));
    } else {
      sums[a + b - 1] = Math.max(sums[a + b - 1], min);
    }
  }
  if (floor[0] >= SPAN || floor[1] >= SPAN || floor[2] >= SPAN) return null;
  const lw = local.words;
  const fw = flat.words;
  let w0 = lw[0] & fw[0] & domains[0];
  let w1 = lw[1] & fw[1] & domains[1];
  let w2 = lw[2] & fw[2] & domains[2];
  let w3 = lw[3] & fw[3] & domains[3];
  let w4 = lw[4] & fw[4] & domains[4];
  let w5 = lw[5] & fw[5] & domains[5];
  if (flat.mixedPairs) {
    const mp = flat.mixedPairs;
    for (let i = 0; i < mp.length; i++) {
      const [keyed, flatStat, table] = mp[i];
      const at = 2 * keyFields[keyed][local.key];
      if (flatStat === 0) { w0 &= table[at]; w1 &= table[at + 1]; }
      else if (flatStat === 1) { w2 &= table[at]; w3 &= table[at + 1]; }
      else { w4 &= table[at]; w5 &= table[at + 1]; }
    }
  }
  const atkLo = (w0 & (floor[0] < 32 ? -1 << floor[0] : 0)) >>> 0;
  const atkHi = w1 & 1;
  const spaLo = (w2 & (floor[1] < 32 ? -1 << floor[1] : 0)) >>> 0;
  const spaHi = w3 & 1;
  return {
    linkedFlats: flat.linkedFlats,
    localKeyed: local.keyed || null,
    atks: wordValues(atkLo, atkHi),
    spas: wordValues(spaLo, spaHi),
    atkLo, atkHi, spaLo, spaHi,
    speedLo: w4, speedHi: w5, minSpeed: floor[2], room: local.room, sums,
  };
}

// With only masks and an upper budget, each flat can use the minima of the
// other two. Nontrivial pair constraints and exact spending need the full scan.
function simpleFlats(endpoint, fit) {
  if (endpoint.kn.spent) return false;
  if (fit.localKeyed) return false;
  const pw = endpoint.pairWords;
  if (pw[0] || pw[1] || pw[2]) return false;
  const lf = fit.linkedFlats;
  if (lf && (lf[0] || lf[1] || lf[2])) return false;
  const s = fit.sums;
  return !(s[0] || s[1] || s[2]);
}

const lowWordThrough = max => max < 0 ? 0 : max >= 31 ? -1 : (1 << (max + 1)) - 1;

function popcount32(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function simpleSpeed(fit, lo, hi) {
  const max = fit.room - (fit.atks[0] ?? Infinity) - (fit.spas[0] ?? Infinity);
  if (max < fit.minSpeed) return [0, 0];
  return [
    fit.minSpeed < 32 ? lo & (-1 << fit.minSpeed) & lowWordThrough(max) : 0,
    max >= 32 ? hi : 0,
  ];
}

// If an attacking stat participates only in the point budget, every
// pair of the other stats that fits at any value also fits at its
// minimum. A fixed total or a minimum sum with that stat breaks this.
function freeAttack(endpoint, fit) {
  if (endpoint.kn.spent) return -1;
  const tied = i => endpoint.pairWords[i] || fit.linkedFlats?.[i] || fit.localKeyed?.[i] || fit.sums[i];
  if (tied(0)) return -1;
  if (fit.atks.length > 1 && !tied(1)) return 0;
  if (fit.spas.length > 1 && !tied(2)) return 1;
  return -1;
}

// A fixed Attack and Special Attack leave a mask of Speeds. Each minimum
// touching Speed and the budget give inclusive bounds on that same mask.
function visitFlat(endpoint, fit, speedLo, speedHi, work, visit, minimum = -1) {
  if (!fit || !(speedLo | speedHi)) return true;
  const atks = fit.atks;
  const spas = fit.spas;
  const nAtks = atks.length;
  const nSpas = spas.length;
  const isStar = !!work.star;
  if (isStar && !spendStar(work, 'flat', nAtks)) return false;
  const maxFP = work.maxFlatPairs ?? MAX_FLAT_PAIRS;
  const [atkSpa, atkSpe, spaSpe] = endpoint.pairWords;
  const [minAtkSpa, minAtkSpe, minSpaSpe] = fit.sums;
  const lf = fit.linkedFlats;
  const linkedAtkSpa = lf ? lf[0] : null;
  const linkedAtkSpe = lf ? lf[1] : null;
  const linkedSpaSpe = lf ? lf[2] : null;
  const lk = fit.localKeyed;
  const localAtkSpa = lk ? lk[0] : null;
  const localAtkSpe = lk ? lk[1] : null;
  const localSpaSpe = lk ? lk[2] : null;
  const room = fit.room;
  const minSpeed = fit.minSpeed;
  const spent = !!endpoint.kn.spent;
  for (let ai = 0; ai < nAtks; ai++) {
    const atk = atks[ai];
    const atkLo = speedLo & (atkSpe ? atkSpe[atk][0] : -1) & (linkedAtkSpe ? linkedAtkSpe[2 * atk] : -1) & (localAtkSpe ? localAtkSpe[2 * atk] : -1);
    const atkHi = speedHi & (atkSpe ? atkSpe[atk][1] : 1) & (linkedAtkSpe ? linkedAtkSpe[2 * atk + 1] : 1) & (localAtkSpe ? localAtkSpe[2 * atk + 1] : 1);
    if (!(atkLo | atkHi)) continue;
    if (isStar ? !spendStar(work, 'flat', nSpas) : (work.flatPairs += nSpas) > maxFP) return false;
    // Still charge the original scan, including its exact stopping point.
    if (minimum === 0 && ai) continue;
    const atkSpaRow = atkSpa ? atkSpa[atk] : null;
    const linkedAtkOff = linkedAtkSpa ? 2 * atk : 0;
    const localAtkOff = localAtkSpa ? 2 * atk : 0;
    const minFromAtk = minAtkSpe - atk;
    const baseMin = minSpeed > minFromAtk ? minSpeed : minFromAtk;
    const roomAtk = room - atk;
    const end = minimum === 1 ? 1 : nSpas;
    for (let si = 0; si < end; si++) {
      const spa = spas[si];
      if (atk + spa < minAtkSpa || (atkSpaRow && !bit(atkSpaRow, spa))
        || (linkedAtkSpa && !bit(linkedAtkSpa, spa, linkedAtkOff))
        || (localAtkSpa && !bit(localAtkSpa, spa, localAtkOff))) continue;
      const left = roomAtk - spa;
      let min = baseMin;
      const mSpa = minSpaSpe - spa;
      if (mSpa > min) min = mSpa;
      if (spent && left > min) min = left;
      if (left < min || min >= SPAN) continue;
      const lo = min >= 32 ? 0 : atkLo & (spaSpe ? spaSpe[spa][0] : -1)
        & (linkedSpaSpe ? linkedSpaSpe[2 * spa] : -1) & (localSpaSpe ? localSpaSpe[2 * spa] : -1)
        & (-1 << min) & (left >= 31 ? -1 : (1 << (left + 1)) - 1);
      const hi = left < 32 ? 0 : atkHi & (spaSpe ? spaSpe[spa][1] : 1)
        & (linkedSpaSpe ? linkedSpaSpe[2 * spa + 1] : 1) & (localSpaSpe ? localSpaSpe[2 * spa + 1] : 1);
      if ((lo | hi) && visit(atk, spa, lo, hi)) return true;
    }
  }
  return true;
}

function feasibleFlat(endpoint, local, flat, work) {
  if (local.fits.has(flat)) return local.fits.get(flat);
  if (work.star ? !spendStar(work, 'profiles') : ++work.profiles > (work.maxProfiles ?? MAX_FLAT_PROFILES)) return undefined;
  let fit = flatChoices(local, flat, endpoint.domains);
  if (fit) {
    let supportedLo = 0;
    let supportedHi = 0;
    if (simpleFlats(endpoint, fit)) {
      [supportedLo, supportedHi] = simpleSpeed(fit, fit.speedLo, fit.speedHi);
    } else {
      const scanned = visitFlat(endpoint, fit, fit.speedLo, fit.speedHi, work, (_, __, lo, hi) => {
        supportedLo |= lo;
        supportedHi |= hi;
        return supportedLo === fit.speedLo && supportedHi === fit.speedHi;
      }, freeAttack(endpoint, fit));
      if (!scanned) return undefined;
    }
    fit = supportedLo | supportedHi ? { ...fit, lo: supportedLo, hi: supportedHi, id: endpoint.fitCount++ } : null;
  }
  local.fits.set(flat, fit);
  return fit;
}

function speedRules(a, A, B, orders) {
  const nature = kn => kn.nature ? canonicalNatureName(kn.nature) : null;
  const aNature = nature(A);
  const bNature = nature(B);
  const rules = [];
  for (const { fast, tf, ts, tfByNature, tsByNature, strict } of orders) {
    const forward = fast === a;
    const f = tfByNature?.[forward ? aNature : bNature] || tf;
    const s = tsByNature?.[forward ? bNature : aNature] || ts;
    if (f?.length !== SPAN || s?.length !== SPAN
      || Array.from(f).some(v => !Number.isFinite(v)) || Array.from(s).some(v => !Number.isFinite(v))) continue;
    rules.push({ forward, f, s, strict });
  }
  return rules;
}

function speedTable(A, B, allows) {
  const table = new Uint32Array(SPAN * 2);
  const aValues = aliveOf(A.dom.spe);
  const bValues = aliveOf(B.dom.spe);
  let all = true;
  for (const va of aValues) {
    const vs = bValues.filter(vb => allows(va, vb));
    if (vs.length < bValues.length) all = false;
    const [lo, hi] = tieWords(vs);
    table[2 * va] = lo;
    table[2 * va + 1] = hi;
  }
  return all ? null : table;
}

function compatibleSpeeds(rules, A, B, through = null) {
  if (!rules.length) return through;
  return speedTable(A, B, (va, vb) => (!through || bit(through, vb, 2 * va)) && rules.every(({ forward, f, s, strict }) => {
    const x = f[forward ? va : vb];
    const y = s[forward ? vb : va];
    return strict ? x > y : x >= y;
  }));
}

function speedNeighbors(orders) {
  const neighbors = new Map();
  const seen = new Set();
  for (const o of orders) {
    if (!o.tf || !o.ts || o.fast === o.slow) continue;
    const key = speedOrderKey(o);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!neighbors.has(o.fast)) neighbors.set(o.fast, new Map());
    if (!neighbors.has(o.slow)) neighbors.set(o.slow, new Map());
    const fast = neighbors.get(o.fast);
    const slow = neighbors.get(o.slow);
    let rules = fast.get(o.slow);
    if (!rules) {
      rules = [];
      fast.set(o.slow, rules);
      slow.set(o.fast, rules);
    }
    rules.push(o);
  }
  return neighbors;
}

function sharedSpeedNeighbors(knowledge, neighbors) {
  const cache = new Map();
  const direct = (a, b) => {
    const orders = neighbors.get(a)?.get(b);
    if (!orders) return null;
    const key = `${a}|${b}`;
    if (cache.has(key)) return cache.get(key);
    const A = knowledge.get(a);
    const B = knowledge.get(b);
    if (!A?.dom?.spe || !B?.dom?.spe || A.natures || B.natures) return null;
    const table = compatibleSpeeds(speedRules(a, A, B, orders), A, B);
    cache.set(key, table);
    return table;
  };
  return (a, b) => {
    const paths = [];
    for (const mid of neighbors.get(a)?.keys() || []) {
      if (!neighbors.get(b)?.has(mid)) continue;
      const left = direct(a, mid);
      const right = direct(b, mid);
      if (left && right) paths.push([left, right]);
    }
    // Both endpoints must admit the same Speed for each common neighbor.
    // One unrestricted edge cannot impose a new constraint between them.
    return paths.length ? speedTable(knowledge.get(a), knowledge.get(b), (va, vb) => paths.every(([left, right]) => (
      (left[2 * va] & right[2 * vb]) || (left[2 * va + 1] & right[2 * vb + 1])
    ))) : null;
  };
}

// One exact 33-bit number per fit, including the point above the
// 32-bit mask. Most matches only need one insertion.
const HIGH_BIT = 2 ** 32;
function addMatch(matches, fit, lo, hi) {
  const prev = matches.get(fit) || 0;
  const next = ((prev | lo) >>> 0) + (hi || prev >= HIGH_BIT ? HIGH_BIT : 0);
  if (next !== prev) matches.set(fit, next);
}

function speedMatches(fa, fb, speeds) {
  if (!speeds) return [fa.lo, fa.hi, fb.lo, fb.hi];
  let aLo = 0, aHi = 0, bLo = 0, bHi = 0;
  for (let rest = fa.lo, high = fa.hi; rest || high;) {
    const v = rest ? 31 - Math.clz32(rest & -rest) : 32;
    if (rest) rest &= rest - 1;
    else high = 0;
    const matchLo = speeds[2 * v] & fb.lo;
    const matchHi = speeds[2 * v + 1] & fb.hi;
    if (!(matchLo | matchHi)) continue;
    if (v < 32) aLo |= 1 << v;
    else aHi = 1;
    bLo |= matchLo;
    bHi |= matchHi;
  }
  return aLo | aHi ? [aLo, aHi, bLo, bHi] : null;
}

// Six unary words followed by three 33-row flat pair masks. Pair masks use
// the same two-word encoding as a key tie while they are being built.
const projectionSize = 6 + flatPairs.length * SPAN * 2;
const pairOffset = (i, v) => 6 + (i * SPAN + v) * 2;
function addFlatSupport(support, pairTies, atk, spa, speedLo, speedHi) {
  support[atk < 32 ? 0 : 1] |= 1 << (atk & 31);
  support[spa < 32 ? 2 : 3] |= 1 << (spa & 31);
  support[4] |= speedLo;
  support[5] |= speedHi;
  if (pairTies?.[0]) support[pairOffset(0, atk) + (spa >>> 5)] |= 1 << (spa & 31);
  if (pairTies?.[1]) {
    support[pairOffset(1, atk)] |= speedLo;
    support[pairOffset(1, atk) + 1] |= speedHi;
  }
  if (pairTies?.[2]) {
    support[pairOffset(2, spa)] |= speedLo;
    support[pairOffset(2, spa) + 1] |= speedHi;
  }
}

const spendFlat = (work, n) => work.star ? spendStar(work, 'flat', n)
  : (work.flatPairs += n) <= (work.maxFlatPairs ?? MAX_FLAT_PAIRS);

// A pair found at the minimum of the free stat supports that stat
// through room - cost(pair). For each member of the pair, record its
// highest such endpoint. A suffix union recovers all the pair rows,
// including holes in the free stat's domain.
function projectFreeAttack(endpoint, fit, lo, hi, work, pairTies, support, free) {
  const other = 1 - free;
  const freeLo = free ? fit.spaLo : fit.atkLo;
  const freeHi = free ? fit.spaHi : fit.atkHi;
  let max = -1;
  const ok = visitFlat(endpoint, fit, lo, hi, work, (atk, spa, sl, sh) => {
    const v = free ? atk : spa;
    const room = fit.room - v;
    const end = Math.min(32, room - firstValue(sl, sh));
    if (end > max) max = end;
    support[2 * other + (v >>> 5)] |= 1 << (v & 31);
    if (pairTies[0]) {
      if (free) {
        const at = pairOffset(0, v);
        support[at] = freeLo & lowWordThrough(end);
        support[at + 1] = end === 32 ? freeHi : 0;
      } else {
        support[pairOffset(0, end) + (v >>> 5)] |= 1 << (v & 31);
      }
    }
    if (pairTies[1 + other]) {
      const at = pairOffset(1 + other, v);
      support[at] = sl;
      support[at + 1] = sh;
    }
    if (pairTies[1 + free]) {
      // v is ascending, so the first appearance of each Speed gives
      // its cheapest partner and hence its largest free-stat endpoint.
      for (let bits = sl & ~support[4]; bits; bits &= bits - 1) {
        const bit = bits & -bits;
        const speed = 31 - Math.clz32(bit);
        support[pairOffset(1 + free, Math.min(32, room - speed))] |= bit;
      }
      if (sh && !support[5]) support[pairOffset(1 + free, Math.min(32, room - 32)) + 1] = 1;
    }
    support[4] |= sl;
    support[5] |= sh;
  }, free);
  if (!ok) return null;
  support[2 * free] = freeLo & lowWordThrough(max);
  support[2 * free + 1] = max === 32 ? freeHi : 0;
  for (let pair = free ? 2 : 0; pair <= 1 + free; pair++) {
    if (!pairTies[pair]) continue;
    let l = 0, h = 0;
    for (let v = max; v >= 0; v--) {
      const at = pairOffset(pair, v);
      l |= support[at];
      h |= support[at + 1];
      const keep = v === 32 ? freeHi : freeLo & (1 << v);
      support[at] = keep ? l : 0;
      support[at + 1] = keep ? h : 0;
    }
  }
  return support;
}

function flatSupport(endpoint, fit, lo, hi, work, pairTies = endpoint.pairTies) {
  const hasPairTies = !!(pairTies[0] || pairTies[1] || pairTies[2]);
  const support = new Uint32Array(hasPairTies ? projectionSize : 6);
  // With only masks and a budget, a flat's support comes from the minima of
  // the other two, as in simpleSpeed.
  if (fit && simpleFlats(endpoint, fit)) {
    const [sl, sh] = simpleSpeed(fit, lo, hi);
    if (!(sl | sh)) return support;
    const m0 = fit.atks[0];
    const m1 = fit.spas[0];
    const m2 = firstValue(sl, sh);
    const c0 = fit.room - m1 - m2;
    const c1 = fit.room - m0 - m2;
    if (!spendFlat(work, fit.atks.length + fit.spas.length)) return null;
    support[0] = (fit.atkLo & lowWordThrough(c0)) >>> 0;
    support[1] = c0 >= 32 ? fit.atkHi : 0;
    support[2] = (fit.spaLo & lowWordThrough(c1)) >>> 0;
    support[3] = c1 >= 32 ? fit.spaHi : 0;
    support[4] = sl;
    support[5] = sh;
    if (hasPairTies) {
      for (let i = 0; i < flatPairs.length; i++) {
        if (!pairTies[i]) continue;
        const [a, b] = flatPairs[i];
        const vLo = support[2 * a];
        const vHi = support[2 * a + 1];
        const count = popcount32(vLo) + (vHi & 1);
        if (!spendFlat(work, count)) return null;
        const otherMin = 3 - a - b === 0 ? m0 : 3 - a - b === 1 ? m1 : m2;
        const base = fit.room - otherMin;
        const bLo = support[2 * b];
        const bHi = support[2 * b + 1];
        const pBase = 6 + i * SPAN * 2;
        let bits = vLo;
        while (bits) {
          const bit = bits & -bits;
          const v = 31 - Math.clz32(bit);
          const left = base - v;
          const at = pBase + 2 * v;
          support[at] = bLo & lowWordThrough(left);
          support[at + 1] = left >= 32 ? bHi : 0;
          bits ^= bit;
        }
        if (vHi & 1) {
          const left = base - 32;
          const at = pBase + 64;
          support[at] = bLo & lowWordThrough(left);
          support[at + 1] = left >= 32 ? bHi : 0;
        }
      }
    }
    return support;
  }
  const free = fit ? freeAttack(endpoint, fit) : -1;
  if (free !== -1) return projectFreeAttack(endpoint, fit, lo, hi, work, pairTies, support, free);
  if (!visitFlat(endpoint, fit, lo, hi, work, (atk, spa, speedLo, speedHi) => {
    addFlatSupport(support, pairTies, atk, spa, speedLo, speedHi);
  })) return null;
  return support;
}

// Pack the flat fields a cross row can distinguish. The other fields are
// existentially quantified by visitFlat, with all local ties and budgets.
const flatFieldMask = i => i >= 0 && i < FLAT.length ? 63 << (6 * i) : 0;
const flatSpeedMask = flatFieldMask(2);
const flatValue = (code, i) => (code >>> (6 * i)) & 63;
const crossValue = (code, key, i) => i < 0 ? 0 : i < FLAT.length ? flatValue(code, i) : keyFields[i - FLAT.length][key];

function visitPatterns(endpoint, fit, mask, work, visit) {
  const scanned = visitFlat(endpoint, fit, fit.lo, fit.hi, work, (atk, spa, lo, hi) => {
    const base = (atk | (spa << 6)) & mask;
    if (!(mask & flatSpeedMask)) {
      if (--work.cross < 0) return true;
      visit(base, atk, spa, lo, hi);
    } else {
      for (const spe of wordValues(lo, hi)) {
        if (--work.cross < 0) return true;
        visit(base | (spe << 12), atk, spa, spe < 32 ? 1 << spe : 0, +(spe === 32));
      }
    }
  });
  return scanned && work.cross >= 0;
}

function flatPatterns(endpoint, fit, mask, work) {
  const cache = (fit.patterns ||= new Map());
  if (cache.has(mask)) return cache.get(mask);
  let patterns;
  if (!mask) patterns = new Set([0]);
  else if (mask === flatSpeedMask) patterns = new Set(wordValues(fit.lo, fit.hi).map(spe => spe << 12));
  else {
    patterns = new Set();
    if (!visitPatterns(endpoint, fit, mask, work, code => patterns.add(code))) return null;
  }
  cache.set(mask, patterns);
  return patterns;
}

function crossMatches(a, ca, fa, b, cb, fb, speeds, work) {
  const ab = cb.rows.cross || [];
  const ba = ca.rows.cross || [];
  let aMask = speeds ? flatSpeedMask : 0;
  let bMask = aMask;
  for (const { via, other, otherOnDefender, target } of ab) {
    aMask |= flatFieldMask(via) | (otherOnDefender ? 0 : flatFieldMask(other));
    bMask |= flatFieldMask(target) | (otherOnDefender ? flatFieldMask(other) : 0);
  }
  for (const { via, other, otherOnDefender, target } of ba) {
    bMask |= flatFieldMask(via) | (otherOnDefender ? 0 : flatFieldMask(other));
    aMask |= flatFieldMask(target) | (otherOnDefender ? flatFieldMask(other) : 0);
  }
  const avs = flatPatterns(a, fa, aMask, work);
  const bvs = avs && flatPatterns(b, fb, bMask, work);
  if (!bvs) return false;
  const aKey = ca.keys[0];
  const bKey = cb.keys[0];
  const allows = (rows, v, k, w, l) => rows.every(row => crossAllows(row, crossValue(v, k, row.via),
    row.otherOnDefender ? crossValue(w, l, row.other) : crossValue(v, k, row.other),
    crossValue(w, l, row.target), work));
  const aKeep = new Set();
  const bKeep = new Set();
  for (const av of avs) {
    for (const bv of bvs) {
      if ((work.cross -= 1 + ab.length + ba.length) < 0) return false;
      if (aKeep.has(av) && bKeep.has(bv)) continue;
      if (speeds && !bit(speeds, flatValue(bv, 2), 2 * flatValue(av, 2))) continue;
      if (!allows(ab, av, aKey, bv, bKey) || !allows(ba, bv, bKey, av, aKey)) continue;
      aKeep.add(av);
      bKeep.add(bv);
      if (bKeep.size === bvs.size) break;
    }
  }
  if (work.cross < 0) return false;
  const project = (endpoint, group, fit, mask, patterns, keep) => {
    if (!keep.size) return true;
    if (keep.size === patterns.size) {
      addMatch(group.matches, fit, fit.lo, fit.hi);
      return true;
    }
    if (mask === flatSpeedMask) {
      const [lo, hi] = tieWords([...keep].map(code => flatValue(code, 2)));
      addMatch(group.matches, fit, lo | 0, hi);
      return true;
    }
    const support = (group.flatSupport ||= new Uint32Array(projectionSize));
    return visitPatterns(endpoint, fit, mask, work, (code, atk, spa, lo, hi) => {
      if (keep.has(code)) addFlatSupport(support, endpoint.pairTies, atk, spa, lo, hi);
    });
  };
  return project(a, ca, fa, aMask, avs, aKeep) && project(b, cb, fb, bMask, bvs, bKeep);
}

function missingWord(before, after, i) {
  return (before[i] & ~after[i]) | (before[i + 1] & ~after[i + 1]);
}

function missingPair(before, after, i) {
  for (let v = 0; v < SPAN; v++) if (missingWord(before, after, pairOffset(i, v))) return true;
  return false;
}

// A fit adds only the Attacks, Special Attacks and Speeds it allows. When the
// support it joins already holds all of them, scanning it adds nothing.
const hasValue = (words, at, v) => words[at + (v >>> 5)] & (1 << (v & 31));

function ownCovers(fit, own) {
  return !(fit.lo & ~own[4]) && !(fit.hi & ~own[5])
    && !(fit.atkLo & ~own[0]) && !(fit.atkHi & ~own[1])
    && !(fit.spaLo & ~own[2]) && !(fit.spaHi & ~own[3]);
}

function supportCovers(endpoint, fit, support) {
  const [atkSpa, atkSpe, spaSpe] = endpoint.pairTies;
  if (!ownCovers(fit, support)) return false;
  if (atkSpe || atkSpa) {
    const atks = fit.atks;
    for (let i = 0; i < atks.length; i++) {
      const atk = atks[i];
      if (atkSpe) {
        const off = pairOffset(1, atk);
        if ((fit.lo & ~support[off]) | (fit.hi & ~support[off + 1])) return false;
      }
      if (atkSpa) {
        const off = pairOffset(0, atk);
        if ((fit.spaLo & ~support[off]) | (fit.spaHi & ~support[off + 1])) return false;
      }
    }
  }
  if (spaSpe) {
    const spas = fit.spas;
    for (let i = 0; i < spas.length; i++) {
      const off = pairOffset(2, spas[i]);
      if ((fit.lo & ~support[off]) | (fit.hi & ~support[off + 1])) return false;
    }
  }
  return true;
}

// With `keyed`, each group also keeps its own flat pair support, for keyed
// pair ties. A fit the whole support already covers is scanned for that
// alone, on work of its own: when that runs out, the endpoint gets no keyed
// ties. The projection is the one without them, on no more of `work`.
function projectEndpoint(endpoint, work, keyed = false) {
  const support = new Uint32Array(projectionSize);
  // Fits are numbered within this endpoint. Keep a single result per
  // fit directly, and allocate a map only for distinct Speed subsets.
  const first = new Array(endpoint.fitCount);
  const firstSpeeds = new Float64Array(endpoint.fitCount);
  const more = new Map();
  // Support only grows, so a fit it once covered stays covered.
  const covered = new Set();
  let pairs = keyed && endpoint.pairTies.some(Boolean);
  const extra = pairs && { flatPairs: 0, maxFlatPairs: work.maxFlatPairs ?? MAX_FLAT_PAIRS };
  endpoint.keyedPairs = pairs;
  for (const group of endpoint.groups) {
    if (group.sameMatches) {
      group.support = group.sameMatches.support;
      continue;
    }
    if (!group.matches.size && !group.flatSupport) continue;
    const own = new Uint32Array(pairs ? projectionSize : 6);
    if (group.flatSupport) {
      own.set(group.flatSupport.subarray(0, own.length));
      // A support with no pair masks leaves this group's pairs open.
      if (pairs && group.flatSupport.length < projectionSize) group.openPairs = true;
      for (let i = 0; i < group.flatSupport.length; i++) support[i] |= group.flatSupport[i];
    }
    for (const [fit, speedKey] of group.matches) {
      if (pairs && supportCovers(endpoint, fit, own)) continue;
      const id = fit.id;
      let flat = first[id];
      let others;
      if (flat && firstSpeeds[id] !== speedKey) {
        others = more.get(id);
        if (!others) more.set(id, others = new Map());
        flat = others.get(speedKey);
      }
      if (!flat) {
        const known = ownCovers(fit, own) && (covered.has(fit) || (supportCovers(endpoint, fit, support) && covered.add(fit)));
        if (known && !pairs) continue;
        flat = flatSupport(endpoint, fit, speedKey | 0, +(speedKey >= HIGH_BIT), known ? extra : work);
        if (!flat && !known) return null;
        if (!flat) {
          pairs = false;
          endpoint.keyedPairs = false;
          count('joint keyed pair work capped');
          continue;
        }
        if (others) others.set(speedKey, flat);
        else {
          first[id] = flat;
          firstSpeeds[id] = speedKey;
        }
        if (!known) for (let i = 0; i < flat.length; i++) support[i] |= flat[i];
      }
      for (let i = 0; i < 6; i++) own[i] |= flat[i];
      // A fit's pair rows are empty outside its own first values.
      if (pairs) {
        for (let i = 0; i < flatPairs.length; i++) {
          if (!endpoint.pairTies[i]) continue;
          for (const v of flatPairs[i][0] === 0 ? fit.atks : fit.spas) {
            const at = pairOffset(i, v);
            own[at] |= flat[at];
            own[at + 1] |= flat[at + 1];
          }
        }
      }
    }
    group.support = own;
  }
  return projectionOf(endpoint, support, work);
}

// A group's own pair support becomes a keyed pair tie on its keys where it
// leaves out a pair the whole support keeps beside the group's own values
// and the group's room still fits beside the third stat's least own value.
function applyKeyedPairs({ kn, groups, pairTies, keyedPairs }, support) {
  if (!keyedPairs) return 0;
  let narrowed = 0;
  for (const [i, [a, b]] of flatPairs.entries()) {
    if (!pairTies[i]) continue;
    const c = 3 - a - b;
    const entries = [];
    for (const group of groups) {
      const own = group.support;
      if (!own || own.length < projectionSize || group.openPairs) continue;
      const thirds = wordValues(own[2 * c], own[2 * c + 1]);
      if (!thirds.length) continue;
      const bLo = own[2 * b];
      const bHi = own[2 * b + 1];
      let cuts = false;
      for (const x of wordValues(own[2 * a], own[2 * a + 1])) {
        const at = pairOffset(i, x);
        // The pairs the knowledge would keep here and the group does not.
        let lo = (support[at] & bLo & ~own[at]) >>> 0;
        let hi = support[at + 1] & bHi & ~own[at + 1];
        if (!(lo | hi)) continue;
        if (kn.spent) {
          let fit = 0;
          for (const z of thirds) {
            const y = group.local.room - x - z;
            if (y >= 0 && y < 32) fit |= 1 << y;
          }
          if (!thirds.some(z => group.local.room - x - z === 32)) hi = 0;
          lo &= fit;
        } else {
          const room = group.local.room - x - thirds[0];
          lo &= lowWordThrough(room);
          if (room < 32) hi = 0;
        }
        if (lo | hi) { cuts = true; break; }
      }
      if (!cuts) continue;
      const table = new Uint32Array(2 * SPAN);
      for (const x of wordValues(own[2 * a], own[2 * a + 1])) {
        const at = pairOffset(i, x);
        table[2 * x] = (own[at] & bLo) >>> 0;
        table[2 * x + 1] = own[at + 1] & bHi;
      }
      entries.push({ keys: group.keys, table });
    }
    if (entries.length) narrowed += narrowKeyedPair(kn, pairNames[i], entries);
  }
  if (narrowed) count('joint keyed pair keys narrowed', narrowed);
  return narrowed;
}

function projectionOf(endpoint, support, work) {
  // Materialize a tie only if it cuts a pair that the surviving keys,
  // domains, budget and previous ties would otherwise still allow.
  const keyTies = FLAT.map(() => false);
  const pairTies = flatPairs.map(() => false);
  const pairCandidates = flatPairs.map(([a, b], i) => endpoint.pairTies[i]
    && wordValues(support[2 * a], support[2 * a + 1])
      .some(v => (support[2 * b] & ~support[pairOffset(i, v)]) || (support[2 * b + 1] & ~support[pairOffset(i, v) + 1])));
  const localSupport = new Map();
  for (const { local, support: own } of endpoint.groups) {
    if (!own) continue;
    const keyCandidates = endpoint.keyTies.map((enabled, i) => enabled && !keyTies[i] && missingWord(support, own, 2 * i));
    if (!keyCandidates.some(Boolean) && !pairCandidates.some((candidate, i) => candidate && !pairTies[i])) continue;
    let baseline = localSupport.get(local);
    if (!baseline) {
      const fit = flatChoices(local, openRow, support);
      baseline = flatSupport(endpoint, fit, fit?.speedLo, fit?.speedHi, work, pairCandidates);
      if (!baseline) return null;
      localSupport.set(local, baseline);
    }
    for (let i = 0; i < FLAT.length; i++) {
      if (keyCandidates[i] && missingWord(baseline, own, 2 * i)) keyTies[i] = true;
    }
    for (let i = 0; i < flatPairs.length; i++) {
      if (pairCandidates[i] && !pairTies[i] && missingPair(baseline, support, i)) pairTies[i] = true;
    }
  }
  return { support, keyTies, pairTies };
}

function applyProjection({ kn, groups }, { support, keyTies, pairTies }, intersect = false) {
  let removed = 0;
  for (const [i, stat] of FLAT.entries()) {
    const dom = kn.dom[stat];
    for (let v = 0; v < SPAN; v++) {
      if (dom[v] && !(support[2 * i + (v >>> 5)] & (1 << (v & 31)))) { dom[v] = 0; removed++; }
    }
  }
  const previous = intersect ? FLAT.map(stat => kn.ties?.[stat]) : [];
  const ties = keyTies.map((keep, i) => keep && ((kn.ties ||= {})[FLAT[i]] ||= newTie()));
  for (const { keys, support: own } of groups) {
    for (const k of keys) {
      if (!kn.keys[k]) continue;
      if (!own) {
        kn.keys[k] = 0;
        removed++;
        continue;
      }
      for (let i = 0; i < ties.length; i++) {
        const tie = ties[i];
        if (!tie) continue;
        const lo = previous[i] ? (tie[2 * k] & own[2 * i]) >>> 0 : own[2 * i];
        const hi = previous[i] ? tie[2 * k + 1] & own[2 * i + 1] : own[2 * i + 1];
        if (tie[2 * k] === lo && tie[2 * k + 1] === hi) continue;
        tie[2 * k] = lo;
        tie[2 * k + 1] = hi;
        removed++;
      }
    }
  }
  for (const [i, name] of pairNames.entries()) {
    if (!pairTies[i]) continue;
    const old = intersect && kn.ties?.[name];
    if (old) {
      let cut = false;
      for (let v = 0; v < SPAN; v++) {
        const at = pairOffset(i, v);
        for (let w = 0; w < SPAN; w++) {
          const index = v * SPAN + w;
          if (!old[index] || bit(support, w, at)) continue;
          old[index] = 0;
          cut = true;
        }
      }
      removed += Number(cut);
      continue;
    }
    const tie = (kn.ties ||= {})[name] ||= new Uint8Array(SPAN * SPAN);
    tie.fill(0);
    for (let v = 0; v < SPAN; v++) {
      const at = pairOffset(i, v);
      for (const w of wordValues(support[at], support[at + 1])) tie[v * SPAN + w] = 1;
    }
    removed++;
  }
  return removed;
}

// A class reads its partner only through the partner's row profile: whether
// two classes meet depends on one class and the other's profile. So the
// search runs over each side's classes against the other side's profiles,
// with each profile's partners joined into one Speed mask. It keeps the
// matches the class-pair search would keep. Cross rows read both classes'
// keys and stay with that search.
function applyProfileSupport(A, B, ab, ba, rules, through, usesSpeed) {
  // Row masks are intersected with these same domains in flatChoices.
  // Merge profiles differing only on values their partner has lost.
  const a = groupKeys(A, ba, ab, usesSpeed, Infinity, null, null, false, flatDomainsOf(B));
  const b = groupKeys(B, ab, ba, usesSpeed, Infinity, null, null, false, flatDomainsOf(A));
  const speeds = compatibleSpeeds(rules, A, B, through);
  const work = {
    profiles: 0, flatPairs: 0,
    maxProfiles: MAX_PROFILE_FLAT_PROFILES, maxFlatPairs: MAX_PROFILE_FLAT_PAIRS,
  };
  const sideOf = endpoint => {
    const profiles = [];
    const types = new Map();
    for (const group of endpoint.groups) {
      // readRows assigns dense ids in first-use order.
      profiles[group.rows.id] = group.rows;
      let key = group.local.id;
      for (const i of endpoint.keyed) key = key * SPAN + keyFields[i][group.keys[0]];
      let type = types.get(key);
      if (!type) types.set(key, type = { first: group, fits: [], groups: [] });
      type.groups.push(group);
      group.type = type;
    }
    return { endpoint, profiles, types: [...types.values()] };
  };
  const sides = [sideOf(a), sideOf(b)];
  // Each type and each of its groups is visited once per partner profile
  // to make the offer, each group once more to read it. Check the same
  // limit before allocating either table.
  let steps = 0;
  for (const [s, side] of sides.entries()) {
    steps += (side.types.length + 2 * side.endpoint.groups.length) * sides[1 - s].profiles.length;
  }
  if (steps > MAX_PROFILE_STEPS) return null;
  // offers[s][partner profile] holds the union of possible Speeds
  // for each profile on side s. Many key groups use the same union.
  const offers = [];
  for (const [s, side] of sides.entries()) {
    const byPartner = [];
    // Different damage rows often admit exactly the same partner
    // profiles and Speeds. Index by a hash but compare every word
    // before sharing. Without an order only presence matters.
    const distinct = new Map();
    for (const rows of sides[1 - s].profiles) {
      const mine = new Uint32Array(2 * side.profiles.length);
      for (const type of side.types) {
        const fit = keyedAllow(side.endpoint, type.first, rows)
          ? feasibleFlat(side.endpoint, type.first.local, rows.flat, work) : null;
        if (fit === undefined) return null;
        type.fits.push(fit);
        if (!fit) continue;
        for (const group of type.groups) {
          const at = 2 * group.rows.id;
          mine[at] |= fit.lo;
          mine[at + 1] |= fit.hi;
        }
      }
      // Convert each offer to the partner values it supports, just
      // once per pair of profiles. The relation is indexed A -> B.
      if (speeds) {
        for (let i = 0; i < mine.length; i += 2) {
          const lo = mine[i], hi = mine[i + 1];
          if (!(lo | hi)) continue;
          let reachLo = 0, reachHi = 0;
          if (s === 0) {
            for (let w = lo; w; w &= w - 1) {
              const v = 31 - Math.clz32(w & -w);
              reachLo |= speeds[2 * v];
              reachHi |= speeds[2 * v + 1];
            }
            if (hi) { reachLo |= speeds[64]; reachHi |= speeds[65]; }
          } else {
            for (let v = 0; v < 32; v++) {
              if ((speeds[2 * v] & lo) | (speeds[2 * v + 1] & hi)) reachLo |= 1 << v;
            }
            if ((speeds[64] & lo) | (speeds[65] & hi)) reachHi = 1;
          }
          mine[i] = reachLo;
          mine[i + 1] = reachHi;
        }
      }
      if (sides[1 - s].profiles.length === 1) {
        byPartner.push(mine);
        continue;
      }
      let hash = 0;
      for (let i = 0; i < mine.length; i += 2) {
        if (!speeds && (mine[i] | mine[i + 1])) {
          mine[i] = 1;
          mine[i + 1] = 0;
        }
        hash = Math.imul(hash ^ mine[i], 16777619) ^ mine[i + 1];
      }
      const prev = distinct.get(hash);
      if (prev && prev.every((word, i) => word === mine[i])) {
        byPartner.push(prev);
      } else {
        distinct.set(hash, mine);
        byPartner.push(mine);
      }
    }
    offers.push(byPartner);
  }
  let shared = 0;
  for (const [s, side] of sides.entries()) {
    for (const group of side.endpoint.groups) {
      const theirs = offers[1 - s][group.rows.id];
      // The type fixes every fit, and the offer fixes the Speed mask
      // intersected with it. Identical intersections have identical
      // projections, including each key's own pair tables.
      if (group.type.groups.length > 1) {
        const seen = group.type.seen ||= new Map();
        const prior = seen.get(theirs);
        if (prior) {
          group.sameMatches = prior;
          shared++;
          continue;
        }
        seen.set(theirs, group);
      }
      const fits = group.type.fits;
      for (let i = 0; i < fits.length; i++) {
        const fit = fits[i];
        if (!fit) continue;
        let lo = fit.lo, hi = fit.hi;
        if (speeds) {
          lo &= theirs[2 * i];
          hi &= theirs[2 * i + 1];
        } else if (!(theirs[2 * i] | theirs[2 * i + 1])) continue;
        if (lo | hi) addMatch(group.matches, fit, lo, hi);
      }
    }
  }
  if (shared) count('pair key groups sharing all matches', shared);
  const pa = projectEndpoint(a, work, true);
  if (!pa) return null;
  const pb = projectEndpoint(b, work, true);
  if (!pb) return null;
  const removed = applyProjection(a, pa) + applyProjection(b, pb);
  applyKeyedPairs(a, pa.support);
  applyKeyedPairs(b, pb.support);
  return removed;
}

function applyCommonSupport(A, B, ab, ba, rules, through, withCross = false) {
  const usesSpeed = rules.length > 0 || !!through;
  if (!withCross) return applyProfileSupport(A, B, ab, ba, rules, through, usesSpeed);
  const a = groupKeys(A, ba, ab, usesSpeed, MAX_CLASS_PAIRS, null, null, withCross);
  if (!a) return null;
  const b = groupKeys(B, ab, ba, usesSpeed, Math.floor(MAX_CLASS_PAIRS / Math.max(1, a.groups.length)), null, null, withCross);
  if (!b) return null;
  const speeds = compatibleSpeeds(rules, A, B, through);
  const work = { profiles: 0, flatPairs: 0 };
  if (withCross) work.cross = MAX_CROSS_TESTS;
  for (const ca of a.groups) {
    for (const cb of b.groups) {
      if (!keyedAllow(a, ca, cb.rows) || !keyedAllow(b, cb, ca.rows)) continue;
      const fa = feasibleFlat(a, ca.local, cb.rows.flat, work);
      if (fa === undefined) return null;
      if (!fa) continue;
      const fb = feasibleFlat(b, cb.local, ca.rows.flat, work);
      if (fb === undefined) return null;
      if (!fb) continue;
      if (ca.rows.cross || cb.rows.cross) {
        if (!crossMatches(a, ca, fa, b, cb, fb, speeds, work)) return null;
      } else if (speeds) {
        const match = speedMatches(fa, fb, speeds);
        if (!match) continue;
        const [aLo, aHi, bLo, bHi] = match;
        addMatch(ca.matches, fa, aLo, aHi);
        addMatch(cb.matches, fb, bLo, bHi);
      } else {
        addMatch(ca.matches, fa, fa.lo, fa.hi);
        addMatch(cb.matches, fb, fb.lo, fb.hi);
      }
    }
  }
  // Both projections are tentative until the bounded pair search finishes.
  const pa = projectEndpoint(a, work, true);
  if (!pa) return null;
  const pb = projectEndpoint(b, work, true);
  if (!pb) return null;
  const removed = applyProjection(a, pa) + applyProjection(b, pb);
  applyKeyedPairs(a, pa.support);
  applyKeyedPairs(b, pb.support);
  return removed;
}

const keyedSignature = (dimensions, key, prefix) => {
  for (const i of dimensions) prefix = prefix * SPAN + keyFields[i][key];
  return prefix;
};

function starArm(a, { partner, outgoing, incoming, rules, through }, work) {
  if (!spendStar(work, 'speed tests', SPAN * SPAN * rules.length)) return null;
  const speeds = compatibleSpeeds(rules, a.kn, partner, through);
  const keyOnly = !incoming.length && !speeds;
  let b;
  const buckets = new Map();
  if (keyOnly) {
    // The pair only reads B's key. Its room and ties cannot change the row
    // it offers A. Keep every live key as a candidate and let tighten check
    // whether it still has a legal spread.
    b = { kn: partner, keyed: [] };
    const read = readRows(outgoing, false, a.domains);
    for (let k = 0; k < partner.keys.length; k++) {
      if (!partner.keys[k]) continue;
      if (!spendStar(work, 'keys')) return null;
      const rows = read(k);
      let bucket = buckets.get(rows.id);
      if (!bucket) buckets.set(rows.id, bucket = [{ rows, keys: [] }]);
      bucket[0].keys.push(k);
    }
  } else {
    b = groupKeys(partner, outgoing, incoming, !!speeds, work.classes, work, null, false, a.domains);
    if (!b) return null;
    for (const group of b.groups) {
      const id = keyedSignature(b.keyed, group.keys[0], group.rows.id);
      if (!buckets.has(id)) buckets.set(id, []);
      buckets.get(id).push(group);
    }
  }
  // Store each arm's union on just the flats it reads. With no focal budget
  // or local ties in this union, it is shared by every matching focal key.
  const reads = outgoingFields(outgoing);
  const keyed = a.keyed.filter(i => reads.has(fields[i + 3]));
  const fitFields = keyedFitFields(outgoing);
  const keyedInFits = keyed.filter(i => fitFields.has(fields[i + 3]));
  const atkStride = reads.has('atk') ? (reads.has('spa') ? 2 * SPAN : 2) : 0;
  const spaStride = reads.has('spa') ? 2 : 0;
  const domains = [atkStride ? a.domains[0] : 1, atkStride ? a.domains[1] : 0,
    spaStride ? a.domains[2] : 1, spaStride ? a.domains[3] : 0, ...a.domains.slice(4)];
  const partnerReads = outgoingFields(incoming);
  let unary = !keyOnly && !partner.spent && !b.pairWords.some(Boolean)
    ? FLAT.slice(0, 2).findIndex(stat => partnerReads.has(stat)
      && FLAT.every(other => other === stat || !partnerReads.has(other))) : -1;
  if (unary >= 0 && b.pairTies.some((needed, i) => needed && i !== unary + 1)) unary = -1;
  return {
    b, keyOnly, speeds, keyed, keyedInFits, buckets, domains, atkStride, spaStride, unary,
    readsSpeed: !!speeds || reads.has('spe'),
    partnerFits: new Map(), options: new Map(), matches: new Map(), focalFits: new Map(), speedSupport: new Map(),
    unaryMasks: new Map(), backByKey: incoming.length && keyed.length ? new Map() : null, backProfiles: new Map(),
  };
}

// A unary attacking-stat row reads only that value and the speed relation.
// Each bucket offers the same row back to the focal Pokémon. Union its
// unconditional attack/Speed support once, before reading any focal row.
function unaryPartnerFits(arm, groups, work) {
  let support = arm.partnerFits.get(groups);
  if (support) return support;
  const widest = new Map();
  for (const { local } of groups) {
    if (!spendStar(work, 'classes')) return null;
    const id = local.words.join(',');
    if ((widest.get(id)?.room ?? -1) < local.room) widest.set(id, local);
  }
  const words = new Uint32Array(2 * SPAN);
  for (const local of widest.values()) {
    const fit = feasibleFlat(arm.b, local, openRow, work);
    if (fit === undefined) return null;
    if (!fit) continue;
    const choices = arm.unary === 0 ? fit.atks : fit.spas;
    const other = (arm.unary === 0 ? fit.spas : fit.atks)[0];
    if (!spendStar(work, 'flat', choices.length)) return null;
    for (const v of choices) {
      const max = local.room - other - v;
      words[2 * v] |= fit.lo & lowWordThrough(max);
      if (max >= 32) words[2 * v + 1] |= fit.hi;
    }
  }
  let nested = true;
  let beforeLo = -1, beforeHi = 1;
  let valueLo = 0, valueHi = 0;
  if (!spendStar(work, 'flat', SPAN)) return null;
  for (let v = 0; v < SPAN; v++) {
    const lo = words[2 * v], hi = words[2 * v + 1];
    if (!(lo | hi)) continue;
    if ((lo & ~beforeLo) || (hi & ~beforeHi)) nested = false;
    beforeLo = lo;
    beforeHi = hi;
    if (v === 32) valueHi = 1;
    else valueLo |= 1 << v;
  }
  support = { words, groups, nested, valueLo, valueHi, reverse: new Map() };
  arm.partnerFits.set(groups, support);
  return support;
}

function unaryStarOption(arm, groups, flat, work) {
  const support = unaryPartnerFits(arm, groups, work);
  if (!support) return null;
  const at = 2 * arm.unary;
  let loMask = flat.words[at], hiMask = flat.words[at + 1];
  if (flat.minimums.length || flat.mixedPairs?.length) {
    let masks = arm.unaryMasks.get(flat);
    if (!masks) arm.unaryMasks.set(flat, masks = new Map());
    const key = groups[0].keys[0];
    const id = keyedSignature(arm.b.keyed, key, 0);
    if (!masks.has(id)) {
      if (!spendStar(work, 'profiles')) return null;
      const fit = flatChoices({ key, room: BUDGET, words: arm.b.domains }, flat, arm.b.domains);
      masks.set(id, fit ? tieWords(arm.unary === 0 ? fit.atks : fit.spas) : [0, 0]);
    }
    [loMask, hiMask] = masks.get(id);
  }
  const valueLo = loMask & support.valueLo;
  const valueHi = hiMask & support.valueHi;
  if (!(valueLo | valueHi)) return { lo: 0, hi: 0 };
  if (support.nested) {
    const v = firstValue(valueLo, valueHi);
    return { lo: support.words[2 * v], hi: support.words[2 * v + 1], valueLo, valueHi, support };
  }
  let lo = 0, hi = 0;
  for (const v of wordValues(valueLo, valueHi)) {
    if (!spendStar(work, 'flat')) return null;
    lo |= support.words[2 * v];
    hi |= support.words[2 * v + 1];
  }
  return { lo, hi, valueLo, valueHi, support };
}

function starPartnerFits(arm, groups, flat, work) {
  let buckets = arm.partnerFits.get(flat);
  if (!buckets) arm.partnerFits.set(flat, buckets = new Map());
  if (buckets.has(groups)) return buckets.get(groups);
  if (!spendStar(work, 'classes', groups.length)) return null;
  const support = { fits: [], lo: 0, hi: 0 };
  for (const cb of groups) {
    const fit = feasibleFlat(arm.b, cb.local, flat, work);
    if (fit === undefined) return null;
    if (!fit) continue;
    support.lo |= fit.lo;
    support.hi |= fit.hi;
    support.fits.push([cb, fit]);
  }
  buckets.set(groups, support);
  return support;
}

function starOptions(arm, rows, work) {
  if (arm.options.has(rows)) return arm.options.get(rows);
  const options = [];
  work.phase = 'partner fits';
  for (const [bucket, groups] of arm.buckets) {
    if (!spendStar(work, 'classes')) return null;
    const [group] = groups;
    if (rows && !keyedAllow(arm.b, group, rows)) continue;
    const flat = rows?.flat || openRow;
    const fit = arm.keyOnly ? { lo: -1, hi: 0 } : arm.unary >= 0
      ? unaryStarOption(arm, groups, flat, work) : starPartnerFits(arm, groups, flat, work);
    if (!fit) return null;
    if (fit.lo | fit.hi) options.push({ group, bucket, ...fit, keptLo: 0, keptHi: 0 });
  }
  arm.options.set(rows, options);
  return options;
}

const freeFlats = { kn: {}, pairWords: [] };

function transposeStarMask(words, work) {
  // Rows with the same Speed mask share a single visit to each Speed.
  const groups = new Map();
  for (let v = 0; v < SPAN; v++) {
    const lo = words[2 * v], hi = words[2 * v + 1];
    if (!(lo | hi)) continue;
    const id = lo + hi * 2 ** 32;
    let values = groups.get(id);
    if (!values) groups.set(id, values = [0, 0]);
    values[v >>> 5] |= 1 << (v & 31);
  }
  if (!spendStar(work, 'flat', SPAN)) return null;
  const transposed = new Uint32Array(2 * SPAN);
  for (const [id, [lo, hi]] of groups) {
    const speeds = wordValues(id | 0, +(id >= 2 ** 32));
    if (!spendStar(work, 'flat', speeds.length)) return null;
    for (const speed of speeds) {
      transposed[2 * speed] |= lo;
      transposed[2 * speed + 1] |= hi;
    }
  }
  return transposed;
}

function matchStarArm(a, ca, arm, rows, work) {
  work.phase = 'arm matching';
  const key = ca.keys[0];
  const keyId = keyedSignature(arm.keyed, key, 0);
  const fitKey = keyedSignature(arm.keyedInFits, key, 0);
  let back;
  if (arm.backByKey) {
    back = arm.backByKey.get(keyId);
    if (!back) {
      const allowed = new Set();
      if (!spendStar(work, 'classes', arm.buckets.size)) return null;
      for (const [i, [group]] of arm.buckets) {
        if (keyedAllow(a, ca, group.rows)) allowed.add(i);
      }
      const signature = `${fitKey}|${[...allowed]}`;
      back = arm.backProfiles.get(signature);
      if (!back) arm.backProfiles.set(signature, back = { id: arm.backProfiles.size, allowed });
      arm.backByKey.set(keyId, back);
    }
  }
  const prefix = rows ? rows.id + 1 : 0;
  const id = back ? prefix * SPAN ** arm.keyed.length + back.id : keyedSignature(arm.keyed, key, prefix);
  if (arm.matches.has(id)) return arm.matches.get(id);
  const options = starOptions(arm, rows, work);
  if (!options) return null;
  work.phase = 'arm matching';
  if (!spendStar(work, 'planes')) return null;
  const size = 2 + (SPAN - 1) * (arm.atkStride + arm.spaStride);
  const words = new Uint32Array(size);
  const live = new Uint32Array(size);
  const local = { key, room: 3 * (SPAN - 1), words: arm.domains };
  let byRow = arm.focalFits.get(fitKey);
  if (!byRow) arm.focalFits.set(fitKey, byRow = new Map());
  const fits = new Map();
  const partners = [];
  for (const option of options) {
    if (!spendStar(work, 'classes')) return null;
    const row = option.group.rows;
    if (back ? !back.allowed.has(option.bucket) : !keyedAllow(a, ca, row)) continue;
    if (!byRow.has(row.flat)) byRow.set(row.flat, flatChoices(local, row.flat, arm.domains));
    const fit = byRow.get(row.flat);
    if (!fit) continue;
    let lo = fit.speedLo, hi = fit.speedHi;
    if (arm.speeds) {
      const id = (option.lo >>> 0) + option.hi * 2 ** 32;
      let speed = arm.speedSupport.get(id);
      if (!speed) {
        if (!spendStar(work, 'speed tests', SPAN)) return null;
        const match = speedMatches({ lo: arm.domains[4] | 0, hi: arm.domains[5] }, option, arm.speeds);
        arm.speedSupport.set(id, speed = match ? match.slice(0, 2) : [0, 0]);
      }
      lo &= speed[0];
      hi &= speed[1];
    }
    if (!(lo | hi)) continue;
    addMatch(fits, fit, lo, hi);
    partners.push([option, fit]);
  }
  let any = false;
  const support = new Uint32Array(6);
  work.phase = 'arm masks';
  for (const [fit, mask] of fits) {
    if (!visitFlat(freeFlats, fit, mask | 0, +(mask >= HIGH_BIT), work, (atk, spa, sl, sh) => {
      const i = atk * arm.atkStride + spa * arm.spaStride;
      words[i] |= sl;
      words[i + 1] |= sh;
      addFlatSupport(support, null, atk, spa, sl, sh);
      any = true;
    })) return null;
  }
  // A mask over Speed and at most one attacking stat is rectangular when
  // every retained attack value can use all of the retained Speeds.
  let bySpeed;
  const stat = arm.atkStride ? 0 : 1;
  if (size === 2 * SPAN && wordValues(support[2 * stat], support[2 * stat + 1])
    .some(v => words[2 * v] !== support[4] || words[2 * v + 1] !== support[5])) {
    bySpeed = transposeStarMask(words, work);
    if (!bySpeed) return null;
  }
  if (!arm.atkStride) support.set(a.domains.slice(0, 2), 0);
  if (!arm.spaStride) support.set(a.domains.slice(2, 4), 2);
  const match = { id, words, live, partners, any, support, bySpeed };
  arm.matches.set(id, match);
  return match;
}

function projectStarArm(arm, work) {
  work.phase = 'reverse arm masks';
  for (const { live, partners } of arm.matches.values()) {
    if (!live.some(Boolean)) continue;
    const byFit = new Map();
    for (const [option, fit] of partners) {
      if (!spendStar(work, 'classes')) return false;
      if (option.keptLo === option.lo && option.keptHi === option.hi) continue;
      let focal = byFit.get(fit);
      if (!focal) {
        focal = { lo: 0, hi: 0 };
        if (!visitFlat(freeFlats, fit, fit.speedLo, fit.speedHi, work, (atk, spa, sl, sh) => {
          const i = atk * arm.atkStride + spa * arm.spaStride;
          focal.lo |= sl & live[i];
          focal.hi |= sh & live[i + 1];
          return !arm.speeds ? !!(focal.lo | focal.hi) : focal.lo === fit.speedLo && focal.hi === fit.speedHi;
        })) return false;
        byFit.set(fit, focal);
      }
      if (!(focal.lo | focal.hi)) continue;
      const match = speedMatches(focal, option, arm.speeds);
      if (match) {
        option.keptLo |= match[2];
        option.keptHi |= match[3];
      }
    }
  }
  if (arm.unary >= 0) return projectUnaryPartners(arm, work);
  if (!arm.keyOnly) {
    // Options distinguished by the focal key may offer the same
    // partner fits. Forward each newly supported Speed once, in the
    // order it first reaches each partner.
    const sent = new Map();
    for (const options of arm.options.values()) {
      for (const { fits, keptLo, keptHi } of options) {
        if (!(keptLo | keptHi)) continue;
        const prev = sent.get(fits) || 0;
        if (!(keptLo & ~prev) && (!keptHi || prev >= HIGH_BIT)) continue;
        addMatch(sent, fits, keptLo, keptHi);
        for (const [cb, fit] of fits) {
          const lo = keptLo & fit.lo;
          const hi = keptHi & fit.hi;
          if (lo | hi) addMatch(cb.matches, fit, lo, hi);
        }
      }
    }
  }
  return true;
}

function projectUnaryPartners(arm, work) {
  work.phase = 'partner projection';
  for (const options of arm.options.values()) {
    for (const { support, valueLo, valueHi, keptLo, keptHi } of options) {
      if (!(keptLo | keptHi)) continue;
      const id = (keptLo >>> 0) + keptHi * 2 ** 32;
      let values = support.reverse.get(id);
      if (!values) support.reverse.set(id, values = [0, 0]);
      values[0] |= valueLo;
      values[1] |= valueHi;
    }
  }
  // Project the bucket back through every key's local constraints.
  const byMask = new Map();
  for (const { words, groups, reverse } of arm.partnerFits.values()) {
    if (!reverse.size) continue;
    const live = new Uint32Array(2 * SPAN);
    for (const [speed, [lo, hi]] of reverse) {
      const values = wordValues(lo, hi);
      if (!spendStar(work, 'flat', values.length)) return false;
      for (const v of values) {
        live[2 * v] |= speed & words[2 * v];
        if (speed >= 2 ** 32) live[2 * v + 1] |= words[2 * v + 1];
      }
    }
    const full = !words.some((word, i) => word & ~live[i]);
    const id = full ? '' : live.join(',');
    let projections = byMask.get(id);
    if (!projections) byMask.set(id, projections = new Map());
    for (const group of groups) {
      if (!spendStar(work, 'classes')) return false;
      if (!projections.has(group.local)) {
        const support = projectUnaryPartner(arm, group.local, full ? null : live, work);
        if (!support) return false;
        projections.set(group.local, support);
      }
      const support = projections.get(group.local);
      if (support[4] | support[5]) group.flatSupport = support;
    }
  }
  return true;
}

function projectUnaryPartner(arm, local, live, work) {
  const pair = arm.unary + 1;
  const at = 2 * arm.unary, other = 2 - at;
  const allowed = local.words;
  const otherMin = firstValue(allowed[other], allowed[other + 1]);
  const support = new Uint32Array(arm.b.pairTies[pair] ? projectionSize : 6);
  const values = wordValues(allowed[at], allowed[at + 1]);
  if (!spendStar(work, 'flat', values.length)) return null;
  let otherMax = -1;
  for (const v of values) {
    const left = local.room - v;
    const max = left - otherMin;
    const lo = allowed[4] & (live ? live[2 * v] : -1) & lowWordThrough(max);
    const hi = max >= 32 ? allowed[5] & (live ? live[2 * v + 1] : 1) : 0;
    if (!(lo | hi)) continue;
    support[at + (v >>> 5)] |= 1 << (v & 31);
    support[4] |= lo;
    support[5] |= hi;
    if (arm.b.pairTies[pair]) {
      support[pairOffset(pair, v)] = lo;
      support[pairOffset(pair, v) + 1] = hi;
    }
    // The other attacking stat is free apart from the budget. Its highest
    // possible value uses the cheapest supported Speed for this value.
    otherMax = Math.max(otherMax, left - firstValue(lo, hi));
  }
  support[other] = allowed[other] & lowWordThrough(otherMax);
  support[other + 1] = otherMax >= 32 ? allowed[other + 1] : 0;
  return support;
}

// When every focal key sees the same arm masks, their common unary support
// can restrict every local scan before it tests the shared budget and ties.
function sharedStarDomains(arms, matches, domains, work) {
  const support = new Uint32Array(6);
  const atks = wordValues(domains[0], domains[1]);
  const spas = wordValues(domains[2], domains[3]);
  if (!spendStar(work, 'flat', atks.length * spas.length)) return null;
  for (const atk of atks) for (const spa of spas) {
    let lo = domains[4], hi = domains[5];
    for (let i = 0; i < arms.length; i++) {
      const at = atk * arms[i].atkStride + spa * arms[i].spaStride;
      lo &= matches[i].words[at];
      hi &= matches[i].words[at + 1];
      if (!(lo | hi)) break;
    }
    if (lo | hi) addFlatSupport(support, null, atk, spa, lo, hi);
  }
  return support;
}

// A mask reading at most one attacking stat leaves independent Attack
// and Special Attack domains at each Speed. Share the local fit across
// all Speeds with the same two masks.
function speedSlices(arms, matches, allowed, work) {
  const slices = new Map();
  const speeds = wordValues(allowed[4], allowed[5]);
  if (!spendStar(work, 'flat', speeds.length * arms.length)) return null;
  for (const speed of speeds) {
    const words = allowed.slice(0, 4);
    for (let i = 0; i < arms.length; i++) {
      const { bySpeed } = matches[i];
      if (!bySpeed) continue;
      const at = arms[i].atkStride ? 0 : 2;
      words[at] &= bySpeed[2 * speed];
      words[at + 1] &= bySpeed[2 * speed + 1];
    }
    if (!(words[0] | words[1]) || !(words[2] | words[3])) continue;
    const id = words.join(',');
    let slice = slices.get(id);
    if (!slice) slices.set(id, slice = [...words, 0, 0]);
    slice[4 + (speed >>> 5)] |= 1 << (speed & 31);
  }
  return [...slices.values()];
}

function keepSlicedArm(arm, match, support) {
  if (!(arm.atkStride || arm.spaStride)) {
    match.live[0] |= support[4];
    match.live[1] |= support[5];
    return;
  }
  const stat = arm.atkStride ? 0 : 1;
  for (const v of wordValues(support[2 * stat], support[2 * stat + 1])) {
    const at = arm.readsSpeed ? pairOffset(stat + 1, v) : 4;
    match.live[2 * v] |= support[at];
    match.live[2 * v + 1] |= support[at + 1];
  }
}

function intersectStarFlats(a, fit, arms, matches, work, visit) {
  const offsets = new Array(arms.length);
  return visitFlat(a, fit, fit?.speedLo, fit?.speedHi, work, (atk, spa, lo, hi) => {
    for (let i = 0; i < arms.length; i++) {
      const at = offsets[i] = atk * arms[i].atkStride + spa * arms[i].spaStride;
      lo &= matches[i].words[at];
      hi &= matches[i].words[at + 1];
      if (!(lo | hi)) return;
    }
    visit(atk, spa, lo, hi, offsets);
  });
}

function keepArmMasks(matches, offsets, lo, hi) {
  for (let i = 0; i < matches.length; i++) {
    matches[i].live[offsets[i]] |= lo;
    matches[i].live[offsets[i] + 1] |= hi;
  }
}

// If the room is the only constraint that varies by key, the cheapest
// witness for each value answers every room. The widest room suffices for
// the global and reverse projections.
function projectSharedStar(a, fit, arms, matches, support, { empty, solved }, work) {
  const costs = FLAT.map(() => new Uint8Array(SPAN).fill(BUDGET + 1));
  const speedCosts = new Map();
  if (!intersectStarFlats(a, fit, arms, matches, work, (atk, spa, lo, hi, offsets) => {
    const base = atk + spa;
    const cost = base + firstValue(lo, hi);
    costs[0][atk] = Math.min(costs[0][atk], cost);
    costs[1][spa] = Math.min(costs[1][spa], cost);
    const id = (lo >>> 0) + hi * 2 ** 32;
    if (base < (speedCosts.get(id) ?? Infinity)) speedCosts.set(id, base);
    addFlatSupport(support, a.pairTies, atk, spa, lo, hi);
    keepArmMasks(matches, offsets, lo, hi);
  })) return false;
  for (const [mask, base] of speedCosts) {
    const speeds = wordValues(mask | 0, +(mask >= 2 ** 32));
    if (!spendStar(work, 'flat', speeds.length)) return false;
    for (const speed of speeds) costs[2][speed] = Math.min(costs[2][speed], base + speed);
  }
  if (!spendStar(work, 'flat', a.groups.length * FLAT.length * SPAN)) return false;
  for (const ca of a.groups) {
    const room = ca.local.room;
    const own = new Uint32Array(6);
    for (let i = 0; i < costs.length; i++) {
      for (let v = 0; v < SPAN; v++) {
        if (costs[i][v] <= room) own[2 * i + (v >>> 5)] |= 1 << (v & 31);
      }
    }
    if (own[4] | own[5]) {
      ca.support = own;
      solved.push(ca);
    } else {
      empty.push(ca);
    }
  }
  return true;
}

// Record a group only after checking all its support. A cutoff inside a
// group can leave its own and the reverse masks partial.
function scanStarFocal(a, spokes, arms, support, work) {
  const result = { complete: false, empty: [], solved: [] };
  const localFits = new Map();
  const slicedSupport = new Map();
  const sliceMemo = new Map();
  const matches = new Array(arms.length);
  const canSlice = arms.every(arm => !(arm.atkStride && arm.spaStride));
  const sharedMasks = !canSlice && a.groups.length > 1 && !a.keyed.length && spokes.every(arm => !arm.incoming.length);
  const widest = sharedMasks && !a.kn.spent && FLAT.every(s => !a.kn.ties?.[s])
    ? a.groups.reduce((widest, group) => group.local.room > widest.local.room ? group : widest) : null;
  let domains = sharedMasks && !widest ? null : a.domains;
  const fitFor = (local, allowed) => {
    const id = `${local.id}|${allowed}`;
    if (!localFits.has(id)) localFits.set(id, flatChoices(local, openRow, allowed));
    return localFits.get(id);
  };
  for (const ca of a.groups) {
    let any = true;
    for (const [armIndex, arm] of arms.entries()) {
      const match = matchStarArm(a, ca, arm, ca.rows[armIndex], work);
      if (!match) return result;
      if (!match.any) { any = false; break; }
      matches[armIndex] = match;
    }
    if (!any) {
      if (sharedMasks) return { complete: true, empty: a.groups, solved: [] };
      result.empty.push(ca);
      continue;
    }
    work.phase = 'focal intersection';
    domains ||= sharedStarDomains(arms, matches, a.domains, work);
    if (!domains) return result;
    const allowed = domains.slice();
    for (const match of matches) {
      for (let i = 0; i < allowed.length; i++) allowed[i] &= match.support[i];
    }
    if (widest) {
      const fit = fitFor(widest.local, allowed);
      if (!projectSharedStar(a, fit, arms, matches, support, result, work)) return result;
      break;
    }
    if (canSlice) {
      let slices = [allowed];
      if (matches.some(match => match.bySpeed)) {
        const id = matches.map(match => match.id).join('|');
        if (!sliceMemo.has(id)) {
          slices = speedSlices(arms, matches, allowed, work);
          if (!slices) return result;
          sliceMemo.set(id, slices);
        } else {
          slices = sliceMemo.get(id);
        }
      }
      for (const slice of slices) {
        const fit = fitFor(ca.local, slice);
        if (!fit) continue;
        let projected = slicedSupport.get(fit);
        if (!projected) {
          projected = flatSupport(a, fit, fit.speedLo, fit.speedHi, work);
          if (!projected) return result;
          slicedSupport.set(fit, projected);
          for (let i = 0; i < projected.length; i++) support[i] |= projected[i];
        }
        if (!(projected[4] | projected[5])) continue;
        ca.support ||= new Uint32Array(6);
        for (let i = 0; i < ca.support.length; i++) ca.support[i] |= projected[i];
        for (let i = 0; i < arms.length; i++) keepSlicedArm(arms[i], matches[i], projected);
      }
    } else {
      const fit = fitFor(ca.local, allowed);
      if (!intersectStarFlats(a, fit, arms, matches, work, (atk, spa, lo, hi, offsets) => {
        addFlatSupport(ca.support ||= new Uint32Array(6), null, atk, spa, lo, hi);
        addFlatSupport(support, a.pairTies, atk, spa, lo, hi);
        keepArmMasks(matches, offsets, lo, hi);
      })) return result;
    }
    if (ca.support) result.solved.push(ca);
    else result.empty.push(ca);
  }
  result.complete = true;
  return result;
}

// Charge visits and table writes to the spare key budget, even if the
// search used all its flat work. Intersect with any cuts made in the meantime.
function publishStarProjection(endpoint, projection, keyVisits, work) {
  const { kn } = endpoint;
  const newTies = FLAT.filter((stat, i) => projection.keyTies[i] && !kn.ties?.[stat]).length;
  const projectionRows = FLAT.length * SPAN + projection.pairTies.filter(Boolean).length * SPAN * (2 * SPAN + 1);
  const cost = keyVisits + newTies * KEYS + projectionRows;
  if (work.keys < cost) return null;
  work.keys -= cost;
  return applyProjection(endpoint, projection, true);
}

// A finished group can exclude a flat value for its own keys. Even if an
// unfinished group could use that value, it cannot complete these keys.
// A full projection can express the same cut with a flat-pair tie.
function publishSolvedStarGroups(kn, solved, work) {
  let removed = 0;
  for (const { keys, local, support } of solved) {
    if (work.keys < FLAT.length) break;
    work.keys -= FLAT.length;
    const { words, room } = local;
    const minima = FLAT.map((_, i) => firstValue(words[2 * i], words[2 * i + 1]));
    for (const [i, stat] of FLAT.entries()) {
      const at = 2 * i;
      const max = room - minima[(i + 1) % 3] - minima[(i + 2) % 3];
      // Avoid creating a tie for values the point budget already rules out.
      if (!((words[at] & lowWordThrough(max) & ~support[at])
        | (max >= 32 ? words[at + 1] & ~support[at + 1] : 0))) continue;
      const old = kn.ties?.[stat];
      const cost = keys.length + (old ? 0 : KEYS);
      if (work.keys < cost) continue;
      work.keys -= cost;
      const tie = old || newTie();
      if (!old) {
        const [lo, hi] = tieWords(aliveOf(kn.dom[stat]));
        for (let k = 0; k < KEYS; k++) {
          tie[2 * k] = lo;
          tie[2 * k + 1] = hi;
        }
        (kn.ties ||= {})[stat] = tie;
      }
      for (const key of keys) {
        if (!kn.keys[key]) continue;
        const lo = (tie[2 * key] & support[at]) >>> 0;
        const hi = tie[2 * key + 1] & support[at + 1];
        if (tie[2 * key] === lo && tie[2 * key + 1] === hi) continue;
        tie[2 * key] = lo;
        tie[2 * key + 1] = hi;
        removed++;
      }
    }
  }
  return removed;
}

// Publish only after the ordinary sweep, using its unspent work. Give all
// focal proofs their usual budget before publishing completed partner proofs.
export function applyStarProofs(proofs, work) {
  let removed = 0;
  const pendingGroups = [];
  for (const { a, focal, empty, focalKeys, solved } of proofs) {
    const before = removed;
    if (focal) {
      const cut = publishStarProjection(a, focal, focalKeys, work);
      if (cut !== null) {
        removed += cut;
        if (cut) count('joint stars capped with focal cuts');
        continue;
      }
      count('joint star focal projection declined after a cap');
    }
    if (solved.length) pendingGroups.push([a.kn, solved]);
    // Only groups whose completed scan proved them empty can cut here.
    for (const { keys } of empty) {
      if (work.keys < keys.length) break;
      work.keys -= keys.length;
      for (const k of keys) {
        removed += a.kn.keys[k];
        a.kn.keys[k] = 0;
      }
    }
    if (removed > before) count('joint stars capped with focal cuts');
  }
  count('joint star deferred focal cuts', removed);
  let groupCuts = 0;
  for (const [kn, solved] of pendingGroups) {
    groupCuts += publishSolvedStarGroups(kn, solved, work);
  }
  count('joint star deferred group cuts', groupCuts);
  let partnerCuts = 0;
  for (const { projections, dropKeys } of proofs) {
    for (const [endpoint, projection, keyVisits] of projections) {
      partnerCuts += publishStarProjection(endpoint, projection, keyVisits, work) ?? 0;
    }
    for (const [partner, keys] of dropKeys) {
      if (work.keys < keys.length) continue;
      work.keys -= keys.length;
      for (const k of keys) {
        partnerCuts += partner.keys[k];
        partner.keys[k] = 0;
      }
    }
  }
  count('joint star deferred partner cuts', partnerCuts);
  return removed + groupCuts + partnerCuts;
}

export function applyStar(kn, spokes, work, proofs) {
  work.phase = 'grouping keys';
  const keysBefore = work.keys;
  const a = groupKeys(kn, [], spokes.flatMap(arm => arm.outgoing),
    spokes.some(arm => arm.rules.length || arm.through), work.classes, work, spokes);
  if (!a) return 0;
  const focalKeys = keysBefore - work.keys;
  const arms = [];
  for (const spoke of spokes) {
    const partnerStart = work.keys;
    const arm = starArm(a, spoke, work);
    if (!arm) return 0;
    arm.keyVisits = partnerStart - work.keys;
    arms.push(arm);
  }

  const support = new Uint32Array(projectionSize);
  const { complete, empty, solved } = scanStarFocal(a, spokes, arms, support, work);
  const projections = [];
  const dropKeys = [];
  let focal;
  const deferProofs = () => {
    if (focal || empty.length || solved.length) proofs.push({ a, focal, empty, focalKeys, solved, projections, dropKeys });
    return 0;
  };
  if (complete) {
    work.phase = 'focal projection';
    focal = projectionOf(a, support, work);
  }
  if (!focal) return deferProofs();
  // The focal projection has considered every arm. Partner projections
  // additionally need a complete reverse scan of their own arm.
  for (const arm of arms) {
    if (!projectStarArm(arm, work)) return deferProofs();
    if (arm.keyOnly) {
      const options = arm.options.get(null);
      if (options) {
        for (const { group, keptLo } of options) if (!keptLo) dropKeys.push([arm.b.kn, group.keys]);
      } else {
        for (const [group] of arm.buckets.values()) dropKeys.push([arm.b.kn, group.keys]);
      }
    } else {
      work.phase = 'partner projection';
      const projection = projectEndpoint(arm.b, work);
      if (!projection) return deferProofs();
      projections.push([arm.b, projection, arm.keyVisits]);
    }
  }
  let cut = applyProjection(a, focal);
  for (const [endpoint, projection] of projections) cut += applyProjection(endpoint, projection);
  for (const [partner, keys] of dropKeys) {
    for (const k of keys) partner.keys[k] = 0;
    cut += keys.length;
  }
  return cut;
}

// Once a pair projects support onto a single focal field, every remaining
// focal spread has a partner for that spoke regardless of its other fields.
// An incomplete pair search can leave extra candidates, so omitting such a
// spoke can lose cuts.
function couplesFocalFields({ outgoing, incoming, rules, through }) {
  const reads = new Set(rules.length || through ? ['spe'] : []);
  if (incoming.length) reads.add('key');
  for (const stat of outgoingFields(outgoing)) reads.add(keyDimensions[stat] ? 'key' : stat);
  return reads.size > 1;
}

const starCounters = ['keys', 'classes', 'flat', 'speed tests', 'profiles'];

// Two sweeps can visit the same expensive star after an unrelated pair
// changed. Remember only a completed star that cut nothing. A later
// evidence pass can replace the damage rows and orders, so compare those
// too, including the actual Speed tables through third parties.
function sameStarEndpoint(kn, saved) {
  const same = (a, b) => {
    if (a === b) return true;
    if (!b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  if (!saved || kn.spent !== saved.spent || kn.known !== saved.known || kn.nature !== saved.nature || !same(kn.keys, saved.keys)
    || !FLAT.every(s => same(kn.dom[s], saved.dom[s]))) return false;
  const a = kn.ties || {}, b = saved.ties || {};
  if (Object.keys(a).length !== Object.keys(b).length || !Object.keys(a).every(s => same(a[s], b[s]))) return false;
  const x = a[KEYED] || {}, y = b[KEYED] || {};
  // Keyed tables are immutable. A tighter row gets a new index.
  return Object.keys(x).length === Object.keys(y).length && Object.keys(x).every(s =>
    y[s] && same(x[s].tables, y[s].tables) && same(x[s].at, y[s].at));
}

function sameStarLinks(links, previous) {
  const sameRows = (a, b) => {
    if (a.size !== b.size) return false;
    for (const [k, row] of a) {
      const old = b.get(k);
      if (row === old) continue;
      if (typeof row === 'number' || !old || row.length !== old.length) return false;
      for (let i = 0; i < row.length; i++) if (row[i] !== old[i]) return false;
    }
    return true;
  };
  return links.length === previous.length && links.every((link, i) => {
    const old = previous[i];
    if (old === link) return true;
    if (link.stat !== old.stat || link.crossRows || old.crossRows || !sameRows(link.byKey, old.byKey)
      || link.minimumTotals?.length !== old.minimumTotals?.length || link.pairRows?.length !== old.pairRows?.length) return false;
    if (link.minimumTotals?.some(([stat, rows], j) =>
      stat !== old.minimumTotals[j][0] || !sameRows(rows, old.minimumTotals[j][1]))) return false;
    return !link.pairRows?.some(({ a, b, byKey }, j) =>
      a !== old.pairRows[j].a || b !== old.pairRows[j].b || !sameRows(byKey, old.pairRows[j].byKey));
  });
}

/** Project each star of paired damage links and speed rules onto its endpoints. */
function applyStars(neighbors, throughFor, idle) {
  const work = {
    star: true, keys: MAX_STAR_KEYS, classes: MAX_STAR_CLASSES, flat: MAX_STAR_FLAT_WORK,
    'speed tests': MAX_STAR_SPEED_TESTS, profiles: MAX_STAR_PROFILES,
  };
  const proofs = [];
  let removed = 0;
  for (const [kn, arms] of neighbors) {
    if (arms.length < 2) continue;
    const coupling = arms.filter(arm => {
      // Even with a shared witness, a speed-only arm reads one focal field.
      if (!arm.outgoing.length && !arm.incoming.length) return false;
      arm.through = throughFor(arm.from, arm.to);
      return couplesFocalFields(arm);
    });
    count('joint unary arms skipped', arms.length - coupling.length);
    if (coupling.length < 2) {
      count(coupling.length ? 'joint stars skipped (one coupling arm)' : 'joint stars skipped (no coupling arms)');
      continue;
    }
    count('joint stars tried');
    work.planes = MAX_STAR_PLANES;
    work.capped = null;
    const key = 'star|' + coupling[0].from + '|' + coupling.map(arm => arm.to).join('|');
    const saved = idle.get(key);
    const speeds = coupling.map(arm => [arm.through ?? '', ...arm.rules.map(rule =>
      `${+rule.forward}:${+!!rule.strict}:${rule.f}:${rule.s}`)].join(';')).join('|');
    if (saved && speeds === saved.speeds && starCounters.every(k => work[k] >= saved.cost[k])
      && sameStarEndpoint(kn, saved.endpoints.get(coupling[0].from))
      && coupling.every((arm, i) => sameStarEndpoint(arm.partner, saved.endpoints.get(arm.to))
        && sameStarLinks(arm.incoming, saved.links[i].incoming) && sameStarLinks(arm.outgoing, saved.links[i].outgoing))) {
      // Preserve the work available to later stars, including cutoffs.
      for (const k of starCounters) work[k] -= saved.cost[k];
      count('joint stars unchanged');
      count('joint star flat work reused', saved.cost.flat);
      continue;
    }
    const before = { ...work };
    const cut = applyStar(kn, coupling, work, proofs);
    removed += cut;
    if (!cut && !work.capped && before.flat - work.flat >= 100_000) {
      const endpoints = new Map([[coupling[0].from, kn], ...coupling.map(arm => [arm.to, arm.partner])]);
      const cost = Object.fromEntries(starCounters.map(k => [k, before[k] - work[k]]));
      const links = coupling.map(({ incoming, outgoing }) => ({ incoming, outgoing }));
      idle.set(key, { endpoints: cloneKnowledge(endpoints), links, speeds, cost });
    } else idle.delete(key);
    if (work.capped) {
      count('joint stars capped');
      count(`joint stars capped (${work.capped})`);
      if (work.capped === 'flat' || work.capped === 'classes') count(`joint stars capped (${work.capped} ${work.phase})`);
      if (work.capped !== 'planes') break;
      continue;
    }
    count('joint stars completed');
  }
  count('joint star keys visited', MAX_STAR_KEYS - work.keys);
  const { keys } = work;
  removed += applyStarProofs(proofs, work);
  count('joint star deferred projection key work', keys - work.keys);
  count('joint star class work', MAX_STAR_CLASSES - work.classes);
  count('joint star flat work', MAX_STAR_FLAT_WORK - work.flat);
  count('joint star cuts', removed);
  return removed;
}

/**
 * Drop spreads the links say nothing completes. Returns how many keys and
 * flat values or rows it narrowed. A defender key goes when its row shares nothing
 * with the attacker's remaining values. An attacker value goes only when
 * every remaining defender key has a row and none of them allow it: a key
 * the pass did not record stays a partner, so the value stays too.
 */
// Within one call knowledge only loses values and gains ties, so these
// counts change whenever it does.
function stateOf(kn) {
  let keys = 0;
  for (let k = 0; k < kn.keys.length; k++) keys += kn.keys[k];
  const doms = FLAT.map(s => kn.dom[s].reduce((n, v) => n + v, 0));
  const ties = Object.entries(kn.ties || {}).map(([name, tie]) => `${name}:${tie.reduce((n, w) => n + (w >>> 0), 0)}`);
  for (const [name, { at, tables }] of Object.entries(kn.ties?.[KEYED] || {})) {
    let sum = 0;
    for (let k = 0; k < at.length; k++) sum += at[k];
    ties.push(`K${name}:${tables.length}:${sum}`);
  }
  return `${keys}|${doms}|${ties.sort()}`;
}

/**
 * `idle` carries, between calls over the same links and orders, the state in
 * which each pair last removed nothing, and `stars` that of each star: null
 * leaves the stars out.
 */
export function applyJoints(knowledge, index, orders = [], idle = new Map(), stars = idle) {
  if (!index.length) return 0;
  // A known Pokemon is one spread, but a link to it can read two fields of
  // its partner together (a hit whose power reads the attacker's HP). It
  // takes part through a copy, so nothing here writes to it.
  if ([...knowledge.values()].some(kn => kn?.known)) {
    knowledge = new Map([...knowledge].map(([id, kn]) => [id, kn?.known ? cloneKnowledge(new Map([[id, kn]])).get(id) : kn]));
  }
  const byPair = new Map();
  const usable = (A, B) => A?.keys && B?.keys && !(A.known && B.known) && !A.natures && !B.natures;
  const pairFor = (a, b) => {
    const id = `${a}|${b}`;
    let entry = byPair.get(id);
    if (!entry) {
      const A = knowledge.get(a);
      const B = knowledge.get(b);
      if (!usable(A, B)) return null;
      entry = { A, B, a, b, ab: [], ba: [] };
      byPair.set(id, entry);
    }
    return entry;
  };
  for (const j of index) {
    const [a, b] = j.attacker < j.defender ? [j.attacker, j.defender] : [j.defender, j.attacker];
    if (a === b) continue;
    const entry = pairFor(a, b);
    if (entry) (j.attacker === a ? entry.ab : entry.ba).push(j);
  }
  const pairs = [...byPair.values()];
  if (!pairs.length) return 0;
  const orderNeighbors = speedNeighbors(orders);
  const linked = new Set(pairs.flatMap(({ a, b }) => [a, b]));
  for (const id of linked) {
    for (const other of orderNeighbors.get(id)?.keys() || []) {
      if (id < other) pairFor(id, other);
      else pairFor(other, id);
    }
  }
  const neighbors = new Map();
  const addArm = (kn, arm) => {
    if (!neighbors.has(kn)) neighbors.set(kn, []);
    neighbors.get(kn).push(arm);
  };
  const canUseBudget = links => links.length > 1
    && links.some(j => FLAT.includes(j.stat) || j.minimumTotals?.length)
    && new Set(links.map(j => j.stat)).size === links.length;
  for (const pair of byPair.values()) {
    const { A, B, a, b, ab, ba } = pair;
    pair.rules = speedRules(a, A, B, orderNeighbors.get(a)?.get(b) || []);
    const damage = [...ab, ...ba];
    pair.withCross = damage.some(j => j.crossRows?.length);
    pair.withRelations = pair.withCross || damage.some(j => j.minimumTotals?.length || j.pairRows?.length);
    if (!ab.length && !ba.length && !pair.rules.length) continue;
    addArm(A, { from: a, to: b, partner: B, outgoing: ab, incoming: ba, rules: pair.rules });
    addArm(B, { from: b, to: a, partner: A, outgoing: ba, incoming: ab,
      rules: pair.rules.map(rule => ({ ...rule, forward: !rule.forward })) });
  }
  let removed = 0;
  for (let round = 0; round < 8; round++) {
    const before = removed;
    for (const j of index) {
      const A = knowledge.get(j.attacker);
      const B = knowledge.get(j.defender);
      if (!usable(A, B)) continue;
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
    let exact = false;
    const throughFor = sharedSpeedNeighbors(knowledge, orderNeighbors);
    for (const pair of pairs) {
      const { A, B, a, b, ab, ba, rules, withRelations, withCross } = pair;
      // A pair reads only its endpoints and the Speeds its shared neighbors
      // allow. One that removed nothing waits until one of those changes.
      const through = throughFor(a, b);
      const state = `${stateOf(A)}/${stateOf(B)}/${through ?? ''}`;
      if (idle.get(`${a}|${b}`) === state) continue;
      const removedBefore = removed;
      if (ab.length + ba.length === 1 && !rules.length && !through && !withRelations
        && !Object.keys(A.ties || {}).length && !Object.keys(B.ties || {}).length
        && !A.ties?.[KEYED] && !B.ties?.[KEYED]) continue;
      // On a cross-row cutoff, retain the previous pair propagation.
      const crossCut = withCross ? applyCommonSupport(A, B, ab, ba, rules, through, true) : null;
      if (withCross && crossCut === null) count('joint cross support capped');
      const cut = crossCut ?? applyCommonSupport(A, B, ab, ba, rules, through);
      if (cut !== null) {
        removed += cut;
        exact = true;
      } else {
        // The budget fallback uses unary rows and minimum totals only.
        if (canUseBudget(ab)) removed += applyLinkedBudget(A, B, ab);
        if (canUseBudget(ba)) removed += applyLinkedBudget(B, A, ba);
      }
      if (removed === removedBefore) idle.set(`${a}|${b}`, state);
      else idle.delete(`${a}|${b}`);
    }
    if (removed === before) break;
    for (const kn of knowledge.values()) tighten(kn);
    // The only pair already kept every spread with a common partner, so
    // neither its projections nor the budget can remove another partner.
    if (exact && pairs.length === 1 && pairs[0].ab.length + pairs[0].ba.length === index.length) break;
  }
  // Pair propagation may have narrowed the Speed domains of the witnesses.
  return stars ? removed + applyStars(neighbors, sharedSpeedNeighbors(knowledge, orderNeighbors), stars) : removed;
}

// Two defenders of the same attacker must admit the same value of its stat.
// If the defenders also face each other, their damage and Speed can depend
// on which of those shared values is possible. Hold the shared value while
// taking the union over the partner's keys and Speeds.
function sharedAttackProjection(A, B, C, hit, left, right, speeds, work) {
  const attack = aliveOf(A.dom[hit.stat]);
  const speed = aliveOf(A.dom.spe);
  const via = keyDimensions[left.stat];
  const witness = via ? new Uint8Array(SPAN) : C.dom[left.stat];
  if (via) for (let k = C.keys.indexOf(1); k >= 0; k = C.keys.indexOf(1, k + 1)) witness[via[k]] = 1;
  const common = aliveOf(witness);
  const [partnerLo, partnerHi] = tieWords(aliveOf(B.dom.spe));
  // Other local ties can only raise this floor. Using the domain minima
  // keeps extra candidate partners when those ties are present.
  const partnerFloor = B.dom.atk.indexOf(1) + B.dom.spa.indexOf(1);
  const partnerSpeed = B.ties?.spe;
  const profiles = new Map();
  for (let k = B.keys.indexOf(1); k >= 0; k = B.keys.indexOf(1, k + 1)) {
    if (--work.left < 0) return false;
    const room = BUDGET - KEY_SUM[k] - partnerFloor;
    const lo = partnerLo & (partnerSpeed ? partnerSpeed[2 * k] : -1) & lowWordThrough(room);
    const hi = room >= 32 ? partnerHi & (partnerSpeed ? partnerSpeed[2 * k + 1] : 1) : 0;
    if (!(lo | hi)) continue;
    const row = hit.byKey.get(k) || openWords;
    const sharedRow = right.byKey.get(k) || openWords;
    let rows = profiles.get(row);
    if (!rows) profiles.set(row, rows = new Map());
    const words = rows.get(sharedRow);
    if (words) { words[0] |= lo; words[1] |= hi; }
    else rows.set(sharedRow, [lo, hi]);
  }
  const stride = 2 * SPAN;
  const support = new Uint32Array(SPAN * stride);
  for (const [row, profilesByWitness] of profiles) {
    const attacks = attack.filter(v => bit(row, v));
    for (const [sharedRow, [bLo, bHi]] of profilesByWitness) {
      if ((work.left -= SPAN + common.length * attacks.length) < 0) return false;
      const [lo, hi] = tieWords(speed.filter(s => (speeds[2 * s] & bLo) || (speeds[2 * s + 1] & bHi)));
      for (const c of common) {
        if (!bit(sharedRow, c)) continue;
        for (const a of attacks) {
          const at = c * stride + 2 * a;
          support[at] |= lo;
          support[at + 1] |= hi;
        }
      }
    }
  }
  const byWitness = new Map();
  // The attack and Speed pairs each witness row leaves open, before the
  // partner narrows them: the attacker's value needs one of them supported.
  const opensByWitness = new Map();
  const attackTie = newTie();
  const speedTie = newTie();
  const pairs = new Uint32Array(stride);
  const priorPairs = new Uint32Array(stride);
  const [speedLo, speedHi] = tieWords(speed);
  const otherFloor = A.dom[hit.stat === 'atk' ? 'spa' : 'atk'].indexOf(1);
  const oldAttack = A.ties?.[hit.stat];
  const oldSpeed = A.ties?.spe;
  const keys = [];
  let restrictAttack = false;
  let restrictSpeed = false;
  for (let k = A.keys.indexOf(1); k >= 0; k = A.keys.indexOf(1, k + 1)) {
    if ((work.left -= attack.length + 1) < 0) return false;
    const witnessRow = left.byKey.get(k) || openWords;
    let profile = byWitness.get(witnessRow);
    if (!profile) {
      if ((work.left -= common.length * stride) < 0) return false;
      profile = new Uint32Array(stride);
      for (const c of common) {
        if (!bit(witnessRow, c)) continue;
        for (let i = 0; i < stride; i++) profile[i] |= support[c * stride + i];
      }
      byWitness.set(witnessRow, profile);
      opensByWitness.set(witnessRow, new Uint32Array(stride));
    }
    const opens = opensByWitness.get(witnessRow);
    const room = BUDGET - KEY_SUM[k] - otherFloor;
    const sLo = speedLo & (oldSpeed ? oldSpeed[2 * k] : -1);
    const sHi = speedHi & (oldSpeed ? oldSpeed[2 * k + 1] : 1);
    let priorLo = 0;
    let priorHi = 0;
    for (const a of attack) {
      if (oldAttack && !bit(oldAttack, a, 2 * k)) continue;
      const limit = room - a;
      const openLo = sLo & lowWordThrough(limit);
      const openHi = limit >= 32 ? sHi : 0;
      if (!(openLo | openHi)) continue;
      priorLo |= openLo;
      priorHi |= openHi;
      const lo = openLo & profile[2 * a];
      const hi = openHi & profile[2 * a + 1];
      if (lo | hi) attackTie[2 * k + (a >>> 5)] |= 1 << (a & 31);
      else restrictAttack = true;
      speedTie[2 * k] |= lo;
      speedTie[2 * k + 1] |= hi;
      priorPairs[2 * a] |= openLo;
      priorPairs[2 * a + 1] |= openHi;
      opens[2 * a] |= openLo;
      opens[2 * a + 1] |= openHi;
      pairs[2 * a] |= lo;
      pairs[2 * a + 1] |= hi;
    }
    if ((priorLo & ~speedTie[2 * k]) || (priorHi & ~speedTie[2 * k + 1])) restrictSpeed = true;
    if (speedTie[2 * k] || speedTie[2 * k + 1]) keys.push(k);
  }
  const ties = {};
  if (restrictAttack) ties[hit.stat] = attackTie;
  if (restrictSpeed) ties.spe = speedTie;
  const pair = pairName(hit.stat, 'spe');
  const oldPairs = A.ties?.[pair];
  if (priorPairs.some((word, i) => word & ~pairs[i])) {
    const tie = new Uint8Array(SPAN * SPAN);
    let restricted = false;
    for (const a of attack) {
      for (const s of wordValues(pairs[2 * a], pairs[2 * a + 1])) tie[a * SPAN + s] = 1;
      for (const s of wordValues(priorPairs[2 * a] & ~pairs[2 * a], priorPairs[2 * a + 1] & ~pairs[2 * a + 1])) {
        restricted ||= !oldPairs || !!oldPairs[a * SPAN + s];
      }
    }
    if (restricted) ties[pair] = tie;
  }
  // The shared attacker keeps a value only if some defender key reads it with
  // an attack and Speed the partner supports at that same value.
  const held = new Uint8Array(SPAN);
  for (const [witnessRow, opens] of opensByWitness) {
    if ((work.left -= common.length * attack.length) < 0) return false;
    for (const c of common) {
      if (held[c] || !bit(witnessRow, c)) continue;
      for (const a of attack) {
        const at = c * stride + 2 * a;
        if ((opens[2 * a] & support[at]) || (opens[2 * a + 1] & support[at + 1])) { held[c] = 1; break; }
      }
    }
  }
  let attacker = false;
  if (common.some(c => !held[c])) {
    const kept = [];
    for (let k = C.keys.indexOf(1); k >= 0; k = C.keys.indexOf(1, k + 1)) if (!via || held[via[k]]) kept.push(k);
    attacker = intersectKnowledge(C, kept, via ? C.dom : { ...C.dom, [left.stat]: held });
  }
  return { defender: intersectKnowledge(A, keys, A.dom, ties), attacker };
}

/** Project completed shared-attacker triangles after the ordinary inference. */
export function projectSharedAttacks(knowledge, joints, orders) {
  const moved = new Set();
  const usable = new Set([...knowledge].filter(([, kn]) => !kn.known && !kn.natures
    && kn.keys.includes(1) && FLAT.every(stat => kn.dom[stat].includes(1))).map(([id]) => id));
  const neighbors = speedNeighbors(orders);
  const incoming = new Map();
  for (const j of joints) {
    if (j.attacker === j.defender || !usable.has(j.attacker) || !usable.has(j.defender)) continue;
    if (!incoming.has(j.defender)) incoming.set(j.defender, new Map());
    incoming.get(j.defender).set(`${j.attacker}|${j.stat}`, j);
  }
  // The two defenders of the shared attacker are joined by a hit, a Speed
  // rule, or both. A Speed rule alone leaves every attacking value open.
  const cycles = joints.filter(({ attacker: a, defender: b, stat }) => a !== b && (stat === 'atk' || stat === 'spa')
    && incoming.has(a) && incoming.has(b)).map(hit => ({ a: hit.attacker, b: hit.defender, hit }));
  const hits = new Set(cycles.map(({ a, b }) => `${a}|${b}`));
  for (const [a, partners] of neighbors) {
    if (!incoming.has(a)) continue;
    for (const b of partners.keys()) {
      if (b !== a && incoming.has(b) && !hits.has(`${a}|${b}`)) cycles.push({ a, b, hit: null });
    }
  }
  const work = { left: MAX_SHARED_ATTACK_WORK };
  for (const { a, b, hit } of cycles) {
    if (work.left < 0) break;
    const A = knowledge.get(a);
    const B = knowledge.get(b);
    const rules = speedRules(a, A, B, neighbors.get(a)?.get(b) || []);
    // Without a Speed rule, or with one every pair meets, the damage cycle
    // still binds; every Speed pair is then compatible.
    const table = compatibleSpeeds(rules, A, B);
    if (!hit && !table) continue;
    const speeds = table || openSpeeds;
    const open = hit || { stat: A.dom.atk.reduce((n, v) => n + v, 0) <= A.dom.spa.reduce((n, v) => n + v, 0) ? 'atk' : 'spa', byKey: new Map() };
    for (const [key, left] of incoming.get(a)) {
      const right = incoming.get(b).get(key);
      if (!right || left.attacker === b) continue;
      // Unary rows suffice. Missing rows leave every value open, and richer
      // links may remove more partners than this proof uses.
      const links = hit ? [hit, left, right] : [left, right];
      work.left -= links.reduce((sum, j) => sum + j.rows.length, 0);
      if (work.left < 0) break;
      const legs = indexJoints(links.map(({ attacker, defender, stat, rows }) => ({ attacker, defender, stat, rows })));
      const C = knowledge.get(left.attacker);
      const cut = sharedAttackProjection(A, B, C, ...(hit ? legs : [open, ...legs]), speeds, work);
      if (cut?.defender) {
        tighten(A);
        moved.add(a);
      }
      if (cut?.attacker) {
        count('shared attack projection narrowed the attacker');
        tighten(C);
        moved.add(left.attacker);
      }
      if (work.left < 0) break;
    }
  }
  count('shared attack projection work', MAX_SHARED_ATTACK_WORK - Math.max(0, work.left));
  if (work.left < 0) count('shared attack projection capped');
  return moved;
}

// ------------------------------------------------------------ exact team consistency

const MAX_TEAM_WORK = 160_000_000;
const MAX_TEAM_SETUP_WORK = 320_000_000;
const MAX_TEAM_QUERY_WORK = 2_000_000;
// Tuples and classes each hold a mask over the Pokemon's key groups. Past the first counts, what
// bounds them is the words those masks take; the work budget bounds the time.
const MAX_TEAM_TUPLES = 65_536;
const MAX_TEAM_CLASSES = 8_192;
const MAX_TEAM_TUPLES_HELD = 1_048_576;
const MAX_TEAM_TUPLE_WORDS = 16_777_216;
const MAX_TEAM_CLASSES_HELD = 131_072;
const MAX_TEAM_CLASS_WORDS = 2_097_152;
const TEAM_SAT = 1;
const TEAM_UNSAT = 0;
const TEAM_CAPPED = -1;

function maskNonZero(a) {
  for (let i = 0; i < a.length; i++) if (a[i]) return true;
  return false;
}
function maskIntersects(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] & b[i]) return true;
  return false;
}
function maskAndInto(dst, src) {
  let changed = 0;
  let any = 0;
  for (let i = 0; i < dst.length; i++) {
    const prev = dst[i];
    const next = prev & src[i];
    changed |= prev ^ next;
    any |= next;
    dst[i] = next;
  }
  return any ? (changed ? 1 : 0) : -1;
}
function maskOrInto(dst, src) {
  let changed = 0;
  for (let i = 0; i < dst.length; i++) {
    const prev = dst[i];
    const next = prev | src[i];
    changed |= prev ^ next;
    dst[i] = next;
  }
  return changed !== 0;
}

// Each query pins a different member of the team, but often asks
// exactly the same question of a neighbour. Project the live words
// through one immutable relation. The hash selects a slot only. Check
// every word before reuse, and charge the same work either way.
function maskProjection(from, to) {
  const width = (from[0]?.length || 0) + (to[0]?.length || 0);
  const slots = width * from.length >= 128 ? new Array(16) : null;
  const verify = !!globalThis.process?.env?.ENCOREABLE_VERIFY_ROWS;
  return (live, out) => {
    let slot = 0;
    let entry;
    let hit = false;
    if (slots) {
      for (let i = 0; i < live.length; i++) slot = Math.imul(slot ^ live[i], 16777619);
      slot = (slot ^ (slot >>> 16) ^ (slot >>> 8) ^ (slot >>> 24)) & 15;
      entry = slots[slot];
      if (entry) {
        hit = true;
        for (let i = 0; i < live.length; i++) if (entry.live[i] !== live[i]) { hit = false; break; }
        if (hit && !verify) { out.set(entry.out); return; }
      }
    }
    out.fill(0);
    for (let i = 0; i < from.length; i++) {
      if (maskIntersects(live, from[i])) maskOrInto(out, to[i]);
    }
    if (!slots) return;
    if (!entry) slots[slot] = { live: live.slice(), out: out.slice() };
    else if (!hit) { entry.live.set(live); entry.out.set(out); }
    else for (let i = 0; i < out.length; i++) {
      if (entry.out[i] !== out[i]) throw new Error('VERIFY_ROWS team projection differs');
    }
  };
}
function maskPopcount(a) {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i]) n += popcount32(a[i]);
  return n;
}
function maskFirstBit(a) {
  for (let i = 0; i < a.length; i++) {
    const w = a[i];
    if (w) return (i << 5) + (31 - Math.clz32(w & -w));
  }
  return -1;
}
function maskSig(a) {
  let s = '';
  for (let i = 0; i < a.length; i++) s += `${a[i].toString(36)},`;
  return s;
}

/**
 * Exact multi-Pokémon team-consistency projection over an arbitrary connected
 * component of damage links and Speed orders.
 *
 * Instead of enumerating (key_class × flat_class) per Pokémon, factors each
 * Pokémon into:
 *   - its compact key groups G_p (<= 35,937, bitset-packed into Uint32Arrays),
 *   - its interface tuples U_p over ONLY the stats read by outgoing links,
 *     incoming cross rows, or Speed orders,
 *   - external equivalence classes C_p merging tuples with identical outgoing
 *     masks, cross signatures, and Speed behavior.
 *
 * Uses bitset generalized arc consistency, MRV search with witness sweeping,
 * and union-mask closure. A key, interface value, or (key, flat) pair is
 * removed ONLY when exhaustively proved UNSAT with no work cap hit.
 */
export function projectTeamConsistency(knowledge, joints, orders = [], options = {}) {
  const {
    workBudget = MAX_TEAM_WORK,
    setupBudget = MAX_TEAM_SETUP_WORK,
    queryBudget = MAX_TEAM_QUERY_WORK,
    maxTuples = MAX_TEAM_TUPLES,
    maxClasses = MAX_TEAM_CLASSES,
    closePairs = true,
    minUnknown = 2,
    measure = false,
    stats = null,
  } = options;
  const moved = new Set();
  if (!joints?.length && !orders?.length) return moved;

  const index = joints?.length ? (joints[0].byKey ? joints : indexJoints(joints)) : [];
  const usable = new Map();
  for (const [id, kn] of knowledge) {
    if (kn && !kn.natures && kn.keys?.includes(1) && FLAT.every(s => kn.dom[s]?.includes(1))) {
      usable.set(id, kn);
    }
  }
  if (!usable.size) return moved;

  const activeLinks = index.filter(j => usable.has(j.attacker) && usable.has(j.defender));
  const selfLinks = new Map();
  const dirEdges = new Map();
  for (const j of activeLinks) {
    if (j.attacker === j.defender) {
      if (!selfLinks.has(j.attacker)) selfLinks.set(j.attacker, []);
      selfLinks.get(j.attacker).push(j);
      continue;
    }
    const key = `${j.attacker}>${j.defender}`;
    if (!dirEdges.has(key)) dirEdges.set(key, { attacker: j.attacker, defender: j.defender, links: [] });
    dirEdges.get(key).links.push(j);
  }

  // Non-trivial Speed order pairs between usable Pokémon.
  const orderNbrs = speedNeighbors(orders || []);
  const speedTables = new Map(); // "a|b" (a < b) -> Uint32Array(66)
  for (const [a, map] of orderNbrs) {
    if (!usable.has(a)) continue;
    const A = usable.get(a);
    for (const [b, list] of map) {
      if (a >= b || !usable.has(b)) continue;
      const B = usable.get(b);
      if (A.known && B.known) continue;
      const rules = speedRules(a, A, B, list);
      if (!rules.length) continue;
      const table = compatibleSpeeds(rules, A, B);
      if (!table) continue;
      speedTables.set(`${a}|${b}`, { a, b, table });
    }
  }

  // Build undirected connected components over directed edges + non-trivial speed pairs.
  const adj = new Map();
  const linkNodes = (a, b) => {
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a).add(b);
    adj.get(b).add(a);
  };
  for (const e of dirEdges.values()) linkNodes(e.attacker, e.defender);
  for (const s of speedTables.values()) linkNodes(s.a, s.b);

  const visited = new Set();
  const components = [];
  for (const seed of adj.keys()) {
    if (visited.has(seed)) continue;
    const ids = [seed];
    visited.add(seed);
    for (let i = 0; i < ids.length; i++) {
      for (const nxt of adj.get(ids[i])) {
        if (!visited.has(nxt)) { visited.add(nxt); ids.push(nxt); }
      }
    }
    const idSet = new Set(ids);
    const compEdges = [...dirEdges.values()].filter(e => idSet.has(e.attacker) && idSet.has(e.defender));
    const compSpeeds = [...speedTables.values()].filter(s => idSet.has(s.a) && idSet.has(s.b));
    const unknownCount = ids.filter(id => !usable.get(id).known).length;
    if (unknownCount < minUnknown) continue;
    if (!compEdges.length && compSpeeds.length < 3) continue;
    components.push({ ids, compEdges, compSpeeds });
  }
  if (!components.length) return moved;

  const totalWork = { left: workBudget };
  // Building a component's tuples, classes and tables has a budget of its own, so the search
  // keeps all of its budget.
  const setupWork = { left: setupBudget };
  let totalCuts = 0;
  let cappedAny = false;

  for (const comp of components) {
    if (totalWork.left <= 0) { cappedAny = true; break; }
    count('team consistency components');
    const res = solveTeamComponent(comp, usable, selfLinks, totalWork, setupWork, {
      queryBudget, maxTuples, maxClasses, closePairs, measure,
    });
    if (res.capped) cappedAny = true;
    totalCuts += res.cuts;
    for (const id of res.moved) moved.add(id);
    if (stats) stats.push(res.report);
  }

  count('team consistency work', workBudget - Math.max(0, totalWork.left));
  count('team consistency setup work', setupBudget - Math.max(0, setupWork.left));
  if (totalCuts) count('team consistency cuts', totalCuts);
  if (cappedAny) count('team consistency capped');
  return moved;
}

function solveTeamComponent(comp, usable, selfLinks, totalWork, setupWork, opts) {
  const { ids, compEdges, compSpeeds } = comp;
  const m = ids.length;
  const idxOf = new Map(ids.map((id, i) => [id, i]));
  const report = opts.measure ? { ids, nodes: new Map(), capped: false, witnesses: 0, queries: 0 } : null;
  const capComponent = (reason) => {
    count(`team consistency capped: ${reason}`);
    if (report) { report.capped = true; report.reason = reason; }
    return { cuts: 0, moved: new Set(), capped: true, report };
  };

  // 1. Determine interface fields for each node.
  const nodes = ids.map((id, i) => {
    const kn = usable.get(id);
    const outgoing = compEdges.filter(e => e.attacker === id);
    const incoming = compEdges.filter(e => e.defender === id);
    const ownSelf = selfLinks.get(id) || [];
    const speeds = compSpeeds.filter(s => s.a === id || s.b === id);
    const ifSet = new Set();
    if (speeds.length) ifSet.add('spe');
    for (const e of outgoing) {
      for (const j of e.links) {
        ifSet.add(j.stat);
        for (const [other] of j.minimumTotals || []) ifSet.add(other);
        for (const { a, b } of j.pairRows || []) { ifSet.add(a); ifSet.add(b); }
        for (const { other, otherOnDefender } of j.crossRows || []) {
          if (other >= 0 && !otherOnDefender) ifSet.add(fields[other]);
        }
      }
    }
    for (const e of incoming) {
      for (const j of e.links) {
        for (const { target, other, otherOnDefender } of j.crossRows || []) {
          ifSet.add(fields[target]);
          if (other >= 0 && otherOnDefender) ifSet.add(fields[other]);
        }
      }
    }
    for (const j of ownSelf) {
      ifSet.add(j.stat);
      for (const [other] of j.minimumTotals || []) ifSet.add(other);
      for (const { a, b } of j.pairRows || []) { ifSet.add(a); ifSet.add(b); }
      for (const { target, other } of j.crossRows || []) {
        ifSet.add(fields[target]);
        if (other >= 0) ifSet.add(fields[other]);
      }
    }
    const ifKey = ['hp', 'def', 'spd'].filter(s => ifSet.has(s));
    const ifFlat = FLAT.filter(s => ifSet.has(s));
    const ifFlatIdx = ifFlat.map(s => FLAT.indexOf(s));
    const ifKeyIdx = ifKey.map(s => fieldIndex[s] - 3);
    return {
      i, id, kn, known: !!kn.known, outgoing, incoming, ownSelf, speeds,
      ifKey, ifKeyIdx, ifFlat, ifFlatIdx,
    };
  });

  // 2. Group alive keys for each node into exact equivalence classes G_i.
  for (const node of nodes) {
    const { kn, incoming, ifKeyIdx } = node;
    const flatTies = FLAT.map(s => kn.ties?.[s] || null);
    const hasKeyTies = flatTies.some(Boolean);
    const keyedTies = pairNames.map(n => kn.ties?.[KEYED]?.[n] || null);
    const hasKeyedTies = keyedTies.some(Boolean);
    const pairWords = pairNames.map(n => {
      const t = kn.ties?.[n];
      return t ? Array.from({ length: SPAN }, (_, v) => tieWords(aliveOf(t.subarray(v * SPAN, (v + 1) * SPAN)))) : null;
    });
    const domains = flatDomainsOf(kn);

    // Assign object IDs to incoming link row objects for exact key grouping.
    const objIds = new WeakMap();
    let nextObjId = 1;
    const oid = obj => {
      if (!obj) return 0;
      let v = objIds.get(obj);
      if (v === undefined) objIds.set(obj, v = nextObjId++);
      return v;
    };
    const inLinks = incoming.flatMap(e => e.links);

    const locals = new Map();
    const fineGroups = new Map();
    const buckets = new Map();
    // Each key's signatures read every incoming link's rows once.
    const keyCost = 1 + inLinks.length + ifKeyIdx.length;
    for (let k = kn.keys.indexOf(1); k >= 0; k = kn.keys.indexOf(1, k + 1)) {
      const room = BUDGET - KEY_SUM[k];
      if (room < 0) continue;
      if ((setupWork.left -= keyCost) < 0) return capComponent('setup work');
      const words = hasKeyTies ? domains.map((w, j) => {
        const tie = flatTies[j >> 1];
        return tie ? (w & tie[2 * k + (j & 1)]) >>> 0 : w;
      }) : domains;
      const ktIds = hasKeyedTies ? [keyedTies[0]?.at[k] || 0, keyedTies[1]?.at[k] || 0, keyedTies[2]?.at[k] || 0] : null;
      let localSig = `${room}`;
      if (hasKeyTies) localSig += `|${words}`;
      if (hasKeyedTies) localSig += `|K${ktIds[0]},${ktIds[1]},${ktIds[2]}`;
      let local = locals.get(localSig);
      if (!local) {
        const lk = hasKeyedTies ? keyedTies.map((t, j) => (ktIds[j] ? t.tables[ktIds[j]] : null)) : null;
        local = {
          id: locals.size, room, words, key: k,
          keyed: lk && (lk[0] || lk[1] || lk[2]) ? lk : null,
        };
        locals.set(localSig, local);
      }
      let extSig = '';
      for (const ki of ifKeyIdx) extSig += `/${keyFields[ki][k]}`;
      for (const j of inLinks) {
        const row = j.byKey.get(k);
        extSig += `/${oid(row)}`;
        if (!row) continue;
        for (const [, totals] of j.minimumTotals || []) extSig += `,${totals.get(k) || 0}`;
        for (const { byKey } of j.pairRows || []) extSig += `,${oid(byKey.get(k))}`;
        for (const { byKey } of j.crossRows || []) extSig += `,${oid(byKey.get(k))}`;
      }
      if (node.ownSelf.length) extSig += `|S${k}`;
      let bucket = buckets.get(extSig);
      if (!bucket) {
        bucket = { id: buckets.size, rep: k, localIdSet: new Set(), maxRoom: -1, minRoom: Infinity, maxRoomLocalId: -1 };
        buckets.set(extSig, bucket);
      }
      bucket.localIdSet.add(local.id);
      if (room > bucket.maxRoom) { bucket.maxRoom = room; bucket.maxRoomLocalId = local.id; }
      if (room < bucket.minRoom) bucket.minRoom = room;
      const gSig = `${local.id}|${bucket.id}`;
      let g = fineGroups.get(gSig);
      if (!g) {
        g = { id: fineGroups.size, bucketId: bucket.id, keys: [], rep: k, local, room };
        fineGroups.set(gSig, g);
      }
      g.keys.push(k);
    }
    node.locals = [...locals.values()];
    node.fineGroups = [...fineGroups.values()];
    node.groups = [...buckets.values()].map(b => ({
      id: b.id, rep: b.rep, minRoom: b.minRoom,
      localIds: (!kn.spent && !hasKeyTies && !hasKeyedTies) ? [b.maxRoomLocalId] : [...b.localIdSet],
    }));
    node.nG = node.groups.length;
    node.Wg = (node.nG + 31) >>> 5;
    node.pairWords = pairWords;
    node.domains = domains;
    if (!node.nG) return { cuts: 0, moved: new Set(), capped: false, report };
  }

  // 3. Build raw interface tuples U_i and their OwnMask bitsets over G_i.
  for (const node of nodes) {
    const { kn, locals, groups, nG, Wg, ifKeyIdx, ifFlatIdx, pairWords, ownSelf } = node;
    const spent = !!kn.spent;
    const [pAB, pAC, pBC] = pairWords;

    // For each local profile, compute legal flat-interface projections (and spread weights if measuring).
    const nf = ifFlatIdx.length;
    const fStride1 = nf === 3 ? SPAN : 1;
    const fStride0 = nf === 3 ? SPAN * SPAN : nf === 2 ? SPAN : 1;
    const fTotal = nf === 0 ? 1 : nf === 1 ? SPAN : nf === 2 ? SPAN * SPAN : SPAN * SPAN * SPAN;
    const localCan = new Array(locals.length);
    const localCount = opts.measure ? new Array(locals.length) : null;
    const flatAlive = FLAT.map(s => aliveOf(kn.dom[s]));
    const flatPos = [ifFlatIdx.indexOf(0), ifFlatIdx.indexOf(1), ifFlatIdx.indexOf(2)];

    for (const local of locals) {
      if ((setupWork.left -= 100) < 0) {
        return capComponent('setup work');
      }
      const can = new Uint8Array(fTotal);
      const cnt = opts.measure ? new Uint32Array(fTotal) : null;
      const atks = wordValues(local.words[0], local.words[1]);
      const spas = wordValues(local.words[2], local.words[3]);
      const speLo = local.words[4];
      const speHi = local.words[5];
      const lk = local.keyed;
      const lAB = lk?.[0] || null;
      const lAC = lk?.[1] || null;
      const lBC = lk?.[2] || null;
      const room = local.room;
      // Fast path when no flat interface stats and not measuring: check existence only.
      let foundAny = false;
      for (let ai = 0; ai < atks.length; ai++) {
        const a = atks[ai];
        if (a > room) break;
        const aLo = speLo & (pAC ? pAC[a][0] : -1) & (lAC ? lAC[2 * a] : -1);
        const aHi = speHi & (pAC ? pAC[a][1] : 1) & (lAC ? lAC[2 * a + 1] : 1);
        if (!(aLo | aHi)) continue;
        const pABa = pAB ? pAB[a] : null;
        for (let si = 0; si < spas.length; si++) {
          const b = spas[si];
          const ab = a + b;
          if (ab > room) break;
          if ((pABa && !bit(pABa, b)) || (lAB && !bit(lAB, b, 2 * a))) continue;
          const left = room - ab;
          const minC = spent ? left : 0;
          if (minC >= SPAN || left < minC) continue;
          const cLo = minC >= 32 ? 0 : aLo & (pBC ? pBC[b][0] : -1) & (lBC ? lBC[2 * b] : -1)
            & (-1 << minC) & (left >= 31 ? -1 : (1 << (left + 1)) - 1);
          const cHi = left < 32 ? 0 : aHi & (pBC ? pBC[b][1] : 1) & (lBC ? lBC[2 * b + 1] : 1);
          if (!(cLo | cHi)) continue;
          if (nf === 0) {
            if (!opts.measure) { can[0] = 1; foundAny = true; break; }
            can[0] = 1;
            cnt[0] += popcount32(cLo) + (cHi & 1);
            continue;
          }
          if (flatPos[2] < 0) {
            // spe is not an interface stat
            const w = popcount32(cLo) + (cHi & 1);
            const idx = (flatPos[0] === 0 ? a * fStride0 : flatPos[0] === 1 ? a * fStride1 : 0)
              + (flatPos[1] === 0 ? b * fStride0 : flatPos[1] === 1 ? b * fStride1 : 0);
            can[idx] = 1;
            if (cnt) cnt[idx] += w;
          } else {
            const baseIdx = (flatPos[0] === 0 ? a * fStride0 : flatPos[0] === 1 ? a * fStride1 : 0)
              + (flatPos[1] === 0 ? b * fStride0 : flatPos[1] === 1 ? b * fStride1 : 0);
            let lo = cLo >>> 0;
            while (lo) {
              const lsb = lo & -lo;
              const c = 31 - Math.clz32(lsb);
              const idx = baseIdx + c; // spe is always last in ifFlatIdx
              can[idx] = 1;
              if (cnt) cnt[idx]++;
              lo ^= lsb;
            }
            if (cHi & 1) {
              const idx = baseIdx + 32;
              can[idx] = 1;
              if (cnt) cnt[idx]++;
            }
          }
        }
        if (foundAny) break;
      }
      localCan[local.id] = can;
      if (cnt) localCount[local.id] = cnt;
    }
    node.localCan = localCan;
    node.localCount = localCount;

    // Group G_i by their I_key values.
    const groupsByKeyVals = new Map();
    for (const g of groups) {
      const kv = ifKeyIdx.map(ki => keyFields[ki][g.rep]);
      const sig = kv.join(',');
      let entry = groupsByKeyVals.get(sig);
      if (!entry) groupsByKeyVals.set(sig, entry = { kv, groups: [] });
      entry.groups.push(g);
    }

    // Enumerate alive flat interface tuples.
    const aliveFlatTuples = [];
    if (nf === 0) {
      aliveFlatTuples.push({ vals: [], fIdx: 0 });
    } else if (nf === 1) {
      for (const v0 of flatAlive[ifFlatIdx[0]]) aliveFlatTuples.push({ vals: [v0], fIdx: v0 });
    } else if (nf === 2) {
      const i0 = ifFlatIdx[0];
      const i1 = ifFlatIdx[1];
      const pairIdx = i0 + i1 - 1;
      const gp = pairWords[pairIdx];
      for (const v0 of flatAlive[i0]) {
        const row = gp ? gp[v0] : null;
        for (const v1 of flatAlive[i1]) {
          if (v0 + v1 > BUDGET) break;
          if (row && !bit(row, v1)) continue;
          aliveFlatTuples.push({ vals: [v0, v1], fIdx: v0 * SPAN + v1 });
        }
      }
    } else {
      for (const v0 of flatAlive[0]) {
        const r01 = pAB ? pAB[v0] : null;
        const r02 = pAC ? pAC[v0] : null;
        for (const v1 of flatAlive[1]) {
          if (v0 + v1 > BUDGET) break;
          if (r01 && !bit(r01, v1)) continue;
          const r12 = pBC ? pBC[v1] : null;
          for (const v2 of flatAlive[2]) {
            if (v0 + v1 + v2 > BUDGET) break;
            if ((r02 && !bit(r02, v2)) || (r12 && !bit(r12, v2))) continue;
            aliveFlatTuples.push({ vals: [v0, v1, v2], fIdx: (v0 * SPAN + v1) * SPAN + v2 });
          }
        }
      }
    }

    const tupleCount = groupsByKeyVals.size * aliveFlatTuples.length;
    if (tupleCount > opts.maxTuples && (tupleCount > MAX_TEAM_TUPLES_HELD || tupleCount * Wg > MAX_TEAM_TUPLE_WORDS)) {
      return capComponent('tuples');
    }
    // Tuples the setup budget cannot build are not begun.
    let setupCost = 0;
    for (const { groups: gList } of groupsByKeyVals.values()) {
      setupCost += Wg * aliveFlatTuples.length;
      for (const g of gList) setupCost += (g.localIds.length + ownSelf.length) * aliveFlatTuples.length;
    }
    if (setupCost > setupWork.left) return capComponent('setup work');

    const tuples = [];
    const selfView = ownSelf.length ? new Map() : null;
    for (const [kvSig, { kv, groups: gList }] of groupsByKeyVals) {
      // A tuple allocates its mask and asks each group's local profiles.
      let tupleCost = Wg;
      for (const g of gList) tupleCost += g.localIds.length + ownSelf.length;
      for (const { vals: fv, fIdx } of aliveFlatTuples) {
        if ((setupWork.left -= tupleCost) < 0) return capComponent('setup work');
        const ownMask = new Uint32Array(Wg);
        let any = false;
        const statVals = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
        for (let t = 0; t < ifKeyIdx.length; t++) statVals[node.ifKey[t]] = kv[t];
        for (let t = 0; t < ifFlatIdx.length; t++) statVals[node.ifFlat[t]] = fv[t];
        for (let gi = 0; gi < gList.length; gi++) {
          const g = gList[gi];
          let ok = false;
          const lids = g.localIds;
          for (let li = 0; li < lids.length; li++) {
            if (localCan[lids[li]][fIdx]) { ok = true; break; }
          }
          if (!ok) continue;
          if (ownSelf.length) {
            statVals.hp = KEY_HP[g.rep];
            statVals.def = KEY_DEF[g.rep];
            statVals.spd = KEY_SPD[g.rep];
            selfView.set(node.id, statVals);
            if (!linksAllow(ownSelf, selfView)) continue;
          }
          ownMask[g.id >>> 5] |= 1 << (g.id & 31);
          any = true;
        }
        if (any) {
          tuples.push({ id: tuples.length, kv, kvSig, fv, fIdx, statVals, ownMask, classId: -1 });
        }
      }
    }
    node.tuples = tuples;
    node.bucketKvSig = groups.map(g => ifKeyIdx.map(ki => keyFields[ki][g.rep]).join(','));
    if (!tuples.length) return { cuts: 0, moved: new Set(), capped: false, report };
  }

  // 4. Build merged directed edges (deduplicated InMasks) and Speed compatibility tables.
  const edges = [];
  for (const rawEdge of compEdges) {
    const aNode = nodes[idxOf.get(rawEdge.attacker)];
    const bNode = nodes[idxOf.get(rawEdge.defender)];
    const crossLinks = rawEdge.links.filter(j => j.crossRows?.length);
    const hasCross = crossLinks.length > 0;
    const Wb = bNode.Wg;
    const bGroups = bNode.groups;

    // Only the attacker fields this edge actually reads (typically 1 stat = <=33 values, not all of U_A!).
    const edgeAFields = [...new Set(rawEdge.links.flatMap(j => [
      j.stat,
      ...(j.minimumTotals || []).map(([other]) => other),
      ...(j.pairRows || []).flatMap(({ a, b }) => [a, b]),
    ]))];
    // Group bGroups by their row tuple for this edge so we evaluate each unique row profile once!
    const eObjIds = new WeakMap();
    let eNextOid = 1;
    const eOid = obj => {
      if (!obj) return 0;
      let v = eObjIds.get(obj);
      if (v === undefined) eObjIds.set(obj, v = eNextOid++);
      return v;
    };
    const bRowProfiles = new Map();
    if ((setupWork.left -= bGroups.length * (1 + rawEdge.links.length)) < 0) return capComponent('edge work');
    for (let gi = 0; gi < bGroups.length; gi++) {
      const k = bGroups[gi].rep;
      let rSig = '';
      for (let li = 0; li < rawEdge.links.length; li++) {
        const j = rawEdge.links[li];
        const row = j.byKey.get(k);
        rSig += `/${eOid(row)}`;
        if (!row) continue;
        for (const [, totals] of j.minimumTotals || []) rSig += `,${totals.get(k) || 0}`;
        for (const { byKey } of j.pairRows || []) rSig += `,${eOid(byKey.get(k))}`;
      }
      let prof = bRowProfiles.get(rSig);
      if (!prof) bRowProfiles.set(rSig, prof = { rep: k, groups: [] });
      prof.groups.push(gi);
    }
    const bProfs = [...bRowProfiles.values()];

    // Charge the same profile visits before constructing the masks.
    // A component that cannot finish this edge keeps every possibility,
    // even if the last few projections are the ones over budget.
    const projection = sv => {
      let key = 0;
      for (const field of edgeAFields) key = key * SPAN + sv[field];
      return key;
    };
    const prepay = aNode.tuples.length * bProfs.length > setupWork.left;
    if (prepay) {
      const seen = new Set();
      for (const { statVals } of aNode.tuples) {
        const key = projection(statVals);
        if (seen.has(key)) continue;
        if ((setupWork.left -= bProfs.length) < 0) return capComponent('edge work');
        seen.add(key);
      }
    }
    // A row profile shared by only a few groups is cheaper to add
    // by their indices than by traversing mostly empty words.
    for (const prof of bProfs) {
      if (prof.groups.length < Wb) continue;
      prof.mask = new Uint32Array(Wb);
      for (const g of prof.groups) prof.mask[g >>> 5] |= 1 << (g & 31);
    }
    const maskMap = new Map();
    const masks = [];
    const projCache = new Map();
    const maskOfU = new Int32Array(aNode.tuples.length);
    for (let ui = 0; ui < aNode.tuples.length; ui++) {
      const sv = aNode.tuples[ui].statVals;
      const pSig = projection(sv);
      let uid = projCache.get(pSig);
      if (uid === undefined) {
        if (!prepay && (setupWork.left -= bProfs.length) < 0) {
          return capComponent('edge work');
        }
        const mask = new Uint32Array(Wb);
        for (let pi = 0; pi < bProfs.length; pi++) {
          const prof = bProfs[pi];
          const k = prof.rep;
          let ok = true;
          for (let li = 0; li < rawEdge.links.length && ok; li++) {
            const j = rawEdge.links[li];
            const row = j.byKey.get(k);
            if (!row) continue;
            const v = sv[j.stat];
            if (!bit(row, v)) { ok = false; break; }
            if (j.minimumTotals) {
              for (const [other, totals] of j.minimumTotals) {
                if (v + sv[other] < (totals.get(k) || 0)) { ok = false; break; }
              }
            }
            if (ok && j.pairRows) {
              for (const { a, b, byKey } of j.pairRows) {
                const pairs = byKey.get(k);
                if (pairs && !bit(pairs, sv[b], 2 * sv[a])) { ok = false; break; }
              }
            }
          }
          if (!ok) continue;
          if (prof.mask) maskOrInto(mask, prof.mask);
          else for (const g of prof.groups) mask[g >>> 5] |= 1 << (g & 31);
        }
        const sig = maskSig(mask);
        uid = maskMap.get(sig);
        if (uid === undefined) {
          uid = masks.length;
          masks.push(mask);
          maskMap.set(sig, uid);
        }
        projCache.set(pSig, uid);
      }
      maskOfU[ui] = uid;
    }

    // For cross links, assign compact aCrossId / bCrossId signatures.
    let aCrossOfU = null;
    let bCrossOfU = null;
    let aCrossVals = null;
    let bCrossVals = null;
    if (hasCross) {
      const aFields = [...new Set(crossLinks.flatMap(j => [
        j.stat, ...(j.crossRows || []).filter(r => r.other >= 0 && !r.otherOnDefender).map(r => fields[r.other]),
      ]))];
      const bFields = [...new Set(crossLinks.flatMap(j => (j.crossRows || []).flatMap(r => [
        fields[r.target], ...(r.other >= 0 && r.otherOnDefender ? [fields[r.other]] : []),
      ])))];
      const aMap = new Map();
      aCrossVals = [];
      aCrossOfU = new Int32Array(aNode.tuples.length);
      for (let ui = 0; ui < aNode.tuples.length; ui++) {
        const sv = aNode.tuples[ui].statVals;
        const sig = aFields.map(f => sv[f]).join(',');
        let cid = aMap.get(sig);
        if (cid === undefined) {
          cid = aCrossVals.length;
          aCrossVals.push(sv);
          aMap.set(sig, cid);
        }
        aCrossOfU[ui] = cid;
      }
      const bMap = new Map();
      bCrossVals = [];
      bCrossOfU = new Int32Array(bNode.tuples.length);
      for (let ui = 0; ui < bNode.tuples.length; ui++) {
        const sv = bNode.tuples[ui].statVals;
        const sig = bFields.map(f => sv[f]).join(',');
        let cid = bMap.get(sig);
        if (cid === undefined) {
          cid = bCrossVals.length;
          bCrossVals.push(sv);
          bMap.set(sig, cid);
        }
        bCrossOfU[ui] = cid;
      }
    }

    const edge = {
      id: edges.length, a: aNode.i, b: bNode.i, links: rawEdge.links,
      masks, maskOfU, hasCross, crossLinks, aCrossOfU, bCrossOfU, aCrossVals, bCrossVals,
      crossCache: hasCross ? new Map() : null,
      crossRowCount: crossLinks.reduce((sum, j) => sum + j.crossRows.length, 0),
    };
    edges.push(edge);
  }

  // Index edges and speeds on nodes.
  for (const node of nodes) {
    node.outEdges = edges.filter(e => e.a === node.i);
    node.inEdges = edges.filter(e => e.b === node.i);
    node.speedNbrs = [];
  }
  for (const { a, b, table } of compSpeeds) {
    const ai = idxOf.get(a);
    const bi = idxOf.get(b);
    const rev = new Uint32Array(2 * SPAN);
    for (let va = 0; va < SPAN; va++) {
      for (const vb of wordValues(table[2 * va], table[2 * va + 1])) {
        rev[2 * vb + (va >>> 5)] |= 1 << (va & 31);
      }
    }
    nodes[ai].speedNbrs.push({ other: bi, table });
    nodes[bi].speedNbrs.push({ other: ai, table: rev });
  }

  // 5. Quotient raw tuples U_i into external equivalence classes C_i.
  for (const node of nodes) {
    const speIdx = node.ifFlat.indexOf('spe');
    const speClassOfVal = new Int32Array(SPAN).fill(0);
    let nSpeClasses = 1;
    if (speIdx >= 0 && node.speedNbrs.length) {
      const speMap = new Map();
      nSpeClasses = 0;
      for (let v = 0; v < SPAN; v++) {
        if (!node.kn.dom.spe[v]) { speClassOfVal[v] = -1; continue; }
        let sig = '';
        for (const { table } of node.speedNbrs) sig += `${table[2 * v]},${table[2 * v + 1]}|`;
        let sc = speMap.get(sig);
        if (sc === undefined) speMap.set(sig, sc = nSpeClasses++);
        speClassOfVal[v] = sc;
      }
    }
    node.speClassOfVal = speClassOfVal;
    node.nSpeClasses = nSpeClasses;
    // Representative speed SP for each speClass.
    node.speRep = new Int32Array(nSpeClasses);
    if (speIdx >= 0 && node.speedNbrs.length) {
      for (let v = 0; v < SPAN; v++) {
        const sc = speClassOfVal[v];
        if (sc >= 0) node.speRep[sc] = v;
      }
    }

    const classMap = new Map();
    const classes = [];
    if ((setupWork.left -= node.tuples.length * (1 + node.outEdges.length + node.inEdges.length)) < 0) {
      return capComponent('classes');
    }
    for (let ui = 0; ui < node.tuples.length; ui++) {
      const u = node.tuples[ui];
      const sc = speIdx >= 0 && node.speedNbrs.length ? speClassOfVal[u.statVals.spe] : 0;
      let sig = `${sc}`;
      for (const e of node.outEdges) {
        sig += `|${e.maskOfU[ui]}`;
        if (e.hasCross) sig += `:${e.aCrossOfU[ui]}`;
      }
      for (const e of node.inEdges) {
        if (e.hasCross) sig += `|B${e.bCrossOfU[ui]}`;
      }
      let cls = classMap.get(sig);
      if (!cls) {
        if (classes.length >= opts.maxClasses
          && (classes.length >= MAX_TEAM_CLASSES_HELD || classes.length * node.Wg >= MAX_TEAM_CLASS_WORDS)) {
          return capComponent('classes');
        }
        cls = {
          id: classes.length,
          speClass: sc,
          outUids: node.outEdges.map(e => e.maskOfU[ui]),
          outACross: node.outEdges.map(e => (e.hasCross ? e.aCrossOfU[ui] : -1)),
          inBCross: node.inEdges.map(e => (e.hasCross ? e.bCrossOfU[ui] : -1)),
          tuples: [],
          ownMask: new Uint32Array(node.Wg),
        };
        classMap.set(sig, cls);
        classes.push(cls);
      }
      u.classId = cls.id;
      cls.tuples.push(u);
      maskOrInto(cls.ownMask, u.ownMask);
    }
    node.classes = classes;
    node.nC = classes.length;
    node.Wc = (node.nC + 31) >>> 5;
    let indexCost = node.nC * (node.Wg + 1) + node.nSpeClasses * node.Wc;
    for (const e of node.outEdges) indexCost += e.masks.length * node.Wc;
    if ((setupWork.left -= indexCost) < 0) return capComponent('classes');

    // Precompute reverse class bitsets per outgoing uid, per cross id, and per speed class.
    node.outEdges.forEach((e, ei) => {
      if (e.hasCross) return;
      const arr = Array.from({ length: e.masks.length }, () => new Uint32Array(node.Wc));
      for (const cls of classes) arr[cls.outUids[ei]][cls.id >>> 5] |= 1 << (cls.id & 31);
      e.toGroups = maskProjection(arr, e.masks);
      e.toClasses = maskProjection(e.masks, arr);
    });
    node.classOfSpe = Array.from({ length: nSpeClasses }, () => new Uint32Array(node.Wc));
    for (const cls of classes) node.classOfSpe[cls.speClass][cls.id >>> 5] |= 1 << (cls.id & 31);
  }

  const rebuildOwnIndex = (node) => {
    const map = new Map();
    const masks = [];
    const byOwn = [];
    for (const cls of node.classes) {
      const sig = maskSig(cls.ownMask);
      let id = map.get(sig);
      if (id === undefined) {
        id = masks.length;
        masks.push(cls.ownMask);
        byOwn.push(new Uint32Array(node.Wc));
        map.set(sig, id);
      }
      byOwn[id][cls.id >>> 5] |= 1 << (cls.id & 31);
    }
    node.uniqueOwnMasks = masks;
    // Refuting a (class, group) pair changes this relation. Discard
    // both projections with the old index.
    node.toGroups = maskProjection(byOwn, masks);
    node.toClasses = maskProjection(masks, byOwn);
  };
  for (const node of nodes) rebuildOwnIndex(node);

  // Precompute speed compatibility class bitsets: node.speedCompat[nbrIdx][otherSpeClass] -> Uint32Array(node.Wc)
  for (const node of nodes) {
    for (const { other } of node.speedNbrs) setupWork.left -= nodes[other].nSpeClasses * node.nSpeClasses * (1 + node.Wc);
    if (setupWork.left < 0) return capComponent('classes');
    node.speedCompat = node.speedNbrs.map(({ other, table }) => {
      const oNode = nodes[other];
      const byOtherSpe = Array.from({ length: oNode.nSpeClasses }, () => new Uint32Array(node.Wc));
      for (let os = 0; os < oNode.nSpeClasses; os++) {
        const vb = oNode.speRep[os];
        for (let myS = 0; myS < node.nSpeClasses; myS++) {
          const va = node.speRep[myS];
          if (bit(table, vb, 2 * va)) maskOrInto(byOtherSpe[os], node.classOfSpe[myS]);
        }
      }
      return byOtherSpe;
    });
    node.fromSpeeds = node.speedNbrs.map(({ other }, si) =>
      maskProjection(nodes[other].classOfSpe, node.speedCompat[si]));
  }

  // Lazy cross mask builder: edgeMask(e, cA, cB) -> Uint32Array(Wb), or null when building it
  // would overrun `budget`: a mask not yet in the cache is charged before it is built.
  const crossMaskFor = (e, outUid, aCrossId, bCrossId, budget) => {
    const key = `${outUid}|${aCrossId}|${bCrossId}`;
    let mask = e.crossCache.get(key);
    if (mask) return mask;
    const base = e.masks[outUid];
    const bNode = nodes[e.b];
    const bGroups = bNode.groups;
    const aSv = e.aCrossVals[aCrossId];
    const bSv = e.bCrossVals[bCrossId];
    // Built once per key and cached, but never free: charged to the budget at work first.
    if ((budget.left -= bGroups.length * (1 + e.crossRowCount)) < 0) return null;
    mask = base.slice();
    for (let gi = 0; gi < bGroups.length; gi++) {
      if (!(mask[gi >>> 5] & (1 << (gi & 31)))) continue;
      const k = bGroups[gi].rep;
      let ok = true;
      for (let li = 0; li < e.crossLinks.length && ok; li++) {
        const j = e.crossLinks[li];
        if (!j.byKey.has(k)) continue;
        for (const { target, other, otherOnDefender, byKey } of j.crossRows) {
          const cross = byKey.get(k);
          if (!cross) continue;
          const x = other < 0 ? 0 : (otherOnDefender ? bSv : aSv)[fields[other]];
          if (!crossAllows(cross, aSv[j.stat], x, bSv[fields[target]])) { ok = false; break; }
        }
      }
      if (!ok) mask[gi >>> 5] &= ~(1 << (gi & 31));
    }
    e.crossCache.set(key, mask);
    return mask;
  };

  // Scratch buffers for propagation.
  const tmpG = nodes.map(n => new Uint32Array(n.Wg));
  const tmpC = nodes.map(n => new Uint32Array(n.Wc));

  // Bitset Generalized Arc Consistency. `seedNodes` = array of [nodeIdx, doC, doG] or null for all.
  const propagate = (liveC, liveG, budget, seeds = null) => {
    const qC = new Uint8Array(m);
    const qG = new Uint8Array(m);
    const queue = [];
    if (seeds) {
      for (let s = 0; s < seeds.length; s++) {
        const [ni, dc, dg] = seeds[s];
        if (!qC[ni] && !qG[ni]) queue.push(ni);
        if (dc) qC[ni] = 1;
        if (dg) qG[ni] = 1;
      }
    } else {
      for (let i = 0; i < m; i++) { qC[i] = 1; qG[i] = 1; queue.push(i); }
    }
    for (let head = 0; head < queue.length; head++) {
      const i = queue[head];
      const doC = qC[i];
      const doG = qG[i];
      qC[i] = 0;
      qG[i] = 0;
      const node = nodes[i];
      const cMask = liveC[i];
      const gMask = liveG[i];

      if (doC) {
        // Fast path when `cMask` has a single active class (every branch in `search`!):
        // O(1) lookup instead of scanning all uniqueOwnMasks / outUids / speClasses!
        let onlyCid = -1;
        let single = true;
        for (let w = 0; w < cMask.length; w++) {
          const word = cMask[w];
          if (!word) continue;
          if (onlyCid >= 0 || (word & (word - 1)) !== 0) { single = false; break; }
          onlyCid = (w << 5) + (31 - Math.clz32(word));
        }
        if (single && onlyCid < 0) return false;

        if (single) {
          const cls = node.classes[onlyCid];
          if ((budget.left -= node.Wg) < 0) return null;
          const gRes = maskAndInto(gMask, cls.ownMask);
          if (gRes < 0) return false;
          if (gRes > 0) { if (!qG[i] && !qC[i]) queue.push(i); qG[i] = 1; }

          for (let ei = 0; ei < node.outEdges.length; ei++) {
            const e = node.outEdges[ei];
            const bNode = nodes[e.b];
            let bRes;
            if (!e.hasCross) {
              if ((budget.left -= bNode.Wg) < 0) return null;
              bRes = maskAndInto(liveG[e.b], e.masks[cls.outUids[ei]]);
            } else {
              const bTmp = tmpG[e.b];
              bTmp.fill(0);
              const bC = liveC[e.b];
              const bEdgeIdx = bNode.inEdges.indexOf(e);
              const outUid = cls.outUids[ei];
              const aCid = cls.outACross[ei];
              const ownByBCid = new Map();
              for (let w = 0; w < bC.length; w++) {
                let word = bC[w];
                while (word) {
                  const lsb = word & -word;
                  const cb = (w << 5) + (31 - Math.clz32(lsb));
                  const bCid = bNode.classes[cb].inBCross[bEdgeIdx];
                  let om = ownByBCid.get(bCid);
                  if (!om) ownByBCid.set(bCid, om = new Uint32Array(bNode.Wg));
                  maskOrInto(om, bNode.classes[cb].ownMask);
                  word ^= lsb;
                }
              }
              for (const [bCid, om] of ownByBCid) {
                const cm = crossMaskFor(e, outUid, aCid, bCid, budget);
                if (!cm) return null;
                for (let gw = 0; gw < bTmp.length; gw++) bTmp[gw] |= cm[gw] & om[gw];
              }
              if ((budget.left -= (ownByBCid.size + 1) * bNode.Wg) < 0) return null;
              bRes = maskAndInto(liveG[e.b], bTmp);
            }
            if (bRes < 0) return false;
            if (bRes > 0) { if (!qG[e.b] && !qC[e.b]) queue.push(e.b); qG[e.b] = 1; }
          }

          for (let si = 0; si < node.speedNbrs.length; si++) {
            const other = node.speedNbrs[si].other;
            const oNode = nodes[other];
            const oNbrIdx = oNode.speedNbrs.findIndex(x => x.other === i);
            if ((budget.left -= oNode.Wc) < 0) return null;
            const oRes = maskAndInto(liveC[other], oNode.speedCompat[oNbrIdx][cls.speClass]);
            if (oRes < 0) return false;
            if (oRes > 0) { if (!qC[other] && !qG[other]) queue.push(other); qC[other] = 1; }
          }
        } else {
          // 1. Intersect liveG[i] with union of unique OwnMasks over active C_i.
          const uG = tmpG[i];
          const uMasks = node.uniqueOwnMasks;
          if ((budget.left -= uMasks.length * node.Wg + node.Wg) < 0) return null;
          node.toGroups(cMask, uG);
          const gRes = maskAndInto(gMask, uG);
          if (gRes < 0) return false;
          if (gRes > 0) { if (!qG[i] && !qC[i]) queue.push(i); qG[i] = 1; }

          // 2. Outgoing edges: union InMasks of active outgoing uids -> intersect liveG[b].
          for (let ei = 0; ei < node.outEdges.length; ei++) {
            const e = node.outEdges[ei];
            const bNode = nodes[e.b];
            const bTmp = tmpG[e.b];
            if (!e.hasCross) {
              if ((budget.left -= e.masks.length * bNode.Wg) < 0) return null;
              e.toGroups(cMask, bTmp);
            } else {
              bTmp.fill(0);
              // Refine over active (outUid, aCid) × bCid pairs for cross edge.
              const bC = liveC[e.b];
              const bEdgeIdx = bNode.inEdges.indexOf(e);
              const ownByBCid = new Map();
              for (let w = 0; w < bC.length; w++) {
                let word = bC[w];
                while (word) {
                  const lsb = word & -word;
                  const cb = (w << 5) + (31 - Math.clz32(lsb));
                  const bCid = bNode.classes[cb].inBCross[bEdgeIdx];
                  let om = ownByBCid.get(bCid);
                  if (!om) ownByBCid.set(bCid, om = new Uint32Array(bNode.Wg));
                  maskOrInto(om, bNode.classes[cb].ownMask);
                  word ^= lsb;
                }
              }
              const seenA = new Set();
              for (let w = 0; w < cMask.length; w++) {
                let word = cMask[w];
                while (word) {
                  const lsb = word & -word;
                  const ca = (w << 5) + (31 - Math.clz32(lsb));
                  const clsA = node.classes[ca];
                  const outUid = clsA.outUids[ei];
                  const aCid = clsA.outACross[ei];
                  const aKey = `${outUid}|${aCid}`;
                  if (!seenA.has(aKey)) {
                    seenA.add(aKey);
                    for (const [bCid, om] of ownByBCid) {
                      const cm = crossMaskFor(e, outUid, aCid, bCid, budget);
                      if (!cm) return null;
                      for (let gw = 0; gw < bTmp.length; gw++) bTmp[gw] |= cm[gw] & om[gw];
                    }
                  }
                  word ^= lsb;
                }
              }
              if ((budget.left -= (seenA.size * ownByBCid.size + 1) * bNode.Wg) < 0) return null;
            }
            const bRes = maskAndInto(liveG[e.b], bTmp);
            if (bRes < 0) return false;
            if (bRes > 0) { if (!qG[e.b] && !qC[e.b]) queue.push(e.b); qG[e.b] = 1; }
          }

          // 3. Speed neighbors: propagate active speed classes.
          for (let si = 0; si < node.speedNbrs.length; si++) {
            const other = node.speedNbrs[si].other;
            const oNode = nodes[other];
            const oTmp = tmpC[other];
            const oNbrIdx = oNode.speedNbrs.findIndex(x => x.other === i);
            if ((budget.left -= node.nSpeClasses * oNode.Wc) < 0) return null;
            oNode.fromSpeeds[oNbrIdx](cMask, oTmp);
            const oRes = maskAndInto(liveC[other], oTmp);
            if (oRes < 0) return false;
            if (oRes > 0) { if (!qC[other] && !qG[other]) queue.push(other); qC[other] = 1; }
          }
        }
      }

      if (doG || qG[i]) {
        qG[i] = 0;
        // 1. Filter liveC[i] to classes whose ownMask intersects liveG[i] (via deduplicated uniqueOwnMasks).
        const uMasks = node.uniqueOwnMasks;
        const cTmp = tmpC[i];
        if ((budget.left -= uMasks.length * node.Wg + node.Wc) < 0) return null;
        // Intersect with the live classes once, after projecting. A
        // disjoint class in the union cannot contribute a live bit.
        node.toClasses(gMask, cTmp);
        const cRes = maskAndInto(cMask, cTmp);
        if (cRes < 0) return false;
        if (cRes > 0) { if (!qC[i] && !qG[i]) queue.push(i); qC[i] = 1; }

        // 2. Incoming edges: filter attacker liveC[a] to classes whose InMask intersects liveG[i].
        for (let ei = 0; ei < node.inEdges.length; ei++) {
          const e = node.inEdges[ei];
          const aNode = nodes[e.a];
          const aEdgeIdx = aNode.outEdges.indexOf(e);
          const aTmp = tmpC[e.a];
          if (!e.hasCross) {
            if ((budget.left -= e.masks.length * node.Wg) < 0) return null;
            e.toClasses(gMask, aTmp);
          } else {
            aTmp.fill(0);
            const aC = liveC[e.a];
            const bActive = [];
            for (let w = 0; w < cMask.length; w++) {
              let word = cMask[w];
              while (word) {
                const lsb = word & -word;
                bActive.push((w << 5) + (31 - Math.clz32(lsb)));
                word ^= lsb;
              }
            }
            for (let w = 0; w < aC.length; w++) {
              let word = aC[w];
              while (word) {
                const lsb = word & -word;
                const ca = (w << 5) + (31 - Math.clz32(lsb));
                const clsA = aNode.classes[ca];
                const outUid = clsA.outUids[aEdgeIdx];
                const aCid = clsA.outACross[aEdgeIdx];
                let ok = false;
                for (let bi = 0; bi < bActive.length && !ok; bi++) {
                  const cb = bActive[bi];
                  const clsB = node.classes[cb];
                  const cm = crossMaskFor(e, outUid, aCid, clsB.inBCross[ei], budget);
                  if (!cm) return null;
                  for (let gw = 0; gw < gMask.length; gw++) {
                    if (cm[gw] & gMask[gw] & clsB.ownMask[gw]) { ok = true; break; }
                  }
                }
                if (ok) aTmp[w] |= lsb;
                word ^= lsb;
              }
            }
            if ((budget.left -= (bActive.length + 1) * node.Wg) < 0) return null;
          }
          const aRes = maskAndInto(liveC[e.a], aTmp);
          if (aRes < 0) return false;
          if (aRes > 0) { if (!qC[e.a] && !qG[e.a]) queue.push(e.a); qC[e.a] = 1; }
        }
      }
    }
    return true;
  };

  // Global state of liveC and liveG (monotonically shrinking on proven UNSAT).
  const rootC = nodes.map(n => {
    const arr = new Uint32Array(n.Wc);
    for (let c = 0; c < n.nC; c++) arr[c >>> 5] |= 1 << (c & 31);
    return arr;
  });
  const rootG = nodes.map(n => {
    const arr = new Uint32Array(n.Wg);
    for (let g = 0; g < n.nG; g++) arr[g >>> 5] |= 1 << (g & 31);
    return arr;
  });
  const provedC = nodes.map(n => new Uint32Array(n.Wc));
  const provedG = nodes.map(n => new Uint32Array(n.Wg));
  const supG = nodes.map(n => Array.from({ length: n.nC }, () => new Uint32Array(n.Wg)));
  const deadGC = nodes.map(n => Array.from({ length: n.nC }, () => new Uint32Array(n.Wg)));
  // Once coverage is indexed, only a new witness bit can change it.
  const changedSupport = new Array(m);

  // Initial Bitset GAC.
  const initRes = propagate(rootC, rootG, totalWork);
  if (initRes === null) {
    return capComponent('first propagation');
  }
  if (initRes === false) return { cuts: 0, moved: new Set(), capped: false, report };

  // Sweep a valid witness W = [c_0, ..., c_{m-1}] across ALL nodes, proving every
  // single-node variation compatible with all other nodes' fixed classes in W!
  // Its work is charged to the solver's total, so a witness is never free; a cross mask the total
  // cannot pay for, once the sweep's work so far is paid, is not built, and what would have needed
  // it is left unproven: the solver is then capped.
  const sweepWitness = (W) => {
    if (report) report.witnesses++;
    let cost = 0;
    const sweepMask = (e, outUid, aCrossId, bCrossId) => {
      totalWork.left -= cost;
      cost = 0;
      const cm = crossMaskFor(e, outUid, aCrossId, bCrossId, totalWork);
      if (!cm && !capped) { capped = true; count('team consistency capped: sweep'); }
      return cm;
    };
    // Precompute for each node i: envNonCross[i] = AND of non-cross incoming edge masks at W.
    const envNonCross = nodes.map((node) => {
      cost += (1 + node.inEdges.length) * node.Wg;
      const env = rootG[node.i].slice();
      for (const e of node.inEdges) {
        if (e.hasCross) continue;
        const aNode = nodes[e.a];
        const aEdgeIdx = aNode.outEdges.indexOf(e);
        const uid = aNode.classes[W[e.a]].outUids[aEdgeIdx];
        maskAndInto(env, e.masks[uid]);
      }
      return env;
    });
    // Precompute for each edge e: otherEnv(B, \e) = OwnMask[W[B]] & rootG[B] & AND_{e' != e} edgeMask(e', W).
    const otherEnvByEdge = edges.map((e) => {
      const bNode = nodes[e.b];
      cost += (1 + bNode.inEdges.length) * bNode.Wg;
      const clsB = bNode.classes[W[e.b]];
      const env = clsB.ownMask.slice();
      maskAndInto(env, rootG[e.b]);
      for (let ei = 0; ei < bNode.inEdges.length; ei++) {
        const e2 = bNode.inEdges[ei];
        if (e2 === e) continue;
        const aNode = nodes[e2.a];
        const aEdgeIdx = aNode.outEdges.indexOf(e2);
        const clsA = aNode.classes[W[e2.a]];
        const m2 = e2.hasCross
          ? sweepMask(e2, clsA.outUids[aEdgeIdx], clsA.outACross[aEdgeIdx], clsB.inBCross[ei])
          : e2.masks[clsA.outUids[aEdgeIdx]];
        if (!m2) { env.fill(0); break; }
        maskAndInto(env, m2);
      }
      return env;
    });

    for (let i = 0; i < m; i++) {
      const node = nodes[i];
      // Find all c' in rootC[i] compatible with all speed neighbors and outgoing edges at W.
      const compat = rootC[i].slice();
      cost += (1 + node.speedNbrs.length) * node.Wc;
      for (let si = 0; si < node.speedNbrs.length; si++) {
        const other = node.speedNbrs[si].other;
        const oSpe = nodes[other].classes[W[other]].speClass;
        if (maskAndInto(compat, node.speedCompat[si][oSpe]) < 0) break;
      }
      if (!maskNonZero(compat)) continue;
      for (let ei = 0; ei < node.outEdges.length; ei++) {
        const e = node.outEdges[ei];
        const oEnv = otherEnvByEdge[e.id];
        const allowed = tmpC[i];
        if (!e.hasCross) {
          cost += e.masks.length * (node.Wc + nodes[e.b].Wg);
          e.toClasses(oEnv, allowed);
        } else {
          allowed.fill(0);
          const bNode = nodes[e.b];
          cost += maskPopcount(compat) * bNode.Wg;
          const bEdgeIdx = bNode.inEdges.indexOf(e);
          const bCid = bNode.classes[W[e.b]].inBCross[bEdgeIdx];
          for (let w = 0; w < compat.length; w++) {
            let word = compat[w];
            while (word) {
              const lsb = word & -word;
              const cid = (w << 5) + (31 - Math.clz32(lsb));
              const cls = node.classes[cid];
              const cm = sweepMask(e, cls.outUids[ei], cls.outACross[ei], bCid);
              if (cm && maskIntersects(cm, oEnv)) {
                allowed[w] |= lsb;
              }
              word ^= lsb;
            }
          }
        }
        if (maskAndInto(compat, allowed) < 0) break;
      }
      if (!maskNonZero(compat)) continue;

      const hasInCross = node.inEdges.some(e => e.hasCross);
      const baseEnv = envNonCross[i];
      const scratch = tmpG[i];
      cost += maskPopcount(compat) * node.Wg * (3 + (hasInCross ? node.inEdges.length : 0));
      for (let w = 0; w < compat.length; w++) {
        let word = compat[w];
        while (word) {
          const lsb = word & -word;
          const cid = (w << 5) + (31 - Math.clz32(lsb));
          const cls = node.classes[cid];
          scratch.set(baseEnv);
          let ok = maskAndInto(scratch, cls.ownMask) >= 0;
          if (ok && hasInCross) {
            for (let ei = 0; ei < node.inEdges.length && ok; ei++) {
              const e = node.inEdges[ei];
              if (!e.hasCross) continue;
              const aNode = nodes[e.a];
              const aEdgeIdx = aNode.outEdges.indexOf(e);
              const clsA = aNode.classes[W[e.a]];
              const cm = sweepMask(e, clsA.outUids[aEdgeIdx], clsA.outACross[aEdgeIdx], cls.inBCross[ei]);
              if (!cm || maskAndInto(scratch, cm) < 0) ok = false;
            }
          }
          if (ok) {
            provedC[i][w] |= lsb;
            maskOrInto(provedG[i], scratch);
            if (maskOrInto(supG[i][cid], scratch)) changedSupport[i]?.add(cid);
          }
          word ^= lsb;
        }
      }
    }
    totalWork.left -= cost;
  };

  let lastWitness = null;
  const branchCost = 8 + nodes.reduce((sum, n) => sum + n.Wc + n.Wg, 0);
  // A branch pins at least one more node. No two live branches at
  // the same depth overlap, and only the witness leaves the search.
  const frames = [];
  const copyMasks = (depth, c, g) => {
    let frame = frames[depth];
    if (!frame) {
      frame = frames[depth] = { c: c.map(a => a.slice()), g: g.map(a => a.slice()) };
    } else {
      for (let i = 0; i < m; i++) {
        frame.c[i].set(c[i]);
        frame.g[i].set(g[i]);
      }
    }
    return frame;
  };
  // Recursive MRV search with bitset forward-checking and coverage-guided value ordering!
  let querySeq = 0;
  const search = (liveC, liveG, budget, seeds, targetNode, targetG, depth = 0) => {
    const pRes = propagate(liveC, liveG, budget, seeds);
    if (pRes === null) return TEAM_CAPPED;
    if (pRes === false) return TEAM_UNSAT;

    let pick = -1;
    let pickScore = Infinity;
    for (let i = 0; i < m; i++) {
      const cnt = maskPopcount(liveC[i]);
      if (cnt === 0) return TEAM_UNSAT;
      if (cnt > 1) {
        // MRV with degree tie-break (prefer higher-degree constrained nodes).
        const deg = nodes[i].outEdges.length + nodes[i].inEdges.length + nodes[i].speedNbrs.length + 1;
        const score = cnt / deg;
        if (score < pickScore) {
          pickScore = score;
          pick = i;
        }
      }
    }
    if (pick < 0) {
      // Every node has exactly 1 class! Verify all liveG non-empty -> valid witness!
      const W = new Int32Array(m);
      for (let i = 0; i < m; i++) {
        if (!maskNonZero(liveG[i])) return TEAM_UNSAT;
        W[i] = maskFirstBit(liveC[i]);
      }
      return W;
    }

    const branch = cid => {
      if ((budget.left -= branchCost) < 0) return TEAM_CAPPED;
      const { c, g } = copyMasks(depth + 1, liveC, liveG);
      c[pick].fill(0);
      c[pick][cid >>> 5] = 1 << (cid & 31);
      return search(c, g, budget, [[pick, 1, 0]], targetNode, targetG, depth + 1);
    };
    // The last witness already went first away from the pin. Try it
    // before constructing and sorting the rest of the candidate list.
    const preferred = lastWitness && pick !== targetNode ? lastWitness[pick] : -1;
    if (preferred >= 0 && (liveC[pick][preferred >>> 5] & (1 << (preferred & 31)))) {
      const ans = branch(preferred);
      if (ans !== TEAM_UNSAT) return ans;
    }

    // Order candidates:
    // 1. Unproven classes of `pick` first.
    // 2. If `pick` has an outgoing edge to `targetNode` (during bucket closure), prefer classes
    //    covering the MOST bits of `targetG` so one witness sweeps hundreds of buckets at once!
    // 3. Rotate proven candidates by `querySeq` to diversify witnesses across calls.
    const cMask = liveC[pick];
    const pMask = provedC[pick];
    const firstPass = [];
    const secondPass = [];
    const pNode = nodes[pick];
    const edgeToTargetIdx = (targetNode >= 0 && targetG)
      ? pNode.outEdges.findIndex(e => e.b === targetNode && !e.hasCross)
      : -1;
    const edgeToTarget = edgeToTargetIdx >= 0 ? pNode.outEdges[edgeToTargetIdx] : null;
    let uidScore = null;
    if (edgeToTarget) {
      const masks = edgeToTarget.masks;
      uidScore = new Int32Array(masks.length);
      for (let uid = 0; uid < masks.length; uid++) {
        let sc = 0;
        const mk = masks[uid];
        for (let w = 0; w < mk.length; w++) {
          const x = mk[w] & targetG[w];
          if (x) sc += popcount32(x);
        }
        uidScore[uid] = sc;
      }
    }
    for (let w = 0; w < cMask.length; w++) {
      let word = cMask[w];
      const pw = pMask[w];
      while (word) {
        const lsb = word & -word;
        const cid = (w << 5) + (31 - Math.clz32(lsb));
        if (!(pw & lsb)) firstPass.push(cid);
        else secondPass.push(cid);
        word ^= lsb;
      }
    }
    if (uidScore) {
      const cmp = (a, b) => uidScore[pNode.classes[b].outUids[edgeToTargetIdx]] - uidScore[pNode.classes[a].outUids[edgeToTargetIdx]];
      if (firstPass.length > 1) firstPass.sort(cmp);
      if (secondPass.length > 1) secondPass.sort(cmp);
    } else if (secondPass.length > 1) {
      const shift = querySeq % secondPass.length;
      if (shift) secondPass.push(...secondPass.splice(0, shift));
    }
    const order = firstPass.length ? firstPass.concat(secondPass) : secondPass;
    // Keep the preferred class in the rotation above so the order of
    // all remaining candidates stays the same.
    for (let oi = 0; oi < order.length; oi++) {
      const cid = order[oi];
      if (cid === preferred) continue;
      const ans = branch(cid);
      if (ans !== TEAM_UNSAT) return ans;
    }
    return TEAM_UNSAT;
  };

  let capped = false;
  let phase = 'first';
  let phaseFrom = totalWork.left;
  const phaseWork = (next) => {
    count(`team consistency work: ${phase}`, Math.max(0, phaseFrom) - Math.max(0, totalWork.left));
    phase = next;
    phaseFrom = totalWork.left;
  };
  const runQuery = (pinNode, pinC, pinG, maxBudget = opts.queryBudget) => {
    if (totalWork.left <= 0) { capped = true; count('team consistency capped: total work'); return TEAM_CAPPED; }
    querySeq++;
    if (report) report.queries++;
    const cap = Math.min(totalWork.left, maxBudget);
    const qBudget = { left: cap };
    const { c: lc, g: lg } = copyMasks(0, rootC, rootG);
    let seeds = [];
    if (pinNode >= 0) {
      if (pinC) lc[pinNode].set(pinC);
      if (pinG) lg[pinNode].set(pinG);
      seeds = [[pinNode, pinC ? 1 : 0, pinG ? 1 : 0]];
    }
    const ans = search(lc, lg, qBudget, seeds, pinNode, pinG);
    totalWork.left -= cap - Math.max(0, qBudget.left);
    if (ans === TEAM_CAPPED) {
      capped = true;
      count(`team consistency capped: ${cap < maxBudget ? 'total work' : 'query'}`);
      return TEAM_CAPPED;
    }
    if (ans === TEAM_UNSAT) { count('team consistency queries refuted'); return TEAM_UNSAT; }
    count('team consistency queries satisfied');
    sweepWitness(ans);
    lastWitness = ans;
    return TEAM_SAT;
  };

  // Seed with first witness. A capped first query proves nothing, so it is asked again with
  // four times the budget while the total lasts: the component is not given up on one budget.
  let first = TEAM_CAPPED;
  for (let budget = opts.queryBudget; first === TEAM_CAPPED && totalWork.left > 0; budget *= 4) {
    first = runQuery(-1, null, null, budget);
    if (budget >= totalWork.left) break;
  }
  if (first === TEAM_UNSAT || first === TEAM_CAPPED) {
    if (report) report.capped = capped;
    return { cuts: 0, moved: new Set(), capped, report };
  }

  const unkIndices = [];
  for (let i = 0; i < m; i++) if (!nodes[i].known) unkIndices.push(i);
  const nUnk = Math.max(1, unkIndices.length);

  // Halves of a mask, by members.
  const splitMask = (mask) => {
    let half = maskPopcount(mask) >> 1;
    const lo = new Uint32Array(mask.length);
    const hi = mask.slice();
    for (let w = 0; w < mask.length && half > 0; w++) {
      let word = mask[w];
      while (word && half > 0) {
        const lsb = word & -word;
        lo[w] |= lsb;
        hi[w] = (hi[w] & ~lsb) >>> 0;
        word ^= lsb;
        half--;
      }
    }
    return [lo, hi];
  };
  // Close one pinned set. `open(set)` trims it in place to what is alive and unproven and says
  // whether anything is left. A refuted set is removed by `refute`; a satisfied one is asked
  // again, smaller by what the witness sweep proved (at least the witness's own member); a capped
  // one, which proves nothing, is split in halves, and a single member that stays capped is left
  // as it is, and handed to `leftCapped` if given. False when the share or the total ran out, or a
  // refutation's propagation stopped.
  const closeSet = (pending, open, ask, refute, outOfShare, leftCapped = null) => {
    const stack = [pending];
    while (stack.length) {
      if (outOfShare() || totalWork.left <= 0) return false;
      const set = stack.pop();
      if (!open(set)) continue;
      const res = ask(set);
      if (res === TEAM_UNSAT) {
        if (!refute(set)) return false;
      } else if (res === TEAM_SAT) {
        stack.push(set);
      } else {
        if (totalWork.left <= 0) return false;
        if (maskPopcount(set) > 1) {
          count('team consistency queries split');
          const [lo, hi] = splitMask(set);
          stack.push(hi, lo);
        } else if (leftCapped) {
          leftCapped(set);
        }
      }
    }
    return true;
  };
  // Round 0 gives every node a fair share at the query budget; round 1 takes what is left and
  // asks with four times the budget, so a member capped in round 0 is tried once more.
  const roundQuery = round => (round === 0 ? opts.queryBudget : 4 * opts.queryBudget);
  const roundShare = round => (round === 0
    ? Math.max(opts.queryBudget, Math.floor(totalWork.left / (2 * nUnk)))
    : Infinity);

  phaseWork('A');
  // Phase A: closure on unproven external classes C_i.
  for (let round = 0; round < 2 && totalWork.left > 0; round++) {
    for (const i of unkIndices) {
      if (totalWork.left <= 0) break;
      const startLeft = totalWork.left;
      const share = roundShare(round);
      const pending = new Uint32Array(nodes[i].Wc).fill(0xFFFFFFFF);
      closeSet(pending, (set) => {
        let any = false;
        for (let w = 0; w < set.length; w++) {
          set[w] = (set[w] & rootC[i][w] & ~provedC[i][w]) >>> 0;
          if (set[w]) any = true;
        }
        return any;
      }, set => runQuery(i, set, null, roundQuery(round)), (set) => {
        for (let w = 0; w < set.length; w++) rootC[i][w] = (rootC[i][w] & ~set[w]) >>> 0;
        const pRes = propagate(rootC, rootG, totalWork, [[i, 1, 0]]);
        if (pRes === null) capped = true;
        return pRes === true;
      }, () => startLeft - totalWork.left >= share);
    }
  }

  phaseWork('B');
  // Phase B: closure on unproven key groups G_i.
  for (let round = 0; round < 2 && totalWork.left > 0; round++) {
    for (const i of unkIndices) {
      if (totalWork.left <= 0) break;
      const startLeft = totalWork.left;
      const share = roundShare(round);
      const pending = new Uint32Array(nodes[i].Wg).fill(0xFFFFFFFF);
      closeSet(pending, (set) => {
        let any = false;
        for (let w = 0; w < set.length; w++) {
          set[w] = (set[w] & rootG[i][w] & ~provedG[i][w]) >>> 0;
          if (set[w]) any = true;
        }
        return any;
      }, set => runQuery(i, null, set, roundQuery(round)), (set) => {
        for (let w = 0; w < set.length; w++) rootG[i][w] = (rootG[i][w] & ~set[w]) >>> 0;
        const pRes = propagate(rootC, rootG, totalWork, [[i, 0, 1]]);
        if (pRes === null) capped = true;
        return pRes === true;
      }, () => startLeft - totalWork.left >= share);
    }
  }

  phaseWork('C');
  // Phase C: Union-mask closure on unproven (g, c) pairs (exact key ties & keyed pair ties!).
  // Two rounds: round 1 gives every node a fair work share so no single hard node starves others.
  if (opts.closePairs && totalWork.left > 0) {
    const covState = new Array(m);
    for (const i of unkIndices) {
      const node = nodes[i];
      if (!node.ifFlat.length || node.nC <= 1 || maskPopcount(rootG[i]) <= 1) continue;
      const nf = node.ifFlat.length;
      const useCovSkip = !opts.measure && nf <= 3;
      if (!useCovSkip) { covState[i] = { useCovSkip: false }; continue; }
      // For each flat value (or pair) store a bit per group. Both marking
      // coverage and looking for a gap then take one step per word, even
      // when a tuple covers every group. Three flat stats need all three
      // pair projections, and a witness that fits the tightest key.
      const width = node.Wg;
      const square = SPAN * SPAN;
      const gCov = new Uint32Array(width * (nf === 1 ? SPAN : nf === 2 ? square : 3 * square));
      const room = [];
      const fits = (sum, w) => {
        const words = room[sum] ??= [];
        if (words[w] !== undefined) return words[w];
        let mask = 0;
        const end = Math.min(node.nG, (w + 1) * 32);
        for (let g = w * 32; g < end; g++) {
          if (node.groups[g].minRoom >= sum) mask |= 1 << (g & 31);
        }
        words[w] = mask;
        return mask;
      };
      const covDone = Array.from({ length: node.nC }, () => new Uint32Array(node.Wg));
      const markCov = (cid, mask) => {
        const done = covDone[cid];
        const cls = node.classes[cid];
        let anyNew = false;
        for (let w = 0; w < mask.length; w++) if (mask[w] & ~done[w]) { anyNew = true; break; }
        if (!anyNew) return;
        totalWork.left -= cls.tuples.length * mask.length;
        for (let ti = 0; ti < cls.tuples.length; ti++) {
          const u = cls.tuples[ti];
          const f0 = u.fv[0], f1 = u.fv[1], f2 = u.fv[2];
          const a = width * (nf === 1 ? f0 : f0 * SPAN + f1);
          if (nf < 3) {
            for (let w = 0; w < width; w++) gCov[a + w] |= mask[w] & ~done[w] & u.ownMask[w];
            continue;
          }
          const b = width * (square + f0 * SPAN + f2);
          const c = width * (2 * square + f1 * SPAN + f2);
          for (let w = 0; w < width; w++) {
            const added = mask[w] & ~done[w] & u.ownMask[w];
            if (!added) continue;
            const word = added & fits(f0 + f1 + f2, w);
            gCov[a + w] |= word;
            gCov[b + w] |= word;
            gCov[c + w] |= word;
          }
        }
        for (let w = 0; w < mask.length; w++) done[w] |= mask[w];
      };
      for (let cid = 0; cid < node.nC; cid++) {
        if (rootC[i][cid >>> 5] & (1 << (cid & 31))) markCov(cid, supG[i][cid]);
      }
      covState[i] = { useCovSkip: true, nf, width, square, gCov, markCov };
      changedSupport[i] = new Set();
    }

    const nextCid = new Int32Array(m);
    // Classes of each node with a member left capped in round 0: round 1 asks them again wider,
    // as phases A and B do, where it would otherwise only go on from nextCid.
    const cappedCids = unkIndices.map(() => new Set());
    for (let round = 0; round < 2 && totalWork.left > 0; round++) {
      for (let ui = 0; ui < unkIndices.length; ui++) {
        const i = unkIndices[ui];
        if (totalWork.left <= 0) break;
        const st = covState[i];
        if (!st) continue;
        const node = nodes[i];
        const startLeft = totalWork.left;
        const share = roundShare(round);
        const outOfShare = () => startLeft - totalWork.left >= share;
        const pinC = new Uint32Array(node.Wc);
        const useful = new Uint32Array(node.Wg);
        const closeClass = (cid) => {
          const cls = node.classes[cid];
          pinC.fill(0);
          pinC[cid >>> 5] = 1 << (cid & 31);
          const open = (set) => {
            let any = false;
            for (let w = 0; w < set.length; w++) {
              set[w] = (set[w] & cls.ownMask[w] & rootG[i][w] & ~supG[i][cid][w] & ~deadGC[i][cid][w]) >>> 0;
              if (set[w]) any = true;
            }
            if (!any || !st.useCovSkip) return any;
            // Only groups some tuple of the class leaves uncovered are worth a query.
            const { nf, width, square, gCov } = st;
            useful.fill(0);
            totalWork.left -= cls.tuples.length * width;
            for (const u of cls.tuples) {
              const f0 = u.fv[0], f1 = u.fv[1], f2 = u.fv[2];
              const a = width * (nf === 1 ? f0 : f0 * SPAN + f1);
              if (nf < 3) {
                for (let w = 0; w < width; w++) useful[w] |= set[w] & u.ownMask[w] & ~gCov[a + w];
                continue;
              }
              const b = width * (square + f0 * SPAN + f2);
              const c = width * (2 * square + f1 * SPAN + f2);
              for (let w = 0; w < width; w++) {
                const covered = gCov[a + w] & gCov[b + w] & gCov[c + w];
                useful[w] |= set[w] & u.ownMask[w] & ~covered;
              }
            }
            set.set(useful);
            return maskNonZero(set);
          };
          const ask = (set) => {
            const res = runQuery(i, pinC, set, roundQuery(round));
            if (res === TEAM_SAT && st.useCovSkip) {
              for (const c2 of changedSupport[i]) {
                if (rootC[i][c2 >>> 5] & (1 << (c2 & 31))) st.markCov(c2, supG[i][c2]);
              }
              changedSupport[i].clear();
            }
            return res;
          };
          const refute = (set) => {
            maskOrInto(deadGC[i][cid], set);
            for (let w = 0; w < set.length; w++) cls.ownMask[w] = (cls.ownMask[w] & ~set[w]) >>> 0;
            totalWork.left -= node.nC * node.Wg;
            rebuildOwnIndex(node);
            const pRes = propagate(rootC, rootG, totalWork, [[i, 1, 1]]);
            if (pRes === null) capped = true;
            return pRes === true;
          };
          const leftCapped = round === 0 ? () => cappedCids[ui].add(cid) : null;
          return closeSet(cls.ownMask.slice(), open, ask, refute, outOfShare, leftCapped);
        };
        const resumeAt = nextCid[i];
        for (; nextCid[i] < node.nC && totalWork.left > 0; nextCid[i]++) {
          if (outOfShare()) break;
          const cid = nextCid[i];
          if (!(rootC[i][cid >>> 5] & (1 << (cid & 31)))) continue;
          if (!closeClass(cid) && outOfShare()) break;
        }
        if (round === 1) {
          for (const cid of cappedCids[ui]) {
            if (totalWork.left <= 0) break;
            if (cid >= resumeAt) continue; // closed again above
            if (!(rootC[i][cid >>> 5] & (1 << (cid & 31)))) continue;
            closeClass(cid);
          }
        }
      }
    }
  }

  phaseWork('end');
  // Exact measurement report (if requested for auditing).
  if (opts.measure) {
    report.capped = capped;
    for (let i = 0; i < m; i++) {
      const node = nodes[i];
      if (node.known) continue;
      let displayed = 0;
      let supportSpreads = 0;
      let slackSpreads = 0;
      let unknownSpreads = 0;
      // Pre-group tuples by bucket kvSig for O(1) lookup.
      const tuplesByKv = new Map();
      for (const u of node.tuples) {
        let list = tuplesByKv.get(u.kvSig);
        if (!list) tuplesByKv.set(u.kvSig, list = []);
        list.push(u);
      }
      for (const g of node.fineGroups) {
        const d = g.bucketId;
        const gKeyCount = g.keys.length;
        const cntArr = node.localCount[g.local.id];
        const dWord = d >>> 5;
        const dBit = 1 << (d & 31);
        const dAlive = (rootG[i][dWord] & dBit) !== 0;
        const dProved = (provedG[i][dWord] & dBit) !== 0;
        const uList = tuplesByKv.get(node.bucketKvSig[d]) || [];
        for (let ui = 0; ui < uList.length; ui++) {
          const u = uList[ui];
          const wCount = cntArr[u.fIdx];
          if (!wCount || !(u.ownMask[dWord] & dBit)) continue;
          const weight = gKeyCount * wCount;
          displayed += weight;
          const cid = u.classId;
          const cAlive = (rootC[i][cid >>> 5] & (1 << (cid & 31))) !== 0;
          const gcDead = (deadGC[i][cid][dWord] & dBit) !== 0;
          const gcProved = (supG[i][cid][dWord] & dBit) !== 0;
          if (!dAlive || !cAlive || gcDead) slackSpreads += weight;
          else if (gcProved || (!opts.closePairs && dProved && (provedC[i][cid >>> 5] & (1 << (cid & 31))))) supportSpreads += weight;
          else unknownSpreads += weight;
        }
      }
      report.nodes.set(node.id, { displayed, support: supportSpreads, slack: slackSpreads, unknown: unknownSpreads });
    }
    return { cuts: 0, moved: new Set(), capped, report };
  }

  // 6. Project surviving (bucket, u) support back into each unknown Pokémon's knowledge! It only
  // applies what the queries proved, so no budget stops it; its work is counted in the census.
  let totalCuts = 0;
  let projectionCost = 0;
  const moved = new Set();
  for (let i = 0; i < m; i++) {
    const node = nodes[i];
    if (node.known) continue;
    const { kn, fineGroups, ifFlatIdx, pairWords, domains, localCan } = node;
    // Quick check: did we actually prove ANY bucket dead, ANY class dead, or ANY (d, c) dead?
    let anyDead = false;
    for (let d = 0; d < node.nG && !anyDead; d++) {
      if (!(rootG[i][d >>> 5] & (1 << (d & 31)))) anyDead = true;
    }
    for (let c = 0; c < node.nC && !anyDead; c++) {
      if (!(rootC[i][c >>> 5] & (1 << (c & 31))) || maskNonZero(deadGC[i][c])) anyDead = true;
    }
    if (!anyDead) continue;

    const spent = !!kn.spent;
    const [pAB, pAC, pBC] = pairWords;
    const nf = ifFlatIdx.length;
    const flatPos = [ifFlatIdx.indexOf(0), ifFlatIdx.indexOf(1), ifFlatIdx.indexOf(2)];
    const allSupport = new Uint32Array(projectionSize);
    const expandMemo = new Map();
    const endpointGroups = [];
    const keyTiesEnabled = [true, true, true];
    const pairTiesEnabled = [true, true, true];

    // Pre-index live fIdx list per surviving bucket d.
    const liveFIdxByBucket = new Array(node.nG);
    for (let d = 0; d < node.nG; d++) {
      const dWord = d >>> 5;
      const dBit = 1 << (d & 31);
      if (!(rootG[i][dWord] & dBit)) continue;
      const allowedFIdx = [];
      projectionCost += node.nC;
      for (let cid = 0; cid < node.nC; cid++) {
        if (!(rootC[i][cid >>> 5] & (1 << (cid & 31)))) continue;
        if (deadGC[i][cid][dWord] & dBit) continue;
        const cls = node.classes[cid];
        if (!(cls.ownMask[dWord] & dBit)) continue;
        projectionCost += cls.tuples.length;
        for (let ti = 0; ti < cls.tuples.length; ti++) {
          const u = cls.tuples[ti];
          if (u.ownMask[dWord] & dBit) allowedFIdx.push(u.fIdx);
        }
      }
      if (allowedFIdx.length) {
        allowedFIdx.sort((a, b) => a - b);
        let dedupLen = 1;
        for (let k = 1; k < allowedFIdx.length; k++) if (allowedFIdx[k] !== allowedFIdx[dedupLen - 1]) allowedFIdx[dedupLen++] = allowedFIdx[k];
        allowedFIdx.length = dedupLen;
        liveFIdxByBucket[d] = allowedFIdx;
      }
    }

    for (let gi = 0; gi < fineGroups.length; gi++) {
      const g = fineGroups[gi];
      const bAllowed = liveFIdxByBucket[g.bucketId];
      if (!bAllowed) {
        endpointGroups.push({ keys: g.keys, local: g.local, support: null });
        continue;
      }
      const can = localCan[g.local.id];
      const allowed = [];
      for (let k = 0; k < bAllowed.length; k++) if (can[bAllowed[k]]) allowed.push(bAllowed[k]);
      if (!allowed.length) {
        endpointGroups.push({ keys: g.keys, local: g.local, support: null });
        continue;
      }
      const mKey = `${g.local.id}|${allowed.join(',')}`;
      let own = expandMemo.get(mKey);
      if (!own) {
        own = new Uint32Array(projectionSize);
        const allowSet = nf > 0 ? new Set(allowed) : null;
        const local = g.local;
        const atks = wordValues(local.words[0], local.words[1]);
        const spas = wordValues(local.words[2], local.words[3]);
        const speLo = local.words[4];
        const speHi = local.words[5];
        const lk = local.keyed;
        const lAB = lk?.[0] || null;
        const lAC = lk?.[1] || null;
        const lBC = lk?.[2] || null;
        const room = local.room;
        const fStride1 = nf === 3 ? SPAN : 1;
        const fStride0 = nf === 3 ? SPAN * SPAN : nf === 2 ? SPAN : 1;
        projectionCost += 1 + atks.length * spas.length * (allowSet && flatPos[2] >= 0 ? SPAN : 1);

        for (let ai = 0; ai < atks.length; ai++) {
          const a = atks[ai];
          if (a > room) break;
          const aLo = speLo & (pAC ? pAC[a][0] : -1) & (lAC ? lAC[2 * a] : -1);
          const aHi = speHi & (pAC ? pAC[a][1] : 1) & (lAC ? lAC[2 * a + 1] : 1);
          if (!(aLo | aHi)) continue;
          const pABa = pAB ? pAB[a] : null;
          for (let si = 0; si < spas.length; si++) {
            const b = spas[si];
            const ab = a + b;
            if (ab > room) break;
            if ((pABa && !bit(pABa, b)) || (lAB && !bit(lAB, b, 2 * a))) continue;
            const left = room - ab;
            const minC = spent ? left : 0;
            if (minC >= SPAN || left < minC) continue;
            let cLo = minC >= 32 ? 0 : (aLo & (pBC ? pBC[b][0] : -1) & (lBC ? lBC[2 * b] : -1)
              & (-1 << minC) & (left >= 31 ? -1 : (1 << (left + 1)) - 1)) >>> 0;
            let cHi = left < 32 ? 0 : (aHi & (pBC ? pBC[b][1] : 1) & (lBC ? lBC[2 * b + 1] : 1));
            if (!(cLo | cHi)) continue;
            if (allowSet) {
              if (flatPos[2] < 0) {
                const idx = (flatPos[0] === 0 ? a * fStride0 : flatPos[0] === 1 ? a * fStride1 : 0)
                  + (flatPos[1] === 0 ? b * fStride0 : flatPos[1] === 1 ? b * fStride1 : 0);
                if (!allowSet.has(idx)) continue;
              } else {
                const baseIdx = (flatPos[0] === 0 ? a * fStride0 : flatPos[0] === 1 ? a * fStride1 : 0)
                  + (flatPos[1] === 0 ? b * fStride0 : flatPos[1] === 1 ? b * fStride1 : 0);
                let keptLo = 0;
                let lo = cLo;
                while (lo) {
                  const lsb = lo & -lo;
                  const c = 31 - Math.clz32(lsb);
                  if (allowSet.has(baseIdx + c)) keptLo |= lsb;
                  lo ^= lsb;
                }
                cLo = keptLo >>> 0;
                if (cHi && !allowSet.has(baseIdx + 32)) cHi = 0;
                if (!(cLo | cHi)) continue;
              }
            }
            addFlatSupport(own, pairTiesEnabled, a, b, cLo, cHi);
          }
        }
        expandMemo.set(mKey, own);
      }
      projectionCost += projectionSize + allowed.length;
      for (let k = 0; k < projectionSize; k++) allSupport[k] |= own[k];
      endpointGroups.push({ keys: g.keys, local: g.local, support: own });
    }

    const endpoint = {
      kn, groups: endpointGroups, domains, pairWords,
      keyTies: keyTiesEnabled, pairTies: pairTiesEnabled, keyedPairs: true,
    };
    const projWork = { flatPairs: 0, maxFlatPairs: Infinity };
    const projection = projectionOf(endpoint, allSupport, projWork);
    projectionCost += projWork.flatPairs;
    if (!projection) continue;
    let cut = applyProjection(endpoint, projection, true);
    cut += applyKeyedPairs(endpoint, allSupport);
    if (cut) {
      tighten(kn);
      moved.add(node.id);
      totalCuts += cut;
    }
  }
  if (projectionCost) count('team consistency projection work', projectionCost);
  return { cuts: totalCuts, moved, capped, report };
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
