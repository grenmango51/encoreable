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
 */

import {
  BUDGET, FLAT, KEY_DEF, KEY_DIM, KEY_HP, KEY_SPD, KEY_SUM, SPAN, aliveOf, canonicalNatureName, containsSpread, keyOf, newTie, pairName, speedOrderKey, tieWords, tighten,
} from './knowledge.mjs';

const bit = (row, v, at = 0) => ((row[at + (v >>> 5)] >>> (v & 31)) & 1) === 1;

/** `joints` from an evidence pass, indexed so a team can be checked quickly. */
export function indexJoints(joints) {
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
    byKey: new Map((j.rows || []).map(([k, lo, hi]) => [k, [lo >>> 0, hi & 1]])),
    minimumTotals: j.minimumTotals?.map(([other, rows]) => [other, new Map(rows)]),
    pairRows: j.pairRows?.map(([other, rows]) => {
      const reverse = pairFieldOrder(j.stat) > pairFieldOrder(other);
      return {
        a: reverse ? other : j.stat, b: reverse ? j.stat : other,
        byKey: new Map(rows.map(([k, pairs]) => [k, pairTable(pairs, reverse)])),
      };
    }),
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
    if (j.pairRows?.some(({ a, b, byKey }) => {
      const pairs = byKey.get(key);
      return pairs && !bit(pairs, atk[b], 2 * atk[a]);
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
const MAX_CLASS_PAIRS = 200_000;
const MAX_FLAT_PROFILES = 8_192;
const MAX_FLAT_PAIRS = 600_000;
const fields = [...FLAT, 'hp', 'def', 'spd'];
const fieldIndex = Object.fromEntries(fields.map((s, i) => [s, i]));
const keyFields = [KEY_HP, KEY_DEF, KEY_SPD];
// Place a mixed pair's keyed stat first for a direct lookup of its flat mask.
const pairFieldOrder = stat => (fieldIndex[stat] + 3) % fields.length;
const flatPairs = [[0, 1], [0, 2], [1, 2]];
const pairNames = flatPairs.map(([a, b]) => pairName(FLAT[a], FLAT[b]));
const allWords = fields.flatMap(() => [0xFFFFFFFF, 1]);

function wordValues(lo, hi) {
  const values = [];
  for (; lo; lo &= lo - 1) values.push(31 - Math.clz32(lo & -lo));
  if (hi) values.push(32);
  return values;
}

function readRows(links) {
  const incoming = links.map(j => ({
    ...j, i: fieldIndex[j.stat],
    totals: (j.minimumTotals || []).map(([s, rows]) => [fieldIndex[s], rows]),
    pairs: (j.pairRows || []).map(({ a, b, byKey }) => [fieldIndex[a], fieldIndex[b], byKey]),
  }));
  const rows = new Map();
  const flatRows = new Map();
  const tableIds = new Map();
  const tableId = table => {
    if (!tableIds.has(table)) tableIds.set(table, tableIds.size);
    return tableIds.get(table);
  };
  return k => {
    let signature = '';
    for (const { byKey, totals, pairs } of incoming) {
      const row = byKey.get(k);
      signature += row ? `|${row[0]},${row[1]}` : '|4294967295,1';
      for (const [, minimums] of totals) signature += `,${(row && minimums.get(k)) || 0}`;
      for (const [, , byKey] of pairs) {
        const table = row && byKey.get(k);
        signature += `,${table ? tableId(table) : '-'}`;
      }
    }
    const cached = rows.get(signature);
    if (cached) return cached;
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
    const flatSignature = `${flatWords.map((word, i) => i % 2 ? word : word >>> 0)}|${minimums}${pairSignature}`;
    let flat = flatRows.get(flatSignature);
    if (!flat) {
      flat = { words: flatWords, minimums, mixedPairs, linkedFlats };
      flatRows.set(flatSignature, flat);
    }
    const profile = { id: rows.size, words: words.slice(6), keyedPairs, flat };
    rows.set(signature, profile);
    return profile;
  };
}

// Only incoming rows, linked key dimensions, local ties and the available
// budget can distinguish keys here. Cache flat fits separately from the
// incoming rows and from keyed values read only by a link's bit check.
function groupKeys(kn, incoming, outgoing, hasOrders, maxClasses) {
  const rowsAt = readRows(incoming);
  const fieldsUsed = new Set(outgoing.flatMap(j => [
    j.stat, ...(j.minimumTotals || []).map(([s]) => s), ...(j.pairRows || []).flatMap(({ a, b }) => [a, b]),
  ]));
  const keyed = keyFields.map((_, i) => i).filter(i => fieldsUsed.has(fields[i + 3]));
  const keyedInFlatFits = new Set(outgoing.flatMap(j => (j.minimumTotals || []).flatMap(([s]) => [j.stat, s])));
  for (const j of outgoing) {
    for (const { a, b } of j.pairRows || []) {
      if (fieldIndex[a] >= 3 && fieldIndex[b] < 3) keyedInFlatFits.add(a);
    }
  }
  const totalDims = keyed.filter(i => keyedInFlatFits.has(fields[i + 3]));
  const locallyTied = FLAT.map((s, i) => !!kn.ties?.[s]
    || flatPairs.some((p, j) => p.includes(i) && kn.ties?.[pairNames[j]]));
  const flatUsed = FLAT.map((s, i) => fieldsUsed.has(s) || locallyTied[i] || (i === 2 && hasOrders));
  const usesPairs = outgoing.some(j => j.pairRows?.length);
  const tieToKey = incoming.length > 0 || keyed.length > 0 || usesPairs;
  const keyTies = locallyTied.map((local, i) => local || (tieToKey && flatUsed[i]));
  const pairTies = flatPairs.map(([a, b]) => flatUsed[a] && flatUsed[b]);
  const pairWords = pairNames.map(name => {
    const tie = kn.ties?.[name];
    return tie && Array.from({ length: SPAN }, (_, v) => tieWords(aliveOf(tie.subarray(v * SPAN, (v + 1) * SPAN))));
  });
  const domains = FLAT.map(s => tieWords(aliveOf(kn.dom[s]))).flat();
  const flatTies = FLAT.map(s => kn.ties?.[s]);
  const hasKeyTies = flatTies.some(Boolean);
  const locals = new Map();
  const groups = new Map();
  for (let k = kn.keys.indexOf(1); k >= 0; k = kn.keys.indexOf(1, k + 1)) {
    const room = BUDGET - KEY_SUM[k];
    const rows = rowsAt(k);
    let localKey = `${room}`;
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
  if (floor.some(v => v >= SPAN)) return null;
  const words = local.words.map((word, i) => word & flat.words[i] & domains[i]);
  for (const [keyed, flatStat, table] of flat.mixedPairs || []) {
    const at = 2 * keyFields[keyed][local.key];
    words[2 * flatStat] &= table[at];
    words[2 * flatStat + 1] &= table[at + 1];
  }
  return {
    linkedFlats: flat.linkedFlats,
    atks: wordValues(words[0] & (floor[0] < 32 ? -1 << floor[0] : 0), words[1]),
    spas: wordValues(words[2] & (floor[1] < 32 ? -1 << floor[1] : 0), words[3]),
    speedLo: words[4], speedHi: words[5], minSpeed: floor[2], room: local.room, sums,
  };
}

// A fixed Attack and Special Attack leave a mask of Speeds. Each minimum
// touching Speed and the budget give inclusive bounds on that same mask.
function visitFlat(endpoint, fit, speedLo, speedHi, work, visit) {
  if (!fit || !(speedLo | speedHi)) return true;
  const [atkSpa, atkSpe, spaSpe] = endpoint.pairWords;
  const [minAtkSpa, minAtkSpe, minSpaSpe] = fit.sums;
  const [linkedAtkSpa, linkedAtkSpe, linkedSpaSpe] = fit.linkedFlats || [];
  for (const atk of fit.atks) {
    const atkLo = speedLo & (atkSpe ? atkSpe[atk][0] : -1) & (linkedAtkSpe ? linkedAtkSpe[2 * atk] : -1);
    const atkHi = speedHi & (atkSpe ? atkSpe[atk][1] : 1) & (linkedAtkSpe ? linkedAtkSpe[2 * atk + 1] : 1);
    if (!(atkLo | atkHi)) continue;
    work.flatPairs += fit.spas.length;
    if (work.flatPairs > MAX_FLAT_PAIRS) return false;
    for (const spa of fit.spas) {
      if (atk + spa < minAtkSpa || (atkSpa && !bit(atkSpa[atk], spa))
        || (linkedAtkSpa && !bit(linkedAtkSpa, spa, 2 * atk))) continue;
      const left = fit.room - atk - spa;
      const min = Math.max(fit.minSpeed, minAtkSpe - atk, minSpaSpe - spa, endpoint.kn.spent ? left : 0);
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
  if (++work.profiles > MAX_FLAT_PROFILES) return undefined;
  let fit = flatChoices(local, flat, endpoint.domains);
  if (fit) {
    let supportedLo = 0;
    let supportedHi = 0;
    const scanned = visitFlat(endpoint, fit, fit.speedLo, fit.speedHi, work, (_, __, lo, hi) => {
      supportedLo |= lo;
      supportedHi |= hi;
      return supportedLo === fit.speedLo && supportedHi === fit.speedHi;
    });
    if (!scanned) return undefined;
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

function addMatch(group, fit, lo, hi) {
  const words = group.matches.get(fit);
  if (!words) group.matches.set(fit, [lo, hi]);
  else {
    words[0] |= lo;
    words[1] |= hi;
  }
}

function matchFlats(a, b, fa, fb, speeds) {
  if (!speeds) {
    addMatch(a, fa, fa.lo, fa.hi);
    addMatch(b, fb, fb.lo, fb.hi);
    return;
  }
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
  if (aLo | aHi) {
    addMatch(a, fa, aLo, aHi);
    addMatch(b, fb, bLo, bHi);
  }
}

// Six unary words followed by three 33-row flat pair masks. Pair masks use
// the same two-word encoding as a key tie while they are being built.
const projectionSize = 6 + flatPairs.length * SPAN * 2;
const pairOffset = (i, v) => 6 + (i * SPAN + v) * 2;
function flatSupport(endpoint, fit, lo, hi, work, pairTies = endpoint.pairTies) {
  const support = new Uint32Array(pairTies.some(Boolean) ? projectionSize : 6);
  if (!visitFlat(endpoint, fit, lo, hi, work, (atk, spa, speedLo, speedHi) => {
    support[atk < 32 ? 0 : 1] |= 1 << (atk & 31);
    support[spa < 32 ? 2 : 3] |= 1 << (spa & 31);
    support[4] |= speedLo;
    support[5] |= speedHi;
    if (pairTies[0]) support[pairOffset(0, atk) + (spa >>> 5)] |= 1 << (spa & 31);
    if (pairTies[1]) {
      support[pairOffset(1, atk)] |= speedLo;
      support[pairOffset(1, atk) + 1] |= speedHi;
    }
    if (pairTies[2]) {
      support[pairOffset(2, spa)] |= speedLo;
      support[pairOffset(2, spa) + 1] |= speedHi;
    }
  })) return null;
  return support;
}

function missingWord(before, after, i) {
  return (before[i] & ~after[i]) | (before[i + 1] & ~after[i + 1]);
}

function missingPair(before, after, i) {
  for (let v = 0; v < SPAN; v++) if (missingWord(before, after, pairOffset(i, v))) return true;
  return false;
}

function projectEndpoint(endpoint, work) {
  const support = new Uint32Array(projectionSize);
  const allSpeeds = new Map();
  for (const group of endpoint.groups) {
    if (!group.matches.size) continue;
    const own = new Uint32Array(6);
    for (const [fit, [lo, hi]] of group.matches) {
      const full = lo === fit.lo && hi === fit.hi;
      let flat = full && allSpeeds.get(fit);
      if (!flat) {
        flat = flatSupport(endpoint, fit, lo, hi, work);
        if (!flat) return null;
        if (full) allSpeeds.set(fit, flat);
      }
      for (let i = 0; i < flat.length; i++) support[i] |= flat[i];
      for (let i = 0; i < own.length; i++) own[i] |= flat[i];
    }
    group.support = own;
  }

  // Materialize a tie only if it cuts a pair that the surviving keys,
  // domains, budget and previous ties would otherwise still allow.
  const keyTies = FLAT.map(() => false);
  const pairTies = flatPairs.map(() => false);
  const pairCandidates = flatPairs.map(([a, b], i) => endpoint.pairTies[i]
    && wordValues(support[2 * a], support[2 * a + 1])
      .some(v => (support[2 * b] & ~support[pairOffset(i, v)]) || (support[2 * b + 1] & ~support[pairOffset(i, v) + 1])));
  const open = { words: allWords, minimums: [] };
  const localSupport = new Map();
  for (const { local, support: own } of endpoint.groups) {
    if (!own) continue;
    const keyCandidates = endpoint.keyTies.map((enabled, i) => enabled && !keyTies[i] && missingWord(support, own, 2 * i));
    if (!keyCandidates.some(Boolean) && !pairCandidates.some((candidate, i) => candidate && !pairTies[i])) continue;
    let baseline = localSupport.get(local);
    if (!baseline) {
      const fit = flatChoices(local, open, support);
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
      if (!own) {
        kn.keys[k] = 0;
        removed++;
        continue;
      }
      for (let i = 0; i < ties.length; i++) {
        const tie = ties[i];
        if (!tie || (tie[2 * k] === own[2 * i] && tie[2 * k + 1] === own[2 * i + 1])) continue;
        tie[2 * k] = own[2 * i];
        tie[2 * k + 1] = own[2 * i + 1];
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

function applyCommonSupport(A, B, ab, ba, rules, through) {
  const usesSpeed = rules.length > 0 || !!through;
  const a = groupKeys(A, ba, ab, usesSpeed, MAX_CLASS_PAIRS);
  if (!a) return null;
  const b = groupKeys(B, ab, ba, usesSpeed, Math.floor(MAX_CLASS_PAIRS / Math.max(1, a.groups.length)));
  if (!b) return null;
  const speeds = compatibleSpeeds(rules, A, B, through);
  const work = { profiles: 0, flatPairs: 0 };
  for (const ca of a.groups) {
    for (const cb of b.groups) {
      if (!keyedAllow(a, ca, cb.rows) || !keyedAllow(b, cb, ca.rows)) continue;
      const fa = feasibleFlat(a, ca.local, cb.rows.flat, work);
      if (fa === undefined) return null;
      if (!fa) continue;
      const fb = feasibleFlat(b, cb.local, ca.rows.flat, work);
      if (fb === undefined) return null;
      if (fb) matchFlats(ca, cb, fa, fb, speeds);
    }
  }
  // Both projections are tentative until the bounded pair search finishes.
  const pa = projectEndpoint(a, work);
  if (!pa) return null;
  const pb = projectEndpoint(b, work);
  if (!pb) return null;
  return applyProjection(a, pa) + applyProjection(b, pb);
}

/**
 * Drop spreads the links say nothing completes. Returns how many keys and
 * flat values or rows it narrowed. A defender key goes when its row shares nothing
 * with the attacker's remaining values. An attacker value goes only when
 * every remaining defender key has a row and none of them allow it: a key
 * the pass did not record stays a partner, so the value stays too.
 */
export function applyJoints(knowledge, index, orders = []) {
  if (!index.length) return 0;
  const byPair = new Map();
  for (const j of index) {
    const [a, b] = j.attacker < j.defender ? [j.attacker, j.defender] : [j.defender, j.attacker];
    if (a === b) continue;
    const pair = `${a}|${b}`;
    let entry = byPair.get(pair);
    if (!entry) {
      entry = { A: knowledge.get(a), B: knowledge.get(b), a, b, ab: [], ba: [] };
      byPair.set(pair, entry);
    }
    (j.attacker === a ? entry.ab : entry.ba).push(j);
  }
  const usable = (A, B) => A?.keys && B?.keys && !A.known && !B.known && !A.natures && !B.natures;
  const pairs = [...byPair.values()].filter(({ A, B }) => usable(A, B));
  const neighbors = pairs.length ? speedNeighbors(orders) : new Map();
  const canUseBudget = links => links.length > 1
    && links.some(j => FLAT.includes(j.stat) || j.minimumTotals?.length)
    && new Set(links.map(j => j.stat)).size === links.length;
  for (const pair of pairs) {
    const { A, B, a, b, ab, ba } = pair;
    pair.rules = speedRules(a, A, B, neighbors.get(a)?.get(b) || []);
    pair.withRelations = [...ab, ...ba].some(j => j.minimumTotals?.length || j.pairRows?.length);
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
    const throughFor = sharedSpeedNeighbors(knowledge, neighbors);
    for (const { A, B, a, b, ab, ba, rules, withRelations } of pairs) {
      const through = throughFor(a, b);
      if (ab.length + ba.length === 1 && !rules.length && !through && !withRelations
        && !Object.keys(A.ties || {}).length && !Object.keys(B.ties || {}).length) continue;
      const cut = applyCommonSupport(A, B, ab, ba, rules, through);
      if (cut !== null) {
        removed += cut;
        exact = true;
      } else {
        // The budget fallback uses unary rows and minimum totals only.
        if (canUseBudget(ab)) removed += applyLinkedBudget(A, B, ab);
        if (canUseBudget(ba)) removed += applyLinkedBudget(B, A, ba);
      }
    }
    if (removed === before) break;
    for (const kn of knowledge.values()) tighten(kn);
    // The only pair already kept every spread with a common partner, so
    // neither its projections nor the budget can remove another partner.
    if (exact && pairs.length === 1 && pairs[0].ab.length + pairs[0].ba.length === index.length) break;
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
