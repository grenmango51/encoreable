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
  BUDGET, FLAT, KEYED, KEY_DEF, KEY_DIM, KEY_HP, KEY_SPD, KEY_SUM, SPAN, aliveOf, canonicalNatureName, cloneKnowledge, containsSpread, intersectKnowledge, keyOf, narrowKeyedPair, newTie, pairName, speedOrderKey, tieWords, tighten,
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
    // Intersect only fields read by the incoming links with the partner's live flat domains.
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

function groupKeys(kn, incoming, outgoing, hasOrders, maxClasses, withCross = false, rowDomains) {
  const rowsAt = readRows(incoming, withCross, rowDomains);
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
  const tieToKey = incoming.length > 0 || keyed.length > 0 || usesPairs;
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
    const rows = rowsAt(k);
    let signature = `${local.id}|${rows.id}`;
    for (const i of keyed) signature += `|${keyFields[i][k]}`;
    let group = groups.get(signature);
    if (!group) {
      if (groups.size === maxClasses) return null;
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
    if ((work.flatPairs += nSpas) > maxFP) return false;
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
  if (++work.profiles > (work.maxProfiles ?? MAX_FLAT_PROFILES)) return undefined;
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

const spendFlat = (work, n) => (work.flatPairs += n) <= (work.maxFlatPairs ?? MAX_FLAT_PAIRS);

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

function applyProjection({ kn, groups }, { support, keyTies, pairTies }) {
  let removed = 0;
  for (const [i, stat] of FLAT.entries()) {
    const dom = kn.dom[stat];
    for (let v = 0; v < SPAN; v++) {
      if (dom[v] && !(support[2 * i + (v >>> 5)] & (1 << (v & 31)))) { dom[v] = 0; removed++; }
    }
  }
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
        const lo = own[2 * i];
        const hi = own[2 * i + 1];
        if (tie[2 * k] === lo && tie[2 * k + 1] === hi) continue;
        tie[2 * k] = lo;
        tie[2 * k + 1] = hi;
        removed++;
      }
    }
  }
  for (const [i, name] of pairNames.entries()) {
    if (!pairTies[i]) continue;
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
  const a = groupKeys(A, ba, ab, usesSpeed, Infinity, false, flatDomainsOf(B));
  const b = groupKeys(B, ab, ba, usesSpeed, Infinity, false, flatDomainsOf(A));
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
  const a = groupKeys(A, ba, ab, usesSpeed, MAX_CLASS_PAIRS, withCross);
  if (!a) return null;
  const b = groupKeys(B, ab, ba, usesSpeed, Math.floor(MAX_CLASS_PAIRS / Math.max(1, a.groups.length)), withCross);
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
 * which each pair last removed nothing.
 */
export function applyJoints(knowledge, index, orders = [], idle = new Map()) {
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
  const canUseBudget = links => links.length > 1
    && links.some(j => FLAT.includes(j.stat) || j.minimumTotals?.length)
    && new Set(links.map(j => j.stat)).size === links.length;
  for (const pair of pairs) {
    const { A, B, a, b, ab, ba } = pair;
    pair.rules = speedRules(a, A, B, orderNeighbors.get(a)?.get(b) || []);
    const damage = [...ab, ...ba];
    pair.withCross = damage.some(j => j.crossRows?.length);
    pair.withRelations = pair.withCross || damage.some(j => j.minimumTotals?.length || j.pairRows?.length);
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
  return removed;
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
