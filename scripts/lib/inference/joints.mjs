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
  BUDGET, FLAT, KEYS, KEY_DEF, KEY_DIM, KEY_HP, KEY_SPD, KEY_SUM, SPAN, aliveOf, canonicalNatureName, cloneKnowledge, containsSpread, intersectKnowledge, keyOf, narrowKeyedPair, newTie, pairName, speedOrderKey, tieWords, tighten,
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
// Class and partner-profile steps of one pair's profile search.
const MAX_PROFILE_STEPS = 16_000_000;
// The profile search spends its flat work once per class and profile, not per
// class pair, so it can afford sixteen times the class-pair search's.
const MAX_PROFILE_FLAT_PROFILES = 16 * MAX_FLAT_PROFILES;
const MAX_PROFILE_FLAT_PAIRS = 16 * MAX_FLAT_PAIRS;
// Work shared by every shared-attacker triangle of one rebuild. Across the
// corpus's spectator views, the most any needed was 14 million.
const MAX_SHARED_ATTACK_WORK = 32_000_000;
// All focal Pokémon in one sweep share this smaller work budget.
const MAX_STAR_CLASSES = 7_680_000;
const MAX_STAR_KEYS = 35_840_000;
const MAX_STAR_FLAT_WORK = 122_880_000;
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
  const locallyTied = FLAT.map((s, i) => !!kn.ties?.[s]
    || flatPairs.some((p, j) => p.includes(i) && kn.ties?.[pairNames[j]]));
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
    for (const i of totalDims) localKey += `|${keyFields[i][k]}`;
    let local = locals.get(localKey);
    if (!local) {
      local = { id: locals.size, room, words, key: k, fits: new Map() };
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
  return { kn, groups: [...groups.values()], domains, keyed, keyTies, pairTies, pairWords };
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

// A fixed Attack and Special Attack leave a mask of Speeds. Each minimum
// touching Speed and the budget give inclusive bounds on that same mask.
function visitFlat(endpoint, fit, speedLo, speedHi, work, visit) {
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
  const room = fit.room;
  const minSpeed = fit.minSpeed;
  const spent = !!endpoint.kn.spent;
  for (let ai = 0; ai < nAtks; ai++) {
    const atk = atks[ai];
    const atkLo = speedLo & (atkSpe ? atkSpe[atk][0] : -1) & (linkedAtkSpe ? linkedAtkSpe[2 * atk] : -1);
    const atkHi = speedHi & (atkSpe ? atkSpe[atk][1] : 1) & (linkedAtkSpe ? linkedAtkSpe[2 * atk + 1] : 1);
    if (!(atkLo | atkHi)) continue;
    if (isStar ? !spendStar(work, 'flat', nSpas) : (work.flatPairs += nSpas) > maxFP) return false;
    const atkSpaRow = atkSpa ? atkSpa[atk] : null;
    const linkedAtkOff = linkedAtkSpa ? 2 * atk : 0;
    const minFromAtk = minAtkSpe - atk;
    const baseMin = minSpeed > minFromAtk ? minSpeed : minFromAtk;
    const roomAtk = room - atk;
    for (let si = 0; si < nSpas; si++) {
      const spa = spas[si];
      if (atk + spa < minAtkSpa || (atkSpaRow && !bit(atkSpaRow, spa))
        || (linkedAtkSpa && !bit(linkedAtkSpa, spa, linkedAtkOff))) continue;
      const left = roomAtk - spa;
      let min = baseMin;
      const mSpa = minSpaSpe - spa;
      if (mSpa > min) min = mSpa;
      if (spent && left > min) min = left;
      if (left < min || min >= SPAN) continue;
      const lo = min >= 32 ? 0 : atkLo & (spaSpe ? spaSpe[spa][0] : -1)
        & (linkedSpaSpe ? linkedSpaSpe[2 * spa] : -1) & (-1 << min) & (left >= 31 ? -1 : (1 << (left + 1)) - 1);
      const hi = left < 32 ? 0 : atkHi & (spaSpe ? spaSpe[spa][1] : 1) & (linkedSpaSpe ? linkedSpaSpe[2 * spa + 1] : 1);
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
      });
      if (!scanned) return undefined;
    }
    fit = supportedLo | supportedHi ? { ...fit, lo: supportedLo, hi: supportedHi } : null;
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

function addMatch(matches, fit, lo, hi) {
  const words = matches.get(fit);
  if (!words) matches.set(fit, [lo, hi]);
  else {
    words[0] |= lo;
    words[1] |= hi;
  }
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
  const allSpeeds = new Map();
  // Support only grows, so a fit it once covered stays covered.
  const covered = new Set();
  let pairs = keyed && endpoint.pairTies.some(Boolean);
  const extra = pairs && { flatPairs: 0, maxFlatPairs: work.maxFlatPairs ?? MAX_FLAT_PAIRS };
  endpoint.keyedPairs = pairs;
  for (const group of endpoint.groups) {
    if (!group.matches.size && !group.flatSupport) continue;
    const own = new Uint32Array(pairs ? projectionSize : 6);
    if (group.flatSupport) {
      own.set(group.flatSupport.subarray(0, own.length));
      // A support with no pair masks leaves this group's pairs open.
      if (pairs && group.flatSupport.length < projectionSize) group.openPairs = true;
      for (let i = 0; i < group.flatSupport.length; i++) support[i] |= group.flatSupport[i];
    }
    for (const [fit, [lo, hi]] of group.matches) {
      if (pairs && supportCovers(endpoint, fit, own)) continue;
      let bySpeeds = allSpeeds.get(fit);
      if (!bySpeeds) allSpeeds.set(fit, bySpeeds = new Map());
      const speedKey = (lo >>> 0) * 2 + (hi & 1);
      let flat = bySpeeds.get(speedKey);
      if (!flat) {
        const known = ownCovers(fit, own) && (covered.has(fit) || (supportCovers(endpoint, fit, support) && covered.add(fit)));
        if (known && !pairs) continue;
        flat = flatSupport(endpoint, fit, lo, hi, known ? extra : work);
        if (!flat && !known) return null;
        if (!flat) {
          pairs = false;
          endpoint.keyedPairs = false;
          count('joint keyed pair work capped');
          continue;
        }
        bySpeeds.set(speedKey, flat);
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
  const a = groupKeys(A, ba, ab, usesSpeed, Infinity);
  const b = groupKeys(B, ab, ba, usesSpeed, Infinity);
  const speeds = compatibleSpeeds(rules, A, B, through);
  const work = {
    profiles: 0, flatPairs: 0, steps: MAX_PROFILE_STEPS,
    maxProfiles: MAX_PROFILE_FLAT_PROFILES, maxFlatPairs: MAX_PROFILE_FLAT_PAIRS,
  };
  const sideOf = endpoint => {
    const profiles = new Set();
    const types = new Map();
    for (const group of endpoint.groups) {
      profiles.add(group.rows);
      let key = group.local.id;
      for (const i of endpoint.keyed) key = key * SPAN + keyFields[i][group.keys[0]];
      let type = types.get(key);
      if (!type) types.set(key, type = { first: group, fits: new Map(), groups: [] });
      type.groups.push(group);
      group.type = type;
    }
    return { endpoint, profiles: [...profiles], types: [...types.values()] };
  };
  const sides = [sideOf(a), sideOf(b)];
  // A class type's fit under one of the partner's profiles: null when that
  // profile leaves it nothing, undefined when the work ran out.
  const fitOf = (side, type, rows) => {
    let fit = type.fits.get(rows);
    if (fit !== undefined) return fit;
    fit = keyedAllow(side.endpoint, type.first, rows) ? feasibleFlat(side.endpoint, type.first.local, rows.flat, work) : null;
    if (fit !== undefined) type.fits.set(rows, fit);
    return fit;
  };
  // offers[s]: partner profile -> own profile -> the Speeds side s's classes
  // with that profile can take against that partner profile.
  const offers = sides.map((side, s) => {
    const partner = sides[1 - s];
    const byPartner = new Map();
    for (const rows of partner.profiles) {
      const mine = new Map();
      for (const type of side.types) {
        if ((work.steps -= 1 + type.groups.length) < 0) return null;
        const fit = fitOf(side, type, rows);
        if (fit === undefined) return null;
        if (!fit) continue;
        for (const group of type.groups) {
          const words = mine.get(group.rows);
          if (words) { words[0] |= fit.lo; words[1] |= fit.hi; } else mine.set(group.rows, [fit.lo, fit.hi]);
        }
      }
      byPartner.set(rows, mine);
    }
    return byPartner;
  });
  if (!offers[0] || !offers[1]) return null;
  for (const [s, side] of sides.entries()) {
    const partner = sides[1 - s];
    const offered = offers[1 - s];
    for (const group of side.endpoint.groups) {
      if ((work.steps -= partner.profiles.length) < 0) return null;
      for (const rows of partner.profiles) {
        const theirs = offered.get(group.rows).get(rows);
        if (!theirs) continue;
        const fit = fitOf(side, group.type, rows);
        if (fit === undefined) return null;
        if (!fit) continue;
        let lo = fit.lo, hi = fit.hi;
        if (speeds && s === 0) {
          lo = 0;
          hi = 0;
          const t0 = theirs[0], t1 = theirs[1];
          for (let w = fit.lo; w; w &= w - 1) {
            const v = 31 - Math.clz32(w & -w);
            if ((speeds[2 * v] & t0) | (speeds[2 * v + 1] & t1)) lo |= 1 << v;
          }
          if (fit.hi && ((speeds[64] & t0) | (speeds[65] & t1))) hi = 1;
        } else if (speeds) {
          let reachLo = 0, reachHi = 0;
          for (let w = theirs[0]; w; w &= w - 1) {
            const v = 31 - Math.clz32(w & -w);
            reachLo |= speeds[2 * v];
            reachHi |= speeds[2 * v + 1];
          }
          if (theirs[1]) { reachLo |= speeds[64]; reachHi |= speeds[65]; }
          lo &= reachLo;
          hi &= reachHi;
        }
        if (lo | hi) addMatch(group.matches, fit, lo, hi);
      }
    }
  }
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
  for (const [fit, [lo, hi]] of fits) {
    if (!visitFlat(freeFlats, fit, lo, hi, work, (atk, spa, sl, sh) => {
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
    for (const options of arm.options.values()) {
      for (const { fits, keptLo, keptHi } of options) {
        if (!(keptLo | keptHi)) continue;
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

/** Project each star of paired damage links and speed rules onto its endpoints. */
function applyStars(neighbors, throughFor) {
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
    removed += applyStar(kn, coupling, work, proofs);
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
        && !Object.keys(A.ties || {}).length && !Object.keys(B.ties || {}).length) continue;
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
  return removed + applyStars(neighbors, sharedSpeedNeighbors(knowledge, orderNeighbors));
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
    }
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
  return intersectKnowledge(A, keys, A.dom, ties);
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
      if (sharedAttackProjection(A, B, knowledge.get(left.attacker), ...(hit ? legs : [open, ...legs]), speeds, work)) {
        tighten(A);
        moved.add(a);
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

// ------------------------------------------------------------ components

// A linked component of Pokémon, projected exactly: each Pokémon keeps the
// spreads some whole assignment of the component meets every link and Speed
// rule with. Pairs, stars and the shared attack read at most three Pokémon;
// a cycle of four or more is read only here. A Pokémon's values are its
// classes: spreads every link and rule beside it reads alike. Each link, and
// each pair's Speed rules together, is a factor reading a class through a
// small signature. The search tries one class per distinct signature toward
// the Pokémon still open, splits what is left into connected parts, and keeps
// what each part proved under the signatures that cross into it. A class it
// never reached is kept, so running out of work removes nothing.
const MAX_COMPONENT_WORK = 100_000_000;
const MAX_COMPONENT_CLASSES = 6_000_000; // per Pokémon
const MAX_COMPONENT_FLAT = 300_000_000; // flat values visited, per Pokémon
const MAX_COMPONENT_MEMO = 1_000_000;
const MAX_COMPONENT_CACHE = 64_000_000; // bytes of allowed-signature masks
const MAX_COMPONENT_INDEX = 128_000_000; // bytes of sorted class indexes
const SPAN3 = SPAN * SPAN * SPAN;
const componentCapped = Symbol('component projection work');
const keyProjections = { hp: KEY_HP, def: KEY_DEF, spd: KEY_SPD };
const keyedNames = ['hp', 'def', 'spd'];
const packFlat = (a, b, c) => (a * SPAN + b) * SPAN + c;

function componentFlatLists(kn, key, values) {
  return FLAT.map((s, i) => kn.ties?.[s] ? values[i].filter(v => bit(kn.ties[s], v, 2 * key)) : values[i]);
}

function visitComponentFlats(kn, lists, room, apply) {
  const ab = kn.ties?.[pairNames[0]], ac = kn.ties?.[pairNames[1]], bc = kn.ties?.[pairNames[2]];
  for (const a of lists[0]) {
    if (a > room) break;
    for (const b of lists[1]) {
      if (a + b > room) break;
      if (ab && !ab[a * SPAN + b]) continue;
      for (const c of lists[2]) {
        if (a + b + c > room) break;
        if (kn.spent && a + b + c !== room) continue;
        if ((ac && !ac[a * SPAN + c]) || (bc && !bc[b * SPAN + c])) continue;
        apply(a, b, c);
      }
    }
  }
}

function componentLinkFields(link, id, read) {
  if (link.attacker === id) {
    read.add(link.stat);
    for (const [other] of link.minimumTotals || []) read.add(other);
    for (const { a, b } of link.pairRows || []) { read.add(a); read.add(b); }
    for (const { other, otherOnDefender } of link.crossRows || []) if (other >= 0 && !otherOnDefender) read.add(fields[other]);
  }
  if (link.defender === id) {
    for (const { target, other, otherOnDefender } of link.crossRows || []) {
      read.add(fields[target]);
      if (other >= 0 && otherOnDefender) read.add(fields[other]);
    }
  }
}

// How the links and rules beside `id` read one of its keys and flat values.
function componentSignatures(id, links, rules) {
  const read = new Set(rules.length ? ['spe'] : []);
  for (const link of links) componentLinkFields(link, id, read);
  const flatRead = FLAT.map(s => read.has(s));
  const keyedRead = keyedNames.filter(s => read.has(s));
  const incoming = links.filter(link => link.defender === id);
  const ids = new WeakMap();
  let next = 1;
  const objectID = obj => {
    if (!obj) return 0;
    let v = ids.get(obj);
    if (v === undefined) ids.set(obj, v = next++);
    return v;
  };
  const keyCode = key => {
    const parts = keyedRead.map(s => keyProjections[s][key]);
    for (const j of incoming) {
      const row = j.byKey.get(key);
      parts.push(objectID(row));
      // A missing unary row leaves the whole link open.
      if (!row) continue;
      for (const [, totals] of j.minimumTotals || []) parts.push(totals.get(key) || 0);
      for (const { byKey } of j.pairRows || []) parts.push(objectID(byKey.get(key)));
      for (const { byKey } of j.crossRows || []) parts.push(objectID(byKey.get(key)));
    }
    return parts.join('/');
  };
  const flatCode = (a, b, c) => packFlat(flatRead[0] ? a : 0, flatRead[1] ? b : 0, flatRead[2] ? c : 0);
  return { keyCode, flatCode, flatRead };
}

// The values each field of `kn` can still take.
function componentValues(kn) {
  const values = Object.fromEntries(FLAT.map(s => [s, aliveOf(kn.dom[s])]));
  for (const [s, dim] of Object.entries(keyProjections)) {
    const alive = new Uint8Array(SPAN);
    for (let k = 0; k < KEYS; k++) if (kn.keys[k]) alive[dim[k]] = 1;
    values[s] = aliveOf(alive);
  }
  return values;
}

// A link without the rows no live value of its attacker can fail.
function componentLink(j, knowledge, values) {
  const mine = values.get(j.attacker);
  const D = knowledge.get(j.defender);
  const mask = Object.fromEntries(fields.map(s => [s, tieWords(mine[s])]));
  const byKey = new Map();
  const minimumTotals = (j.minimumTotals || []).map(([other]) => [other, new Map()]);
  const pairRows = (j.pairRows || []).map(({ a, b }) => ({ a, b, byKey: new Map() }));
  const crossRows = (j.crossRows || []).map(({ byKey: rows, ...rest }) => ({ ...rest, byKey: new Map() }));
  const unary = new Map();
  const pairCache = new Map();
  const narrowPair = (source, a, b) => {
    const table = new Uint32Array(SPAN * 2);
    let restricts = false;
    const [lo, hi] = mask[b];
    for (const v of mine[a]) {
      const x = (source[2 * v] & lo) >>> 0, y = source[2 * v + 1] & hi;
      table[2 * v] = x;
      table[2 * v + 1] = y;
      if (x !== lo || y !== hi) restricts = true;
    }
    if (!restricts) return null;
    const code = `${a}|${b}|${table.join(',')}`;
    if (!pairCache.has(code)) pairCache.set(code, table);
    return pairCache.get(code);
  };
  const [lo, hi] = mask[j.stat];
  for (const [k, row] of j.byKey) {
    if (!D.keys[k]) continue;
    const x = (row[0] & lo) >>> 0, y = row[1] & hi;
    let restricts = x !== lo || y !== hi;
    for (const [i, [other, totals]] of (j.minimumTotals || []).entries()) {
      const v = totals.get(k);
      if (v > mine[j.stat][0] + mine[other][0]) { minimumTotals[i][1].set(k, v); restricts = true; }
    }
    for (const [i, { a, b, byKey: rows }] of (j.pairRows || []).entries()) {
      const source = rows.get(k);
      const table = source && narrowPair(source, a, b);
      if (table) { pairRows[i].byKey.set(k, table); restricts = true; }
    }
    for (const [i, { byKey: rows }] of (j.crossRows || []).entries()) {
      if (rows.has(k)) { crossRows[i].byKey.set(k, rows.get(k)); restricts = true; }
    }
    if (!restricts) continue;
    const id = x + y * 2 ** 32;
    if (!unary.has(id)) unary.set(id, [x, y]);
    byKey.set(k, unary.get(id));
  }
  return {
    ...j, byKey, minimumTotals: minimumTotals.filter(([, m]) => m.size),
    pairRows: pairRows.filter(p => p.byKey.size), crossRows: crossRows.filter(p => p.byKey.size),
  };
}

// The Speed rules between two Pokémon, read for their natures, without those
// every live pair of Speeds meets.
function componentRules(a, b, A, B, orders, values) {
  const rules = speedRules(a, A, B, orders);
  const aSpe = values.get(a).spe, bSpe = values.get(b).spe;
  return rules.filter(({ forward, f, s, strict }) => {
    const fast = forward ? aSpe : bSpe, slow = forward ? bSpe : aSpe;
    const min = Math.min(...fast.map(v => f[v])), max = Math.max(...slow.map(v => s[v]));
    return strict ? !(min > max) : !(min >= max);
  }).map(rule => ({ ...rule, fast: rule.forward ? a : b, slow: rule.forward ? b : a }));
}

const rulesAllow = (rules, view) => rules.every(({ fast, slow, f, s, strict }) => {
  const x = f[view.get(fast).spe];
  const y = s[view.get(slow).spe];
  return strict ? x > y : x >= y;
});

// A Pokémon's classes: a key signature and a flat code, the spreads every
// link and rule beside it reads alike. A signature's classes are its codes,
// sorted, in one array; a class is its signature's base plus the code's rank.
function componentDomain(kn, id, links, rules) {
  const { keyCode, flatCode } = componentSignatures(id, links, rules);
  const values = FLAT.map(s => aliveOf(kn.dom[s]));
  const sigs = new Map(), profiles = new Map(), groups = new Map();
  const tieStats = FLAT.filter(s => kn.ties?.[s]);
  for (let key = 0; key < KEYS; key++) {
    if (!kn.keys[key]) continue;
    const room = BUDGET - KEY_SUM[key];
    if (room < 0) continue;
    const signature = keyCode(key);
    if (!sigs.has(signature)) sigs.set(signature, sigs.size);
    const sig = sigs.get(signature);
    const local = room + '/' + tieStats.map(s => kn.ties[s][2 * key] + '/' + kn.ties[s][2 * key + 1]).join('/');
    if (!profiles.has(local)) profiles.set(local, { index: profiles.size, key, room, codes: null, flats: null });
    const code = sig + ':' + local;
    let group = groups.get(code);
    if (!group) groups.set(code, group = { sig, profile: profiles.get(local), key, keys: [] });
    group.keys.push(key);
  }
  // Each profile's distinct flat codes, sorted, and a flat triple for each.
  const stamp = new Int32Array(SPAN3).fill(-1);
  const flatOf = new Int32Array(SPAN3);
  let visits = 0, stored = 0;
  for (const profile of profiles.values()) {
    const lists = componentFlatLists(kn, profile.key, values);
    visits += lists[0].length * lists[1].length * lists[2].length;
    if (visits > MAX_COMPONENT_FLAT) { count('component projection flat cap'); throw componentCapped; }
    const codes = [];
    visitComponentFlats(kn, lists, profile.room, (a, b, c) => {
      const code = flatCode(a, b, c);
      if (stamp[code] === profile.index) return;
      stamp[code] = profile.index;
      flatOf[code] = packFlat(a, b, c);
      codes.push(code);
    });
    if ((stored += codes.length) > 4 * MAX_COMPONENT_CLASSES) { count('component projection class cap'); throw componentCapped; }
    profile.codes = Int32Array.from(codes).sort();
    profile.flats = profile.codes.map(code => flatOf[code]);
  }
  // A signature's classes are the union of its profiles' codes.
  const bySig = Array.from({ length: sigs.size }, () => ({ groups: [], profiles: [] }));
  for (const group of groups.values()) {
    const entry = bySig[group.sig];
    entry.groups.push(group);
    if (!entry.profiles.includes(group.profile)) entry.profiles.push(group.profile);
  }
  const base = new Int32Array(sigs.size + 1);
  const sigCodes = bySig.map((entry, sig) => {
    let codes = entry.profiles[0].codes;
    if (entry.profiles.length > 1) codes = Int32Array.from(new Set(entry.profiles.flatMap(p => [...p.codes]))).sort();
    base[sig + 1] = base[sig] + codes.length;
    if (base[sig + 1] > MAX_COMPONENT_CLASSES) { count('component projection class cap'); throw componentCapped; }
    return codes;
  });
  const n = base[sigs.size];
  const keyRep = new Int32Array(n), flatRep = new Int32Array(n);
  bySig.forEach((entry, sig) => {
    const codes = sigCodes[sig];
    for (let r = 0; r < codes.length; r++) {
      // A spread of the class stands for it: every link and rule reads its
      // keys and flats alike.
      for (const group of entry.groups) {
        const at = rankOf(group.profile.codes, codes[r]);
        if (at >= 0) { keyRep[base[sig] + r] = group.key; flatRep[base[sig] + r] = group.profile.flats[at]; break; }
      }
    }
  });
  const classOf = (sig, code) => {
    const r = rankOf(sigCodes[sig], code);
    return r < 0 ? -1 : base[sig] + r;
  };
  // The class a spread of kn lies in, or -1.
  const locate = evs => {
    if (!containsSpread(kn, evs)) return -1;
    const sig = sigs.get(keyCode(keyOf(evs.hp, evs.def, evs.spd)));
    return sig === undefined ? -1 : classOf(sig, flatCode(evs.atk, evs.spa, evs.spe));
  };
  return { n, keyRep, flatRep, groups: [...groups.values()], classOf, locate, state: new Int8Array(n) };
}

function rankOf(sorted, v) {
  let lo = 0, hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < v) lo = mid + 1;
    else if (sorted[mid] > v) hi = mid - 1;
    else return mid;
  }
  return -1;
}

function componentEvs(dom, i) {
  const key = dom.keyRep[i], f = dom.flatRep[i];
  return { hp: KEY_HP[key], atk: Math.floor(f / (SPAN * SPAN)), def: KEY_DEF[key], spa: Math.floor(f / SPAN) % SPAN, spd: KEY_SPD[key], spe: f % SPAN };
}

function componentSide(dom, id, links, rules) {
  const f = componentSignatures(id, links, rules);
  const keyMemo = new Map(), primaries = new Map(), codes = new Map();
  const sigOf = new Int32Array(dom.n);
  const rep = [];
  for (let i = 0; i < dom.n; i++) {
    const key = dom.keyRep[i];
    let primary = keyMemo.get(key);
    if (primary === undefined) {
      const text = f.keyCode(key);
      primary = primaries.get(text);
      if (primary === undefined) primaries.set(text, primary = primaries.size);
      keyMemo.set(key, primary);
    }
    const flat = dom.flatRep[i];
    const code = primary * SPAN3 + f.flatCode(Math.floor(flat / (SPAN * SPAN)), Math.floor(flat / SPAN) % SPAN, flat % SPAN);
    let sig = codes.get(code);
    if (sig === undefined) { codes.set(code, sig = codes.size); rep.push(i); }
    sigOf[i] = sig;
  }
  return { sigOf, count: codes.size, rep: Int32Array.from(rep), offsets: null, order: null };
}

function indexSide(side) {
  if (side.offsets) return;
  const n = side.sigOf.length;
  const offsets = new Int32Array(side.count + 1);
  for (let i = 0; i < n; i++) offsets[side.sigOf[i] + 1]++;
  for (let s = 0; s < side.count; s++) offsets[s + 1] += offsets[s];
  const fill = offsets.slice(0, side.count);
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[fill[side.sigOf[i]]++] = i;
  side.offsets = offsets;
  side.order = order;
}

// Mark each class of the component's Pokémon 1 when some whole assignment
// uses it and -1 when none can. Throws `componentCapped` when out of work,
// leaving the classes it decided marked.
function solveComponent(ids, doms, factors, work, seed = null) {
  const n = ids.length;
  const spend = (k = 1) => { if ((work.left -= k) < 0) throw componentCapped; };
  const view = new Map();
  const holds = (factor, ea, eb) => {
    spend();
    view.clear();
    view.set(ids[factor.a], ea);
    view.set(ids[factor.b], eb);
    return factor.link ? linksAllow([factor.link], view) : rulesAllow(factor.rules, view);
  };
  const adj = Array.from({ length: n }, () => []);
  const nbr = new Int32Array(n);
  for (const f of factors) {
    adj[f.a].push({ f, s: 0, other: f.b });
    adj[f.b].push({ f, s: 1, other: f.a });
    nbr[f.a] |= 1 << f.b;
    nbr[f.b] |= 1 << f.a;
  }
  const repEvs = (f, s, sig) => (f.evs[s][sig] ||= componentEvs(doms[s ? f.b : f.a], f.sides[s].rep[sig]));
  let cacheBytes = 0;
  // Which of side s's signatures the other side's signature x allows.
  function allowed(f, s, x) {
    let got = f.cache[s].get(x);
    if (got) return got;
    if (cacheBytes > MAX_COMPONENT_CACHE) {
      for (const g of factors) { g.cache[0].clear(); g.cache[1].clear(); }
      cacheBytes = 0;
    }
    const side = f.sides[s];
    indexSide(side);
    const bits = new Uint8Array(side.count);
    let classes = 0;
    const ex = repEvs(f, 1 - s, x);
    for (let y = 0; y < side.count; y++) {
      const ey = repEvs(f, s, y);
      if (s ? holds(f, ex, ey) : holds(f, ey, ex)) { bits[y] = 1; classes += side.offsets[y + 1] - side.offsets[y]; }
    }
    got = { bits, classes };
    f.cache[s].set(x, got);
    cacheBytes += side.count + 64;
    return got;
  }
  const assign = new Int32Array(n).fill(-1);
  const partsMemo = new Map();
  function partsOf(U) {
    let got = partsMemo.get(U);
    if (got) return got;
    got = [];
    let left = U;
    while (left) {
      let comp = left & -left, frontier = comp;
      while (frontier) {
        const i = 31 - Math.clz32(frontier & -frontier);
        frontier &= frontier - 1;
        const add = nbr[i] & U & ~comp;
        comp |= add;
        frontier |= add;
      }
      got.push(comp);
      left &= ~comp;
    }
    partsMemo.set(U, got);
    return got;
  }
  const infos = new Map();
  function infoOf(C) {
    let got = infos.get(C);
    if (got) return got;
    const members = [];
    for (let i = 0; i < n; i++) if (C & (1 << i)) members.push(i);
    const boundary = [];
    factors.forEach((f, k) => {
      const inA = !!(C & (1 << f.a)), inB = !!(C & (1 << f.b));
      if (inA !== inB) boundary.push([k, inA ? 1 : 0]);
    });
    const touching = members.filter(i => nbr[i] & ~C);
    const pool = touching.length ? touching : members;
    const degree = i => adj[i].filter(({ other }) => C & (1 << other)).length;
    let choice = pool[0];
    for (const i of pool) {
      const di = degree(i), dc = degree(choice);
      if (di > dc || (di === dc && doms[i].n < doms[choice].n)) choice = i;
    }
    got = { members, boundary, choice };
    infos.set(C, got);
    return got;
  }
  const memo = new Map();
  // A part's answer depends on the rest only through the signatures of the
  // assigned ends of the factors crossing into it.
  function memoKey(C, info) {
    let key = String(C);
    for (const [k, inA] of info.boundary) {
      const f = factors[k];
      key += ',' + f.sides[inA].sigOf[assign[inA ? f.b : f.a]];
    }
    return key;
  }
  const indexes = new Map();
  let indexBytes = 0;
  // Y's classes sorted by their signatures toward open partners, then toward
  // assigned ones. skip[l][p] is the first position after p whose open
  // signatures or first l + 1 assigned ones differ.
  function patternIndex(Y, fixed, open) {
    const code = Y + ':' + fixed.map(x => x.k).join(',');
    let got = indexes.get(code);
    if (got) return got;
    const N = doms[Y].n;
    if (indexBytes > MAX_COMPONENT_INDEX) { indexes.clear(); indexBytes = 0; }
    spend(N * (2 + fixed.length));
    const openId = new Int32Array(N);
    const seen = new Map();
    for (let c = 0; c < N; c++) {
      const v = open.map(x => x.side.sigOf[c]).join(',');
      let id = seen.get(v);
      if (id === undefined) seen.set(v, id = seen.size);
      openId[c] = id;
    }
    const groups = seen.size;
    let order = new Int32Array(N);
    for (let c = 0; c < N; c++) order[c] = c;
    let spare = new Int32Array(N);
    const sortBy = (column, size) => {
      const counts = new Int32Array(size + 1);
      for (let p = 0; p < N; p++) counts[column(order[p]) + 1]++;
      for (let v = 0; v < size; v++) counts[v + 1] += counts[v];
      for (let p = 0; p < N; p++) { const c = order[p]; spare[counts[column(c)]++] = c; }
      [order, spare] = [spare, order];
    };
    for (let l = fixed.length - 1; l >= 0; l--) { const sig = fixed[l].side.sigOf; sortBy(c => sig[c], fixed[l].side.count); }
    sortBy(c => openId[c], groups);
    const starts = [];
    for (let p = 0; p < N; p++) if (!p || openId[order[p]] !== openId[order[p - 1]]) starts.push(p);
    starts.push(N);
    const skip = fixed.map(() => new Int32Array(N));
    for (let p = N - 1; p >= 0; p--) {
      let same = p + 1 < N && openId[order[p]] === openId[order[p + 1]];
      for (let l = 0; l < fixed.length; l++) {
        const sig = fixed[l].side.sigOf;
        same = same && sig[order[p]] === sig[order[p + 1]];
        skip[l][p] = same ? skip[l][p + 1] : p + 1;
      }
    }
    got = { order, starts: Int32Array.from(starts), skip };
    indexes.set(code, got);
    indexBytes += 4 * N * (2 + fixed.length);
    return got;
  }
  // One class of Y per distinct signature toward its open partners among
  // those every assigned partner allows.
  function* candidates(Y) {
    const fixed = [], open = [];
    adj[Y].forEach(({ f, s, other }, k) => {
      const x = { k, f, s, other, side: f.sides[s] };
      (assign[other] >= 0 ? fixed : open).push(x);
    });
    fixed.sort((x, y) => y.side.count - x.side.count || x.k - y.k);
    const masks = [];
    for (const x of fixed) {
      const a = allowed(x.f, x.s, x.f.sides[1 - x.s].sigOf[assign[x.other]]);
      if (!a.classes) return;
      masks.push(a);
    }
    let driver = -1;
    masks.forEach((a, l) => { if (driver < 0 || a.classes < masks[driver].classes) driver = l; });
    let openCount = 1;
    for (const x of open) openCount = Math.min(openCount * x.side.count, doms[Y].n);
    if (!fixed.length || masks[driver].classes <= 8 * openCount) {
      const seen = new Set();
      const fresh = c => {
        for (let l = 0; l < fixed.length; l++) if (l !== driver && !masks[l].bits[fixed[l].side.sigOf[c]]) return false;
        const code = open.map(x => x.side.sigOf[c]).join(',');
        if (seen.has(code)) return false;
        seen.add(code);
        return true;
      };
      if (driver >= 0) {
        const { offsets, order } = fixed[driver].side, bits = masks[driver].bits;
        for (let y = 0; y < bits.length; y++) {
          if (!bits[y]) continue;
          for (let p = offsets[y]; p < offsets[y + 1]; p++) {
            spend();
            if (fresh(order[p])) yield order[p];
          }
        }
      } else {
        for (let c = 0; c < doms[Y].n; c++) {
          spend();
          if (fresh(c)) yield c;
        }
      }
      return;
    }
    const { order, starts, skip } = patternIndex(Y, fixed, open);
    const sigs = fixed.map(x => x.side.sigOf);
    for (let g = 0; g + 1 < starts.length; g++) {
      for (let p = starts[g], end = starts[g + 1]; p < end;) {
        spend();
        const c = order[p];
        let l = 0;
        while (l < fixed.length && masks[l].bits[sigs[l][c]]) l++;
        if (l === fixed.length) { yield c; break; }
        p = skip[l][p];
      }
    }
  }
  function solveSet(U) {
    const done = [];
    for (const C of partsOf(U)) {
      if (!solvePart(C)) {
        for (const D of done) for (const i of infos.get(D).members) assign[i] = -1;
        return false;
      }
      done.push(C);
    }
    return true;
  }
  function solvePart(C) {
    spend();
    const info = infoOf(C);
    const key = memoKey(C, info);
    const hit = memo.get(key);
    if (hit !== undefined) {
      if (!hit) return false;
      info.members.forEach((i, k) => { assign[i] = hit[k]; });
      return true;
    }
    const Y = info.choice, rest = C & ~(1 << Y);
    let ok = false;
    for (const c of candidates(Y)) {
      assign[Y] = c;
      if (!rest || solveSet(rest)) { ok = true; break; }
    }
    if (memo.size >= MAX_COMPONENT_MEMO) memo.clear();
    if (ok) memo.set(key, Int32Array.from(info.members, i => assign[i]));
    else { assign[Y] = -1; memo.set(key, false); }
    return ok;
  }
  const kept = [];
  const record = () => {
    const solution = Int32Array.from(assign);
    for (let i = 0; i < n; i++) doms[i].state[solution[i]] = 1;
    kept.unshift(solution);
    if (kept.length > 8) kept.pop();
  };
  const fits = (i, u, solution) => adj[i].every(({ f, s, other }) =>
    allowed(f, s, f.sides[1 - s].sigOf[solution[other]]).bits[f.sides[s].sigOf[u]]);
  // Keep a found assignment, set i to u, and solve again only the Pokémon
  // that then conflict, then their partners too. Failing proves nothing.
  function repair(i, u, solution) {
    let U = 0;
    for (const { f, s, other } of adj[i]) {
      if (!allowed(f, s, f.sides[1 - s].sigOf[solution[other]]).bits[f.sides[s].sigOf[u]]) U |= 1 << other;
    }
    for (let r = 0; r < 2 && U; r++) {
      assign.set(solution);
      assign[i] = u;
      for (let j = 0; j < n; j++) if (U & (1 << j)) assign[j] = -1;
      if (solveSet(U)) return true;
      let grown = U;
      for (let j = 0; j < n; j++) if (U & (1 << j)) grown |= nbr[j];
      grown &= ~(1 << i);
      if (grown === U) break;
      U = grown;
    }
    return false;
  }
  const all = 2 ** n - 1;
  // A team the rebuild played is a witness when it meets every factor.
  const seeded = seed && seed.every(c => c >= 0) && factors.every(f =>
    allowed(f, 1, f.sides[0].sigOf[seed[f.a]]).bits[f.sides[1].sigOf[seed[f.b]]]);
  if (seeded) assign.set(seed);
  else {
    assign.fill(-1);
    if (!solveSet(all)) return false;
  }
  record();
  for (let i = 0; i < n; i++) {
    const dom = doms[i];
    for (let u = 0; u < dom.n; u++) {
      if (dom.state[u]) continue;
      const at = kept.findIndex(solution => fits(i, u, solution));
      if (at >= 0) {
        if (at) kept.unshift(kept.splice(at, 1)[0]);
        dom.state[u] = 1;
        continue;
      }
      if (kept.length && repair(i, u, kept[0])) { record(); continue; }
      assign.fill(-1);
      assign[i] = u;
      if (solveSet(all & ~(1 << i))) record();
      else dom.state[u] = -1;
    }
  }
  return true;
}

// Narrow kn to the classes not proved impossible, as far as its keys, flat
// domains, per-key ties and flat pair ties can say.
function keepComponentClasses(kn, dom, flatRead) {
  if (!dom.state.includes(-1)) return false;
  const keys = [];
  const flat = Object.fromEntries(FLAT.map((s, i) => [s, flatRead[i] ? new Uint8Array(SPAN) : kn.dom[s]]));
  const ties = {};
  FLAT.forEach((s, i) => { if (flatRead[i]) ties[s] = newTie(); });
  const pairs = flatPairs.map(([x, y]) => flatRead[x] && flatRead[y] ? new Uint8Array(SPAN * SPAN) : null);
  const digits = code => [Math.floor(code / (SPAN * SPAN)), Math.floor(code / SPAN) % SPAN, code % SPAN];
  for (const group of dom.groups) {
    const words = FLAT.map(() => [0, 0]);
    let any = false;
    for (const code of group.profile.codes) {
      if (dom.state[dom.classOf(group.sig, code)] === -1) continue;
      any = true;
      const v = digits(code);
      FLAT.forEach((s, i) => {
        if (!flatRead[i]) return;
        flat[s][v[i]] = 1;
        if (v[i] < 32) words[i][0] |= 1 << v[i];
        else words[i][1] = 1;
      });
      pairs.forEach((m, p) => { if (m) m[v[flatPairs[p][0]] * SPAN + v[flatPairs[p][1]]] = 1; });
    }
    if (!any) continue;
    for (const key of group.keys) {
      keys.push(key);
      FLAT.forEach((s, i) => {
        if (!flatRead[i]) return;
        ties[s][2 * key] = words[i][0] >>> 0;
        ties[s][2 * key + 1] = words[i][1];
      });
    }
  }
  pairs.forEach((m, p) => { if (m) ties[pairNames[p]] = m; });
  return intersectKnowledge(kn, keys, flat, ties);
}

/**
 * Project each linked component exactly and keep, of every Pokémon in it,
 * the spreads some whole assignment of the component allows. A Pokémon with
 * natures still open takes no part; neither do its links. Returns the ids it
 * narrowed.
 */
export function projectComponents(knowledge, joints, orders, team = null) {
  const moved = new Set();
  const usable = id => {
    const kn = knowledge.get(id);
    return kn && !kn.natures && kn.keys.includes(1) && FLAT.every(s => kn.dom[s].includes(1));
  };
  const index = indexJoints(joints).filter(j => j.attacker !== j.defender && usable(j.attacker) && usable(j.defender));
  if (!index.length) return moved;
  const values = new Map([...knowledge.keys()].filter(usable).map(id => [id, componentValues(knowledge.get(id))]));
  const links = index.map(j => componentLink(j, knowledge, values)).filter(j => j.byKey.size);
  const edges = new Map();
  const edgeOf = (a, b) => {
    const [x, y] = a < b ? [a, b] : [b, a];
    const key = `${x}|${y}`;
    if (!edges.has(key)) edges.set(key, { a: x, b: y, links: [], rules: [] });
    return edges.get(key);
  };
  for (const j of links) edgeOf(j.attacker, j.defender).links.push(j);
  const neighbors = speedNeighbors(orders);
  for (const [a, partners] of neighbors) {
    if (!values.has(a)) continue;
    for (const [b, rules] of partners) {
      if (a >= b || !values.has(b)) continue;
      const kept = componentRules(a, b, knowledge.get(a), knowledge.get(b), rules, values);
      if (kept.length) edgeOf(a, b).rules.push(...kept);
    }
  }
  const byNode = new Map();
  for (const edge of edges.values()) {
    for (const id of [edge.a, edge.b]) {
      if (!byNode.has(id)) byNode.set(id, []);
      byNode.get(id).push(edge);
    }
  }
  const seen = new Set();
  let capped = 0;
  for (const seed of byNode.keys()) {
    if (seen.has(seed)) continue;
    const ids = [seed];
    seen.add(seed);
    for (let i = 0; i < ids.length; i++) {
      for (const edge of byNode.get(ids[i])) {
        for (const id of [edge.a, edge.b]) if (!seen.has(id)) { seen.add(id); ids.push(id); }
      }
    }
    // Pairs and trees are the pair and star projections'.
    const own = [...new Set(ids.flatMap(id => byNode.get(id)))];
    if (ids.length < 3 || ids.length > 30 || own.length < ids.length) continue;
    const at = new Map(ids.map((id, i) => [id, i]));
    const work = { left: MAX_COMPONENT_WORK };
    let doms = null;
    try {
      doms = ids.map(id => {
        const mine = byNode.get(id);
        return componentDomain(knowledge.get(id), id, mine.flatMap(e => e.links), mine.flatMap(e => e.rules));
      });
      const factors = [];
      for (const edge of own) {
        const a = at.get(edge.a), b = at.get(edge.b);
        const parts = [...edge.links.map(link => ({ link, rules: [] })), ...(edge.rules.length ? [{ link: null, rules: edge.rules }] : [])];
        for (const part of parts) {
          const plinks = part.link ? [part.link] : [];
          factors.push({
            a, b, ...part,
            sides: [componentSide(doms[a], edge.a, plinks, part.rules), componentSide(doms[b], edge.b, plinks, part.rules)],
            cache: [new Map(), new Map()], evs: [[], []],
          });
        }
      }
      const seed = team && ids.map((id, i) => (team.get(id) ? doms[i].locate(team.get(id)) : -1));
      if (!solveComponent(ids, doms, factors, work, seed)) {
        // The links admit no team: nothing here can be trusted to cut.
        count('component projection empty');
        doms = null;
      } else count('component projections completed');
    } catch (error) {
      if (error !== componentCapped) throw error;
      capped++;
    } finally {
      count('component projection work', MAX_COMPONENT_WORK - Math.max(0, work.left));
    }
    // A class is removed only once a whole search proved it impossible; one
    // the work never reached stays.
    if (doms) ids.forEach((id, i) => {
      const kn = knowledge.get(id);
      if (kn.known || !doms[i]) return;
      const mine = byNode.get(id);
      const read = componentSignatures(id, mine.flatMap(e => e.links), mine.flatMap(e => e.rules)).flatRead;
      if (keepComponentClasses(kn, doms[i], read)) { tighten(kn); moved.add(id); }
    });
  }
  if (capped) count('component projection capped', capped);
  return moved;
}
