/**
 * EV and IV domains for the main-series formats. Keep a bit for every IV
 * at each EV investment, separately for each stat. Combine equivalent
 * simulator stats only while asking about an observation. A missing table
 * means all inputs remain possible. No SP grids or usage cut are involved.
 */
import { fullEvs, packedSpread, STAT_IDS } from './knowledge.mjs';
import { battleDateOf, forcedBefore, illusionEntrances } from '../replay-source.mjs';
import { oldDamageTurn, SWITCHES_TOGETHER } from '../older-logs.mjs';
import { GIVES_ABILITY, unmaskIllusion } from '../protocol.mjs';
import { eventIVsWhenPlayed, trainingFor } from '../replay-teams.mjs';
import { count } from './census.mjs';
import { attachSpeed } from './speed.mjs';
import { EV_INPUTS, evEvidence, trainingEvidence } from './evidence.mjs';
import { couldDisguise, identName, identSide, tagsOf } from '../reconstruct.mjs';
import { createRequire } from 'module';

const { Dex, TeamValidator, Teams, toID } = createRequire(import.meta.url)('pokemon-showdown');
const allIVs = 0xffffffff;
const NATURES = Dex.natures.all().length;
const sequence = n => Array.from({ length: n }, (_, i) => i);
const statsWith = fn => Object.fromEntries(STAT_IDS.map((s, i) => [s, fn(s, i)]));
const bounds = values => values.length ? { min: values[0], max: values.at(-1), count: values.length } : null;
const bit = iv => (1 << iv) >>> 0;
const valid = (x, max) => Number.isInteger(x) && x >= 0 && x <= max;

export function evKnowledge(training, known = false) {
  return { kind: 'evs', cap: training.cap, ivCap: training.ivCap, budget: training.budget, known, pairs: {}, conditional: {} };
}

export function intersectEVs(kn, other) {
  if (other.ivClasses) {
    if (!kn.ivClasses) {
      kn.ivClasses = other.ivClasses;
      if (other.ivClassMask) kn.ivClassMask = other.ivClassMask;
      if (other.ivTransfer) kn.ivTransfer = other.ivTransfer;
      if (other.ivTransferLinks) kn.ivTransferLinks = other.ivTransferLinks;
    } else if (kn.ivClassMask === other.ivClassMask && !kn.ivTransfer && !other.ivTransfer) {
      kn.ivClasses = kn.ivClasses.filter(n => other.ivClasses.includes(n));
    }
  }
  if (other.axes) {
    // A pin and the original reading each need one complete branch.
    const axes = kn.axes || [];
    kn.axes = axes.concat(other.axes.map(a => a.branch == null ? a : { ...a, family: axes.length + (a.family || 0) }));
  }
  // A fresh pin can add a different link. Keep the existing link if
  // the two questions concern different stats or different inputs.
  if (!kn.link && other.link) kn.link = other.link;
  else if (kn.link && other.link && kn.link.stat === other.link.stat &&
      JSON.stringify(kn.link.hp) === JSON.stringify(other.link.hp) &&
      JSON.stringify(kn.link.groups) === JSON.stringify(other.link.groups)) {
    const support = kn.link.support.map((_, i) => (supportAt(kn.link, i) & supportAt(other.link, i)).toString(16));
    kn.link = { ...kn.link, support };
  }
  for (const [stat, row] of Object.entries(other.pairs)) {
    const merge = (a, b) => b.map((mask, i) => ((a?.[i] ?? allIVs) & mask) >>> 0);
    const prior = kn.conditional[stat];
    if (other.conditional[stat]) {
      kn.conditional[stat] = other.conditional[stat].map(g => ({
        natures: g.natures,
        pairs: merge(prior?.find(p => p.natures.includes(g.natures[0]))?.pairs || kn.pairs[stat], g.pairs),
      }));
      kn.pairs[stat] = row.map((_, ev) => kn.conditional[stat].reduce((mask, g) => mask | g.pairs[ev], 0) >>> 0);
    } else {
      kn.pairs[stat] = merge(kn.pairs[stat], row);
      for (const group of prior || []) group.pairs = merge(group.pairs, row);
    }
  }
}

// All tables use simulator input coordinates. A damage row defaults
// to HP. A highest-stat comparison can group several consecutive
// inputs, even when an item link reads that same input individually.
const axisAt = (support, input, width = 1) => support[Math.floor(input / width)] ?? support[0];

// A branch is a disjoint product for one HP input. All its tables
// apply together. Independent readings (e.g. after a pin) intersect.
function splitReadings(axes) {
  const families = new Map(), common = [];
  for (const a of axes) {
    if (a.branch == null) { common.push(a); continue; }
    const family = a.family || 0;
    if (!families.has(family)) families.set(family, []);
    (families.get(family)[a.branch] ||= []).push(a);
  }
  return { common, families };
}

function alternatives(axes) {
  const { common, families } = splitReadings(axes);
  let plans = [common];
  for (const choices of families.values()) plans = plans.flatMap(plan => choices.map(c => plan.concat(c)));
  return plans;
}

// A Pokémon has one nature for all six stats. Group natures only while
// they have exactly the same retained IV masks at every EV investment.
function profilesOf(kn, countingSets = false) {
  const groups = Object.values(kn.conditional)[0] || kn.axes?.[0]?.groups;
  const profiles = new Map();
  for (const name of groups?.flatMap(g => g.natures) || [null]) {
    const indices = STAT_IDS.map(s => kn.conditional[s]?.findIndex(g => g.natures.includes(name)) ?? -1);
    const key = indices.concat((kn.axes || []).map(a => a.groups.findIndex(g => g.natures.includes(name)))).join();
    if (!profiles.has(key)) {
      const row = statsWith((s, i) => kn.conditional[s]?.[indices[i]]?.pairs || kn.pairs[s]);
      const min = statsWith(s => row[s]?.findIndex(Boolean) ?? 0);
      const cost = STAT_IDS.reduce((sum, s) => sum + (min[s] < 0 ? Infinity : min[s]), 0);
      profiles.set(key, { names: [], row, min, cost });
    }
    profiles.get(key).names.push(name);
  }
  const possible = [...profiles.values()].filter(p => p.cost <= kn.budget);
  if (!kn.axes) return possible;
  // Share one actual HP input across all the hit tables, including the
  // previous reader's link. Each resulting profile is again a product of
  // independent IV masks. Forgetting the HP IV here would allow different
  // maxima for two hits on the same defender.
  const link = kn.link;
  const inputs = sequence(EV_INPUTS);
  // The IVs left at each EV by a set of inputs. Many HP inputs and natures
  // ask for the same set of the same row.
  const made = new Map();
  const within = (prior, mask) => {
    if (!made.has(prior)) made.set(prior, new Map());
    const known = made.get(prior);
    let row = known.get(mask);
    if (!row) {
      known.set(mask, row = new Uint32Array(kn.cap + 1));
      for (let ev = 0, window; ev <= kn.cap; ev++) {
        if (ev % 4 === 0) window = Number((mask >> BigInt(ev >> 2)) & 0xffffffffn);
        row[ev] = prior ? window & prior[ev] : window;
      }
    }
    return row;
  };
  const at = (table, v) => inputAt(table, 4 * Math.max(0, v - 31))[Math.min(31, v)];
  // Partition once for all tables reading the same input. A complete
  // set belongs to exactly one product, regardless of how many items,
  // rolls or groups of the winning stat explain its observations.
  const split = (products, by, axes) => {
    if (!axes.length) return products;
    const alike = new Map();
    for (const v of inputs) {
      const key = axes.map(a => axisAt(a.support, v, a.width)).join();
      if (!alike.has(key)) alike.set(key, { v, mask: 0n });
      alike.get(key).mask |= storedBit(v);
    }
    const rows = [];
    for (const row of products) for (const { v, mask } of alike.values()) {
      const next = { ...row, [by]: within(row[by], mask) };
      if (!next[by].some(Boolean)) continue;
      for (const { stat, support, width } of axes) next[stat] = within(next[stat], axisAt(support, v, width));
      rows.push(next);
    }
    return rows;
  };
  const result = [];
  for (const { names, row } of possible) {
    const axes = kn.axes.map(({ groups, ...axis }) => ({ ...axis,
      support: groups.find(g => g.natures.includes(names[0])).support.map(x => BigInt('0x' + x)) }));
    if (link) {
      const group = link.groups.find(g => g.natures.includes(names[0]));
      const bits = inputs.map(v => storedBit(at(group, v)));
      const support = inputs.map(h => {
        const mask = supportAt(link, at(link.hp, h));
        return bits.reduce((m, b, j) => mask & b ? m | storedBit(j) : m, 0n);
      });
      axes.push({ stat: link.stat, support });
    }
    let products = [row];
    for (const by of new Set(axes.map(a => a.by).filter(Boolean))) {
      products = split(products, by, axes.filter(a => a.by === by));
    }
    const hp = alternatives(axes.filter(a => !a.by));
    for (const part of products) {
      // Only profiles agreeing on all non-HP links may forget HP together.
      for (const plan of hp) {
        const group = names.slice();
        for (const rows of split([part], 'hp', plan)) {
          const min = statsWith(s => rows[s]?.findIndex(Boolean) ?? 0);
          const cost = STAT_IDS.reduce((sum, s) => sum + (min[s] < 0 ? Infinity : min[s]), 0);
          if (cost <= kn.budget) result.push({ names: group, row: rows, min, cost });
        }
      }
    }
  }
  if (!kn.ivClasses) return result;
  const classes = ivProducts(kn, result);
  const classesFor = new Map();
  const select = (row, value) => {
    if (value === allIVs) return row;
    if (!classesFor.has(row)) classesFor.set(row, new Map());
    const cache = classesFor.get(row);
    if (!cache.has(value)) cache.set(value, Uint32Array.from({ length: kn.cap + 1 },
      (_, i) => (row?.[i] ?? allIVs) & value));
    return cache.get(value);
  };
  const minima = new Map();
  const joined = [];
  for (const p of result) for (const group of classes) {
    const row = {}, min = {};
    let cost = 0;
    for (const [j, s] of STAT_IDS.entries()) {
      const kept = row[s] = select(p.row[s], group[j]);
      if (!minima.has(kept)) minima.set(kept, kept?.findIndex(Boolean) ?? 0);
      min[s] = minima.get(kept);
      cost += min[s] < 0 ? Infinity : min[s];
      if (cost > kn.budget) break;
    }
    if (cost > kn.budget) continue;
    // The set counter only needs the size of each partner mask. For
    // display use the union reachable within budget, and for a pin
    // keep the table indexed by the actual IV chosen on the other stat.
    if (!countingSets && group.partners) for (const { from, to, table } of group.partners) {
      const last = Math.min(kn.cap, kn.budget - cost + min[from]);
      let bits = 0, union = 0;
      for (let ev = min[from]; ev <= last; ev++) bits |= row[from]?.[ev] ?? allIVs;
      for (; bits; bits &= bits - 1) union |= table[31 - Math.clz32(bits & -bits)];
      row[to] = select(undefined, union >>> 0);
    }
    joined.push({ names: p.names, row, min, cost, partners: group.partners });
  }
  return joined;
}

function mergeProducts(classes) {
  for (const [j] of STAT_IDS.entries()) {
    const groups = new Map();
    for (const row of classes) {
      const key = row.with(j, 0).join(), prior = groups.get(key);
      if (prior) prior[j] = (prior[j] | row[j]) >>> 0;
      else groups.set(key, row);
    }
    classes = [...groups.values()];
  }
  return classes;
}

function ivProducts(kn, profiles) {
  // A transfer can add possibilities only to patterns the ordinary
  // sources missed. Keep a disjoint union so evSets can add it.
  const mask = kn.ivClassMask ?? 0xaaaaaaaa;
  const product = (n, allowed) => STAT_IDS.map((_, j) =>
    ((n & bit(j) ? mask : ~mask) & (allowed?.[j] ?? allIVs)) >>> 0);
  const ordinary = mergeProducts(kn.ivClasses.map(n => product(n)));
  if (!kn.ivTransfer) return ordinary;
  const rest = sequence(1 << STAT_IDS.length).filter(n => !kn.ivClasses.includes(n));
  let rows = mergeProducts(rest.map(n => product(n, kn.ivTransfer)));
  // If a stat was never constrained, every EV on it admits every
  // IV. Its partner only needs to know how many choices it has.
  // Leave overlapping links in the full product and process the
  // independent ones last, after all ordinary merges.
  const links = kn.ivTransferLinks || [];
  if (!links.length) return ordinary.concat(rows);
  const degree = STAT_IDS.map((_, k) => links.filter(([i, j]) => i === k || j === k).length);
  const free = STAT_IDS.map((s, j) => degree[j] === 1 && profiles &&
    profiles.every(p => !p.row[s] || p.row[s].every(m => m === allIVs)));
  const independent = links.filter(([i, j]) => degree[i] === 1 && degree[j] === 1 && (free[i] || free[j]));
  for (const link of links) {
    if (independent.includes(link)) continue;
    const [i, j, support] = link;
    const next = [];
    for (const row of rows) {
      // Split only where one IV permits a different set of partners.
      const groups = new Map();
      for (let bits = row[i]; bits; bits &= bits - 1) {
        const value = bits & -bits;
        const partners = (row[j] & support[31 - Math.clz32(value)]) >>> 0;
        if (partners) groups.set(partners, ((groups.get(partners) || 0) | value) >>> 0);
      }
      for (const [partners, values] of groups) next.push(row.with(i, values).with(j, partners));
    }
    rows = mergeProducts(next);
  }
  for (let [i, j, support] of independent) {
    if (!free[j]) {
      [i, j] = [j, i];
      support = sequence(32).map(v => support.reduce((mask, bits, k) =>
        bits & bit(v) ? mask | bit(k) : mask, 0) >>> 0);
    }
    const next = [];
    for (const row of rows) {
      const table = support.map(mask => (mask & row[j]) >>> 0);
      const groups = new Map();
      for (let bits = row[i]; bits; bits &= bits - 1) {
        const value = bits & -bits, partners = table[31 - Math.clz32(value)];
        if (!partners) continue;
        let size = 0;
        for (let m = partners; m; m &= m - 1) size++;
        if (!groups.has(size)) {
          const group = row.with(i, 0).with(j, partners);
          group.partners = [...row.partners || [], { from: STAT_IDS[i], to: STAT_IDS[j], table }];
          groups.set(size, group);
        }
        const group = groups.get(size);
        group[i] = (group[i] | value) >>> 0;
      }
      next.push(...groups.values());
    }
    rows = next;
  }
  return ordinary.concat(rows);
}

// A link keeps the HP maximum and one other stored stat together.
// Identical EV rows share a table of simulator results by IV. Only the
// indices and hexadecimal support masks cross the JSON boundary.
function packedInput(byPair, width) {
  const lookup = new Map(), rows = [], indices = [];
  for (let i = 0; i < byPair.length; i += width) {
    const row = Array.from(byPair.subarray(i, i + width));
    const key = row.join();
    if (!lookup.has(key)) {
      lookup.set(key, rows.length);
      rows.push(row);
    }
    indices.push(lookup.get(key));
  }
  return { rows, indices };
}

const inputAt = (table, ev) => table.rows[table.indices[ev]];
const storedBit = i => 1n << BigInt(i);
const supportAt = (link, i) => BigInt('0x' + link.support[i]);

// Find a compatible IV pair in one nature. Prefer the IVs already in
// use. With a complete set, test those exact IVs and nothing else.
function linkedIVs(kn, row, name, evs, ivs, exact) {
  const { link, ivCap } = kn;
  const { stat, groups } = link;
  const hp = evs.hp ?? 0, investment = evs[stat] ?? 0;
  const maxima = inputAt(link.hp, hp);
  const values = inputAt(groups.find(g => g.natures.includes(name)), investment);
  const hpIV = ivs?.hp ?? ivCap, otherIV = ivs?.[stat] ?? ivCap;
  const allowed = row.hp?.[hp] ?? allIVs;
  const other = row[stat]?.[investment] ?? allIVs;
  const order = iv => exact ? [iv] : [iv, ...sequence(ivCap + 1).reverse().filter(i => i !== iv)];
  for (const i of order(hpIV)) {
    if (!(allowed & bit(i))) continue;
    const support = supportAt(link, maxima[i]);
    for (const j of order(otherIV)) {
      if ((other & bit(j)) && (support & storedBit(values[j]))) return { hp: i, [stat]: j };
    }
  }
  return null;
}

// For each EV pair, keep a bit for every nature profile that has a
// common pair of IVs and can afford its other four investments. Start
// the vector count from that pair, never from two separate marginals.
function linkedDomains(kn, profiles, masks, ivs) {
  const { link, cap, ivCap, budget } = kn;
  const { stat } = link;
  const side = cap + 1;
  const pairs = new Uint32Array(side * side);
  const support = link.support.map((_, i) => supportAt(link, i));
  const other = STAT_IDS.filter(s => s !== stat && s !== 'hp');
  const indices = sequence(side);
  function inputs(table, row, bits) {
    return indices.map(ev => {
      const byIV = inputAt(table, ev), mask = row?.[ev] ?? allIVs;
      let union = 0n;
      for (let iv = 0; iv <= ivCap; iv++) if (mask & bit(iv)) union |= bits[byIV[iv]];
      return union;
    });
  }
  for (const group of link.groups) {
    const members = profiles.map((p, i) => ({ p, i })).filter(({ p }) => group.natures.includes(p.names[0]));
    if (!members.length) continue;
    const { row } = members[0].p;
    const maximum = inputs(link.hp, row.hp, support);
    const statBits = sequence(1 + Math.max(...group.rows.map(r => Math.max(...r)))).map(storedBit);
    const values = inputs(group, row[stat], statBits);
    const byCost = new Uint32Array(budget + 1);
    let cheapest = Infinity;
    for (const { p, i } of members) {
      const available = budget - p.cost + p.min.hp + p.min[stat];
      for (let cost = 0; cost <= available; cost++) byCost[cost] |= bit(i);
    }
    // Keep an IV only if a partner occurs within budget in at least
    // one profile of this group. Its IV rows are common to the group.
    const hpPartners = Array(side).fill(0n), statPartners = Array(side).fill(0n);
    for (const h of indices) {
      if (!maximum[h]) continue;
      for (const e of indices) {
        const mask = byCost[h + e];
        if (!mask || !(maximum[h] & values[e])) continue;
        pairs[h * side + e] |= mask;
        masks.hp[h] |= mask;
        masks[stat][e] |= mask;
        hpPartners[h] |= values[e];
        statPartners[e] |= maximum[h];
        cheapest = Math.min(cheapest, h + e);
      }
    }
    for (const [s, table, partners, bits] of [['hp', link.hp, hpPartners, support], [stat, group, statPartners, statBits]]) {
      for (const ev of indices) {
        if (!partners[ev]) continue;
        const byIV = inputAt(table, ev);
        const mask = row[s]?.[ev] ?? allIVs;
        for (let iv = 0; iv <= ivCap; iv++) {
          if ((mask & bit(iv)) && (bits[byIV[iv]] & partners[ev])) ivs[s] |= bit(iv);
        }
      }
    }
    // The pair is one expense for each remaining investment.
    for (const { p } of members) p.cost += cheapest - p.min.hp - p.min[stat];
  }
  return { pairs, other };
}


// An exact query selects a single cell of each table. Avoid expanding
// every nature and every possible partner IV for each trial in an audit.
function acceptsSet(kn, evs, nature, ivs) {
  const input = s => ((evs[s] ?? 0) >> 2) + (ivs[s] ?? kn.ivCap);
  const group = groups => groups.find(g => g.natures.includes(nature));
  for (const s of STAT_IDS) {
    const ev = evs[s] ?? 0, iv = ivs[s] ?? kn.ivCap;
    if (!valid(ev, kn.cap) || !valid(iv, kn.ivCap)) return false;
    const pairs = kn.conditional[s] ? group(kn.conditional[s])?.pairs : kn.pairs[s];
    if (!((pairs?.[ev] ?? allIVs) & bit(iv))) return false;
  }
  // For a fixed set, each independent reading only needs one
  // matching branch. Do not materialize their Cartesian product.
  const fits = ({ by = 'hp', width, stat, groups }) => {
    const table = group(groups)?.support;
    return table && (BigInt('0x' + axisAt(table, input(by), width)) & storedBit(input(stat)));
  };
  const { common, families } = splitReadings(kn.axes);
  if (!common.every(fits)) return false;
  for (const choices of families.values()) if (!choices.some(plan => plan.every(fits))) return false;
  if (!kn.link) return true;
  const { hp, stat, groups } = kn.link;
  const maximum = inputAt(hp, evs.hp ?? 0)[ivs.hp ?? kn.ivCap];
  const value = inputAt(group(groups), evs[stat] ?? 0)[ivs[stat] ?? kn.ivCap];
  return !!(supportAt(kn.link, maximum) & storedBit(value));
}

export function acceptsEVs(kn, evs, nature = null, ivs = null) {
  if (!evs || STAT_IDS.reduce((sum, s) => sum + (evs[s] ?? 0), 0) > kn.budget) return false;
  // A complete set belongs to exactly one class. Test it directly
  // before asking the existing tables about the exact IVs.
  if (ivs && kn.ivClasses) {
    const mask = kn.ivClassMask ?? 0xaaaaaaaa;
    const n = STAT_IDS.reduce((n, s, j) => n | ((mask >>> (ivs[s] ?? kn.ivCap) & 1) << j), 0);
    if (!kn.ivClasses.includes(n)) {
      const values = STAT_IDS.map(s => ivs[s] ?? kn.ivCap);
      if (!kn.ivTransfer?.every((m, j) => m & bit(values[j]))) return false;
      if (kn.ivTransferLinks?.some(([i, j, support]) => !(support[values[i]] & bit(values[j])))) return false;
    }
    kn = { ...kn, ivClasses: null, axes: kn.axes?.length ? kn.axes : null };
  }
  const exact = nature && ivs && kn.axes?.length ? acceptsSet(kn, evs, nature, ivs) : undefined;
  if (exact !== undefined && !globalThis.process?.env?.ENCOREABLE_VERIFY_ROWS) return exact;
  const answer = profilesOf(kn).some(({ names, row }) => {
    if (nature && names[0] && !names.includes(nature)) return false;
    const kept = STAT_IDS.every(stat => {
      const ev = evs[stat] ?? 0;
      if (!valid(ev, kn.cap)) return false;
      const ivMask = row[stat]?.[ev] ?? allIVs;
      if (!ivs) return !!ivMask;
      const iv = ivs[stat] ?? kn.ivCap;
      return valid(iv, kn.ivCap) && !!(ivMask & bit(iv));
    });
    return kept && (!kn.link || !!linkedIVs(kn, row, names[0], evs, ivs, !!ivs));
  });
  if (exact !== undefined && exact !== answer) throw new Error('VERIFY_ROWS changed exact EV membership');
  return answer;
}

// Seeds for a spread-only pin. Keep the replay witness's IVs and nature
// where possible. If a slider has moved, choose an allowed IV at the
// new investment for each stat, all under the same nature.
export function evSeeds(kn, evs, preferred, ivs) {
  const seeds = [];
  for (const { names, row, partners } of profilesOf(kn)) {
    const nature = names.includes(preferred) ? preferred : names[0] || preferred;
    const values = statsWith(s => {
      const mask = row[s]?.[evs[s] ?? 0] ?? allIVs;
      const old = ivs?.[s] ?? kn.ivCap;
      return mask & bit(old) ? old : 31 - Math.clz32(mask);
    });
    if (STAT_IDS.some(s => values[s] < 0)) continue;
    if (kn.link) {
      const pair = linkedIVs(kn, row, names[0], evs, ivs, false);
      if (!pair) continue;
      Object.assign(values, pair);
    }
    for (const { from, to, table } of partners || []) {
      const allowed = table[values[from]];
      if (!(allowed & bit(values[to]))) values[to] = 31 - Math.clz32(allowed);
    }
    const prior = kn.axes && seeds.find(seed => seed.nature === nature);
    if (!prior) seeds.push({ nature, ivs: values });
    else if (values.hp === (ivs?.hp ?? kn.ivCap)) prior.ivs = values;
  }
  return seeds.sort((a, b) => Number(b.nature === preferred) - Number(a.nature === preferred));
}

// IV classes can give the same EV vector many different witnesses.
// Only the vector counter may share a bit for equal support on all six
// stats. Keep every original row for the IV marginals, natures and sets.
function vectorSupport() {
  const ids = new Map(), keys = new Map();
  return row => {
    if (!ids.has(row)) {
      const key = row ? String.fromCharCode(...Uint8Array.from(row, Boolean)) : '';
      if (!keys.has(key)) keys.set(key, keys.size);
      ids.set(row, keys.get(key));
    }
    return ids.get(row);
  };
}

function indexVectors(profiles, limit) {
  const support = vectorSupport(), vectors = new Map();
  for (const p of profiles) {
    const key = STAT_IDS.map(s => support(p.row[s])).join();
    if (!vectors.has(key)) {
      if (vectors.size === limit) return false;
      vectors.set(key, vectors.size);
    }
    p.vector = vectors.get(key);
  }
  return true;
}

// For each value, the bit set names the profiles that can still afford
// it when the other five stats take their least expensive allowed EVs.
function evDomains(kn, counting = false, limit = Infinity) {
  const profiles = profilesOf(kn);
  if (counting && kn.ivClasses && profiles.length > ORIGIN_PROFILES && !indexVectors(profiles, limit)) return;
  const masks = statsWith(() => kn.axes ? Array(kn.cap + 1).fill(0n) : new Uint32Array(kn.cap + 1));
  const ivs = statsWith(() => 0);
  const link = !kn.axes && kn.link && linkedDomains(kn, profiles, masks, ivs);
  // When counting spreads the budget is charged later, so the end
  // of a profile's affordable range must not split equivalent masks.
  const affordable = counting && kn.axes && statsWith(() => new Uint8Array(kn.cap + 1));
  for (const s of link?.other || STAT_IDS) {
    if (kn.axes) {
      markProfiles(kn, profiles, s, masks[s], ivs, affordable?.[s]);
      continue;
    }
    for (const [i, { row, min, cost }] of profiles.entries()) {
      const last = Math.min(kn.cap, kn.budget - cost + min[s]);
      for (let ev = min[s]; ev <= last; ev++) {
        const kept = row[s]?.[ev] ?? allIVs;
        if (!kept) continue;
        masks[s][ev] |= 1 << i;
        ivs[s] |= kept;
      }
    }
  }
  const values = statsWith(s => sequence(kn.cap + 1).filter(v => (affordable || masks)[s][v]));
  return { profiles, masks, ivs, values, link };
}

// A hit can split thousands of profiles that still share a stat's
// row. Scan it once and toggle each profile only at range boundaries.
// The most generous budget on the row gives its full marginal.
function markProfiles(kn, profiles, stat, masks, ivs, affordable) {
  const size = profiles[0]?.vector === undefined ? profiles.length :
    profiles.reduce((n, p) => Math.max(n, p.vector + 1), 0);
  const width = Math.ceil(size / 32);
  if (!width) return;
  const changes = new Uint32Array((kn.cap + 1) * width);
  const rows = new Map();
  for (const [index, { row, min, cost, vector }] of profiles.entries()) {
    const i = vector ?? index;
    const mine = row[stat];
    if (!rows.has(mine)) {
      const ranges = [];
      for (let ev = min[stat]; ev <= kn.cap; ev++) {
        if (mine && !mine[ev]) continue;
        const first = ev;
        while (ev < kn.cap && (!mine || mine[ev + 1])) ev++;
        ranges.push([first, ev]);
      }
      rows.set(mine, { ranges, last: 0 });
    }
    const last = Math.min(kn.cap, kn.budget - cost + min[stat]);
    const entry = rows.get(mine);
    entry.last = Math.max(entry.last, last);
    for (const [lo, hi] of entry.ranges) {
      if (!affordable && lo > last) break;
      changes[lo * width + (i >> 5)] |= 1 << i;
      const end = affordable ? hi : Math.min(hi, last);
      if (end < kn.cap) changes[(end + 1) * width + (i >> 5)] |= 1 << i;
    }
  }
  for (const [mine, { last }] of rows) {
    for (let ev = 0; ev <= last; ev++) {
      const kept = mine?.[ev] ?? allIVs;
      if (kept && affordable) affordable[ev] = 1;
      ivs[stat] |= kept;
    }
  }
  let mask = 0n;
  for (let ev = 0; ev <= kn.cap; ev++) {
    const row = changes.subarray(ev * width, (ev + 1) * width);
    if (row.some(Boolean)) mask ^= BigInt('0x' + Array.from(row, n => n.toString(16).padStart(8, '0')).reverse().join(''));
    masks[ev] = mask;
  }
}

export function evValues(kn) {
  return evDomains(kn).values;
}

export function evReach(kn, values, current) {
  return reachableEVs(kn, values, current, evDomains(kn));
}

function reachableEVs(kn, values, current, { masks, profiles, link }) {
  const spent = STAT_IDS.reduce((sum, s) => sum + current[s], 0);
  return statsWith(s => {
    const compatible = STAT_IDS.reduce((mask, t) => t === s ? mask : mask & masks[t][current[t]], kn.axes ? storedBit(profiles.length) - 1n : bit(profiles.length) - 1);
    return values[s].filter(v => {
      if (spent - current[s] + v > kn.budget || !(compatible & masks[s][v])) return false;
      if (!link) return true;
      const hp = s === 'hp' ? v : current.hp;
      const other = s === kn.link.stat ? v : current[kn.link.stat];
      return !!(compatible & masks[s][v] & link.pairs[hp * (kn.cap + 1) + other]);
    });
  });
}

// A panel reads one fixed inference until it closes. Keep just the
// masks and profile minima that the sliders need, dropping the larger
// IV tables. Nothing is shared across panels or mutable inference passes.
export function evSliders(kn) {
  const domains = evDomains(kn);
  domains.profiles = domains.profiles.map(({ names, min }) => ({ names, min }));
  const { values } = domains;
  return {
    values,
    reach: current => reachableEVs(kn, values, current, domains),
    move: (current, stat, value) => moveIn(kn, values, current, stat, value, domains),
  };
}

/** Move a slider. Keep the closest compatible investments under one
 * nature, then pay any budget excess from the other sliders. */
export function moveEV(kn, values, current, stat, value) {
  return moveIn(kn, values, current, stat, value, evDomains(kn));
}

function moveIn(kn, values, current, stat, value, domains) {
  if (!values[stat]?.includes(value)) return null;
  const { profiles, masks, link } = domains;
  // Even the closest answer must move the requested slider and
  // free any excess from the others. The first minimum wins ties.
  const excess = STAT_IDS.reduce((sum, s) => sum + (s === stat ? value : current[s]), -kn.budget);
  const least = Math.abs(value - current[stat]) + Math.max(0, excess);
  let best = null, distance = Infinity;
  const others = (link?.other || STAT_IDS).filter(s => s !== stat);
  for (const [i, { names, min }] of profiles.entries()) {
    const profile = kn.axes ? storedBit(i) : bit(i);
    if (!(masks[stat][value] & profile)) continue;
    const allowed = statsWith(s => s === stat ? [value] : values[s].filter(v => masks[s][v] & profile));
    const nearest = (s, list) => list.reduce((a, b) =>
      Math.abs(b - current[s]) < Math.abs(a - current[s]) ? b : a);
    const start = statsWith(s => nearest(s, allowed[s]));
    const otherCost = (link?.other || STAT_IDS).reduce((sum, s) => sum + (s === stat ? value : min[s]), 0);
    // Hold each possible HP investment in turn. Its partner must
    // still give the other sliders room to meet their minimum costs.
    for (const hp of link ? allowed.hp : [start.hp]) {
      const spread = { ...start, hp };
      if (link) {
        const partner = kn.link.stat;
        const row = hp * (kn.cap + 1);
        const possible = allowed[partner].filter(v => otherCost + hp + v <= kn.budget && (link.pairs[row + v] & bit(i)));
        if (!possible.length) continue;
        spread[partner] = nearest(partner, possible);
      }
      let excess = STAT_IDS.reduce((sum, s) => sum + spread[s], -kn.budget);
      for (const other of others.slice().sort((a, b) => spread[b] - spread[a])) {
        if (excess <= 0) break;
        const next = allowed[other].findLast(x => x <= spread[other] - excess) ?? allowed[other][0];
        excess -= spread[other] - next;
        spread[other] = next;
      }
      const change = STAT_IDS.reduce((sum, s) => sum + Math.abs(spread[s] - current[s]), 0);
      if (excess <= 0 && change < distance) {
        if (current.nature) spread.nature = names.includes(current.nature) ? current.nature : names[0] || current.nature;
        if (change === least) return { spread, reach: reachableEVs(kn, values, spread, domains) };
        best = spread;
        distance = change;
      }
    }
  }
  return best && { spread: best, reach: reachableEVs(kn, values, best, domains) };
}

// Count each EV vector once, even if several natures and IVs permit it.
// A state is its remaining set of compatible profiles and total cost.
function evCount(kn, { profiles, masks, link }) {
  const empty = () => new Float64Array(kn.budget + 1);
  // Every EV of a stat added to each state. Consecutive investments
  // that leave a state the same profiles add one sliding window.
  const spend = (counts, row, reduce, last = false) => {
    const next = new Map(), classes = [];
    for (let ev = 0; ev <= kn.cap; ev++) if (!ev || row[ev] !== row[ev - 1]) classes.push(ev);
    for (const [before, ways] of counts) {
      let low = 0, high = kn.budget;
      while (low <= high && !ways[low]) low++;
      while (low <= high && !ways[high]) high--;
      if (low > high) continue;
      const compatible = j => last ? !!(before & row[j]) : before & row[j];
      for (let i = 0; i < classes.length && low + classes[i] <= kn.budget;) {
        const first = classes[i], after = compatible(first);
        do i++; while (i < classes.length && compatible(classes[i]) === after);
        if (!after) continue;
        const end = classes[i] ?? kn.cap + 1;
        const key = reduce ? reduce(after) : after;
        if (!next.has(key)) next.set(key, empty());
        const out = next.get(key);
        let sum = 0;
        const limit = Math.min(kn.budget, high + end - 1);
        for (let cost = low + first; cost <= limit; cost++) {
          sum += ways[cost - first];
          if (cost >= end) sum -= ways[cost - end];
          out[cost] += sum;
        }
      }
    }
    return next;
  };
  let counts = new Map();
  if (link) {
    for (let h = 0; h <= kn.cap; h++) {
      for (let e = 0; e <= kn.cap; e++) {
        const mask = link.pairs[h * (kn.cap + 1) + e];
        if (!mask) continue;
        if (!counts.has(mask)) counts.set(mask, empty());
        counts.get(mask)[h + e]++;
      }
    }
    for (const s of link.other) counts = spend(counts, masks[s]);
  } else if (!kn.axes || kn.ivClasses) {
    const start = empty();
    start[0] = 1;
    counts.set(kn.axes ? storedBit(profiles.length) - 1n : bit(profiles.length) - 1, start);
    // Spend the most discriminating row last. With no stats left
    // to check, any nonempty mask is equivalent to any other.
    const order = STAT_IDS.map(s => ({ row: masks[s], size: kn.ivClasses && new Set(masks[s]).size }));
    if (kn.ivClasses) order.sort((a, b) => a.size - b.size);
    for (const [i, { row }] of order.entries()) counts = spend(counts, row, null, i === order.length - 1);
  } else {
    // Fix the HP investment and spend on every stat whose hits depend
    // on that maximum. Then only the nature and non-HP links matter.
    const byHP = new Set(kn.axes.filter(a => !a.by && a.groups.some(g => g.support.length > 1)).map(a => a.stat));
    if (kn.link) byHP.add(kn.link.stat);
    // After these stats are spent, two profiles permitting the same
    // EVs on every remaining stat have identical completions. IVs can
    // differ, and are still counted separately by evSets. The profiles
    // of one HP walk already share all their remaining rows.
    const remaining = STAT_IDS.filter(s => s !== 'hp' && !byHP.has(s));
    const groups = new Map(), support = vectorSupport();
    for (let i = 0, end; i < profiles.length; i = end) {
      const { names, row } = profiles[i];
      for (end = i + 1; end < profiles.length && profiles[end].names === names; end++);
      const key = remaining.map(s => support(row[s])).join();
      const span = (storedBit(end - i) - 1n) << BigInt(i);
      groups.set(key, (groups.get(key) || 0n) | span);
    }
    const spans = [...groups.values()];
    const labels = spans.map((_, i) => storedBit(i));
    const natures = mask => spans.reduce((all, span, i) => (mask & span ? all | labels[i] : all), 0n);
    // Spend the row with the most distinct masks last. As soon as
    // that row is spent only the remaining profiles matter, so add
    // the window directly to their shared count. Materializing one
    // vector per HP and defence combination can cost tens of
    // thousands of identical continuations.
    const order = [...byHP].sort((a, b) => new Set(masks[a]).size - new Set(masks[b]).size);
    for (let first = 0, end; first <= kn.cap; first = end) {
      const mask = masks.hp[first], ways = empty();
      for (end = first; end <= kn.cap && masks.hp[end] === mask; end++) ways[end] = 1;
      if (!mask) continue;
      let states = new Map([[mask, ways]]);
      for (const [i, stat] of order.entries()) states = spend(states, masks[stat], i === order.length - 1 ? natures : null);
      for (const [left, more] of states) {
        const key = order.length ? left : natures(left), sum = counts.get(key);
        if (sum) for (let cost = 0; cost <= kn.budget; cost++) sum[cost] += more[cost];
        else counts.set(key, more);
      }
    }
    // Spend on the shared inputs first. Among profiles still possible
    // for the same investments, one which permits every remaining EV
    // of another can stand in for it. This counts EV vectors only,
    // never the IVs or natures that witness them.
    const leaders = new Set(kn.axes.map(a => a.by));
    remaining.sort((a, b) => leaders.has(b) - leaders.has(a));
    const future = remaining.map(s => masks[s].map(natures));
    const all = storedBit(spans.length) - 1n;
    const cover = future.map(row => {
      const sets = new Set(row);
      return labels.map(bit => {
        let covers = all;
        for (const mask of sets) if (mask & bit) covers &= mask;
        return covers;
      });
    });
    for (const [k, row] of future.entries()) {
      // Compare only the unspent stats. For identical sets of
      // completions keep the lowest numbered profile present.
      const same = new Map(), shadows = [];
      for (let i = labels.length - 1; i >= 0; i--) {
        const covers = cover.slice(k + 1).reduce((a, b) => a & b[i], all);
        const peers = (same.get(covers) || 0n) | labels[i];
        same.set(covers, peers);
        shadows[i] = covers & ~peers;
      }
      const cache = new Map();
      counts = spend(counts, row, mask => {
        if (k === future.length - 1) return 1n;
        if (!cache.has(mask)) {
          let kept = mask;
          for (let i = 0; i < shadows.length; i++) if (mask & shadows[i]) kept &= ~labels[i];
          cache.set(mask, kept);
        }
        return cache.get(mask);
      });
    }
  }
  let total = 0;
  for (const ways of counts.values()) for (const count of ways) total += count;
  return total;
}

/**
 * How many whole sets are left: EVs, IVs and nature together. `spreads`
 * counts an investment as long as any IVs and nature allow it, and 32 IVs
 * make up for much of what a hit says of a stat. This count does not: it is
 * what the Stat Point formats count, which have no IVs and take each nature
 * for itself.
 */
export function evSets(kn) {
  const { cap, ivCap, budget } = kn, full = { ways: new Float64Array(cap + 1).fill(ivCap + 1) };
  const kept = new Map([[undefined, full]]);
  const byCounts = kn.ivClasses && new Map();
  const waysOf = row => {
    if (!kept.has(row)) {
      const ways = Float64Array.from({ length: cap + 1 }, (_, ev) => {
        let left = 0;
        for (let mask = row[ev]; mask; mask = (mask & (mask - 1)) >>> 0) left++;
        return left;
      });
      // Disjoint parity masks can leave identical numbers of IVs at
      // every EV. Count that product once across the classes.
      const key = byCounts && String.fromCharCode(...ways);
      const entry = byCounts?.get(key) || { ways };
      byCounts?.set(key, entry);
      kept.set(row, entry);
    }
    return kept.get(row);
  };
  // The stats that do not vary between profiles of a nature are
  // added up first, and once.
  const linked = new Set([...(kn.axes || []).flatMap(a => [a.by, a.stat]), ...(kn.link ? [kn.link.stat] : [])]);
  const coupled = new Set(kn.axes?.filter(a => !a.by && a.groups.some(g => g.support.length > 1)).map(a => a.stat));
  const rank = s => kn.link?.stat === s || coupled.has(s) ? 2 : Number(linked.has(s));
  const order = STAT_IDS.filter(s => s !== 'hp').sort((a, b) => rank(a) - rank(b));
  const none = { cost: Float64Array.from({ length: budget + 1 }, (_, cost) => Number(!cost)), next: new Map() };
  const spend = (state, row) => {
    if (!state.next.has(row)) {
      const cost = new Float64Array(budget + 1);
      // Equal numbers of possible IVs on consecutive investments
      // contribute one window of prior costs. There are at most four
      // preceding stats, so their entire prefix sum fits in 53 bits.
      if (!state.prefix) {
        const sums = state.prefix = state.cost.slice();
        for (let i = 1; i <= budget; i++) sums[i] += sums[i - 1];
      }
      const sums = state.prefix;
      for (let ev = 0, end; ev <= cap; ev = end) {
        const ways = row.ways[ev];
        for (end = ev + 1; end <= cap && row.ways[end] === ways; end++);
        if (!ways) continue;
        if (end === ev + 1) {
          for (let to = ev; to <= budget; to++) cost[to] += ways * state.cost[to - ev];
        } else {
          for (let to = ev; to < end && to <= budget; to++) cost[to] += ways * sums[to - ev];
          for (let to = end; to <= budget; to++) cost[to] += ways * (sums[to - ev] - sums[to - end]);
        }
      }
      state.next.set(row, { cost, next: new Map() });
    }
    return state.next.get(row);
  };
  let sets = 0;
  for (const { names, row } of profilesOf({ ...kn, axes: kn.axes || [] }, true)) {
    const { cost } = order.reduce((state, s) => spend(state, waysOf(row[s])), none), hp = waysOf(row.hp).ways;
    let affordable = 0, ways = 0;
    // From the least room for HP to the most.
    for (let spent = budget; spent >= 0; spent--) {
      affordable += hp[budget - spent] || 0;
      ways += cost[spent] * affordable;
    }
    sets += ways * (names[0] ? names.length : NATURES);
  }
  return sets;
}

export function evSummary(kn) {
  const domains = evDomains(kn, true);
  const ivs = statsWith(s => bounds(sequence(kn.ivCap + 1).filter(iv => domains.ivs[s] & bit(iv))));
  const natures = [...new Set(domains.profiles.filter(p => p.cost <= kn.budget).flatMap(p => p.names).filter(Boolean))];
  return {
    stats: statsWith(s => bounds(domains.values[s])), ivs, spreads: evCount(kn, domains),
    ...(kn.initialStats && { initialStats: { ...kn.initialStats } }),
    ...(natures.length && { natures }),
  };
}

function lastSummary(kn, summaries) {
  const prior = summaries?.get(kn);
  if (!prior) return evSummary(kn);
  if (globalThis.process?.env?.ENCOREABLE_VERIFY_ROWS && JSON.stringify(prior) !== JSON.stringify(evSummary(kn))) {
    throw new Error('VERIFY_ROWS stale EV summary');
  }
  return prior;
}

function cut(rec, before, summaries) {
  const after = evSummary(rec.kn);
  summaries?.set(rec.kn, after);
  const narrowed = STAT_IDS.filter(s => after.stats[s]?.count !== before.stats[s]?.count);
  const initial = Object.entries(after.initialStats || {}).filter(([s, row]) =>
    row.count !== before.initialStats?.[s]?.count);
  return {
    id: rec.id, pokemon: rec.name, before: before.spreads, after: after.spreads,
    narrowed, stats: after.stats, ivs: after.ivs,
    ...(initial.length && { initialStats: Object.fromEntries(initial) }),
  };
}

/** Which EV/IV pairs give each stored stat? Ask each distinct nature
 * modifier in the Dex. Always use the actual level and starting forme. */
function inputSpace(battle, rec, stat, formes = null) {
  const { pokemon: p, kn } = rec;
  const species = formes && rec.startSpecies || p.species;
  const groups = new Map();
  for (const n of battle.dex.natures.all()) {
    const key = stat === n.plus ? '+' : stat === n.minus ? '-' : '=';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(n.name);
  }
  const sets = [];
  const values = new Map();
  const byForme = formes && new Map([species, ...formes].map(f => [f, []]));
  for (const natures of groups.values()) {
    const set = { ...p.set, nature: natures[0], evs: { ...p.set.evs }, ivs: { ...p.set.ivs } };
    const valueFor = f => (stat === 'hp' && f.maxHP) || battle.statModify(f.baseStats, set, stat);
    const byPair = new Uint16Array((kn.cap + 1) * (kn.ivCap + 1));
    // The pinned Battle.statModify reads one combined IV and EV input.
    // Use it only as a cache key. The simulator still supplies every stat,
    // and each original pair retains its own full cost and IV in byPair.
    const byInput = [];
    const verify = globalThis.process?.env?.ENCOREABLE_VERIFY_ROWS;
    let index = 0;
    for (let ev = 0; ev <= kn.cap; ev++) {
      const steps = Math.floor(ev / 4);
      set.evs[stat] = ev;
      for (let iv = 0; iv <= kn.ivCap; iv++) {
        const input = iv + steps;
        if (byInput[input] === undefined || verify) {
          set.ivs[stat] = iv;
          // Two natures can have the same stat before a change and
          // different values afterwards. Group only equal whole rows.
          const row = byForme && Array.from(byForme.keys(), valueFor);
          const key = row ? row.join() : valueFor(species);
          if (!values.has(key)) {
            values.set(key, values.size);
            if (row) {
              let j = 0;
              for (const table of byForme.values()) table.push(row[j++]);
            }
          }
          const id = values.get(key);
          if (verify && byInput[input] !== undefined && byInput[input] !== id) {
            throw new Error(`VERIFY_ROWS changed ${species.id} ${stat} at ${ev} EVs and ${iv} IVs`);
          }
          byInput[input] = id;
        }
        byPair[index++] = byInput[input];
      }
    }
    count('EV stat inputs', byInput.length);
    count('EV stat pairs', byPair.length);
    sets.push({ natures, byPair, byInput });
  }
  // A stored value alone no longer identifies the witness row if
  // several rows happened to coincide on entry.
  const group = byForme && sets.find(s => s.natures.includes(p.set.nature || 'Serious'));
  const own = group?.byPair[(p.set.evs[stat] || 0) * (kn.ivCap + 1) + (p.set.ivs[stat] ?? kn.ivCap)];
  return { values: byForme?.get(species) || [...values.keys()], sets, species, byForme, own };
}

/** Project a proved stat restriction back to all inputs. Keep the
 * nature-specific relations too, even where the EV range did not move. */
function project(rec, stat, space, alive) {
  const { kn } = rec;
  const combined = Array(kn.cap + 1).fill(0);
  const conditional = [];
  const kept = new Uint8Array(alive.length);
  for (const { natures, byPair } of space.sets) {
    const previous = kn.conditional[stat]?.find(g => g.natures.includes(natures[0]))?.pairs || kn.pairs[stat];
    const pairs = [];
    let index = 0;
    for (let ev = 0; ev <= kn.cap; ev++) {
      let mask = 0;
      const prior = previous?.[ev] ?? allIVs;
      for (let iv = 0; iv <= kn.ivCap; iv++) {
        const i = byPair[index++];
        if (alive[i] && (prior & bit(iv))) {
          mask |= bit(iv);
          kept[i] = 1;
        }
      }
      pairs.push(mask >>> 0);
      combined[ev] = (combined[ev] | mask) >>> 0;
    }
    conditional.push({ natures, pairs });
  }
  kn.pairs[stat] = combined;
  // A later hit only needs inputs still produced by a surviving
  // (nature, EV, IV) triple. Keep their original indices for links.
  space.allowed = kept;
  if (conditional.length > 1) kn.conditional[stat] = conditional;
  // An order can rule out a stored Speed without ruling out any EV
  // investment on its own. Report what Showdown read, before modifiers.
  const values = space.values.filter((_, i) => kept[i]);
  if (values.length && values.length < space.values.length) {
    (kn.initialStats ||= {})[stat] = bounds([...new Set(values)].sort((a, b) => a - b));
  }
}

// Invert Showdown's own display. For any one maximum, a percentage can
// describe more than one HP value. Keep them all, including at 100%.
export function healthDisplays(mon, exact, max) {
  const displays = new Map();
  const saved = { hp: mon.hp, maxhp: mon.maxhp };
  try {
    mon.maxhp = max;
    for (mon.hp = 1; mon.hp <= max; mon.hp++) {
      const health = mon.getHealth();
      const token = (exact ? health.secret : health.shared).split(' ')[0];
      if (!displays.has(token)) displays.set(token, []);
      displays.get(token).push(mon.hp);
    }
    return displays;
  } finally { Object.assign(mon, saved); }
}

// A named reaction has to reach the ability's TryHit callback.
// Leave it open if another callback could have announced it.
function reaction(dex, line, target) {
  const [, kind, who, detail] = line?.split('|') || [];
  if (who !== target) return;
  const effect = kind === '-start' ? detail : kind === '-immune' || kind === '-heal' ? tagsOf(line).from : '';
  if (!effect?.startsWith('ability: ')) return;
  const ability = dex.abilities.get(effect.slice(9));
  if (ability.onTryHit && !Object.keys(ability).some(k => k.startsWith('on') && k !== 'onTryHit' && k !== 'onEnd')) return ability;
}

// A hit also says an ability didn't stop it. Ask the same callback
// for both observations. In this generation the callbacks use
// baseMaxhp only for the amount offered to heal, and test only
// whether it succeeded. Try both answers. Never write to the battle,
// and leave any other hidden input undecided.
function possibleHit(ability, probe, move, type, announced) {
  if (!ability.onTryHit) return true;
  const guard = fields => new Proxy(fields, { get(obj, key) {
    if (Object.hasOwn(obj, key)) return obj[key];
    throw new Error('unknown TryHit input');
  } });
  try {
    const source = guard({ hpType: type }), attack = { ...move };
    move.onModifyMove.call(guard({}), attack, source);
    const target = guard(probe ? {
      baseMaxhp: probe.baseMaxhp,
      runEffectiveness: () => probe.runEffectiveness(attack),
      runImmunity: () => probe.runImmunity(attack),
    } : {});
    for (const healed of [0, 1]) {
      const battle = guard({ debug() {}, add() {}, heal: () => healed });
      const result = ability.onTryHit.call(battle, target, source, attack);
      if (announced ? result !== undefined : result !== null) return true;
    }
    return false;
  } catch { return true; }
}

// In Gen 3 the validator requires the IV-derived type. The attack's
// printed effectiveness can constrain it even when its power, category,
// item and the damage roll are all unknown. Read only hits on
// unchanged types and keep every type with the same Dex answer.
function readTypes({ battle, view, byIdent }) {
  const { dex } = battle;
  if (dex.gen !== 3 || !battle.ruleTable.has('obtainablemisc') || view.some(e => e.line.startsWith('|replace|'))) return;
  const possibilities = new Map(), changed = new Set();
  const acquired = new Set();
  let exchanged = false, turn = 0;
  for (const [i, { line }] of view.entries()) {
    const [, kind, who, name, target, from] = line.split('|');
    if (kind === 'turn') turn = Number(who);
    if (kind === '-transform' || kind === 'detailschange' || kind === '-formechange') break;
    if (kind === '-ability' || kind === '-endability') acquired.add(identSide(who));
    if (kind === '-activate' && GIVES_ABILITY.test(name)) exchanged = true;
    // A changed type or waived immunity spoils the original target
    // types on that side only. A volatile could pass to a teammate.
    // The user's own type does not determine the move's IV-derived type.
    if (kind === '-start' && (/^type(?:add|change)\b/.test(name) ||
      dex.conditions.get(name.replace(/^move: /, '')).onNegateImmunity)) changed.add(identSide(who));
    // Showdown runs ModifyMove on the acting Pokémon even when
    // another move called this one from a teammate's move pool.
    if (kind !== 'move' || !target || from && !from.startsWith('[from] move: ')) continue;
    const move = dex.moves.get(name);
    if (!/\.hpType\b/.test(String(move.onModifyMove))) continue;
    const named = id => byIdent.get(`${identSide(id)}:${identName(id)}`);
    const user = named(who), foe = named(target);
    if (!user || user.kn.known || !foe || user === foe) continue;
    const next = view[i + 1]?.line;
    // Gen 3 announces effectiveness before the critical hit or
    // Substitute result, even if the target loses no HP itself.
    const hit = next?.startsWith('|-damage|' + target + '|') && !next.includes('|[from]') ||
      next === '|-crit|' + target || next === `|-activate|${target}|Substitute|[damage]` ||
      next === `|-end|${target}|Substitute`;
    const effect = next === '|-supereffective|' + target ? 1 : next === '|-resisted|' + target ? -1 : hit ? 0 : null;
    // A bare immunity is Showdown's runImmunity result here. TryHit
    // callbacks that print an immunity name the ability on that line.
    const immune = next === '|-immune|' + target;
    const reacts = effect === null && !immune && reaction(dex, next, target);
    if (!reacts && (changed.has(identSide(target)) || effect === null && !immune)) continue;
    const { types } = foe.startSpecies;
    const all = possibilities.get(user)?.rows || sequence(1 << STAT_IDS.length).map(n => {
      // The type input is the parity of each IV. Ask Showdown for
      // the type of each class, including every way to get one type.
      const ivs = statsWith((s, j) => n >> j & 1);
      return { n, type: dex.getHiddenPower(ivs).type };
    });
    // Before any possible ability change, use only abilities of the
    // original species. Give the probe its own field so an inherited
    // setter cannot write through to the live Pokémon.
    const probe = Object.create(foe.pokemon, { ability: { writable: true } }), possible = new Map();
    const original = battle.ruleTable.has('obtainableabilities') && !exchanged && !acquired.has(identSide(target));
    const abilities = reacts ? [reacts] : original ? Object.values(foe.startSpecies.abilities).map(a => dex.abilities.get(a)) :
      dex.abilities.all().filter(a => a.gen <= dex.gen && !a.isNonstandard);
    for (const { type } of all) if (!possible.has(type)) {
      const matches = reacts || immune || Math.sign(dex.getEffectiveness(type, types)) === effect;
      possible.set(type, matches && abilities.some(ability => {
        probe.ability = ability.id;
        if (!reacts && probe.runImmunity({ ...move, type }) !== !immune) return false;
        return immune || possibleHit(ability, changed.has(identSide(target)) ? null : probe, move, type, !!reacts);
      }));
    }
    const rows = all.filter(row => possible.get(row.type));
    possibilities.set(user, { rows, turn, name });
  }
  return possibilities;
}

function applyTypes(possibilities, events, summaries) {
  for (const [rec, { rows, turn, name }] of possibilities) {
    if (!rows.length || rows.length === (1 << STAT_IDS.length)) continue;
    const { kn } = rec, before = lastSummary(kn, summaries);
    kn.ivClasses = rows.map(r => r.n);
    kn.axes ||= [];
    events.push({ turn, what: `${rec.name}'s ${name} typing`, cuts: [cut(rec, before, summaries)] });
  }
}

// A percentage, exact fraction or pixel bar is evidence only when the
// simulator can print that token. Do not assign a display to a guessed
// identity, or assume the initial maximum after an unresolved forme change.
function readHP({ view, recs, byIdent, hpLine, events }, spaceOf, displaysFor) {
  const displays = new Map();
  const changed = new Set();
  let turn = 0;
  for (const { line } of view) {
    const p = line.split('|');
    if (p[1] === 'turn') turn = Number(p[2]);
    const rec = byIdent.get(`${identSide(p[2])}:${identName(p[2])}`);
    if (!rec || rec.kn.known) continue;
    if (['detailschange', '-formechange', '-transform'].includes(p[1])) changed.add(rec);
    if (changed.has(rec)) continue;
    const hp = hpLine(line);
    if (!hp?.token?.includes('/')) continue;
    if (!displays.has(rec)) displays.set(rec, new Map());
    const seen = displays.get(rec);
    if (!seen.has(hp.token)) seen.set(hp.token, turn);
  }
  for (const rec of recs) {
    const seen = displays.get(rec);
    if (!seen?.size) continue;
    const space = spaceOf(rec, 'hp');
    const alive = new Uint8Array(space.values.length).fill(1);
    for (const [token, at] of seen) {
      let moved = false;
      for (const [i, max] of space.values.entries()) {
        if (alive[i] && !displaysFor(rec, max).has(token)) { alive[i] = 0; moved = true; }
      }
      if (!moved) continue;
      const before = evSummary(rec.kn);
      project(rec, 'hp', space, alive);
      events.push({ turn: at, what: `${rec.name}'s HP display`, shown: token, cuts: [cut(rec, before)] });
    }
  }
}

// When proposing a new spread, keep the faces that supported it
// through the earlier displays. These paths only order private trials.
// Keep no back pointers for the actual evidence reading.
function supportingRolls(trail, max, k) {
  const rolls = [];
  let hp;
  const bit = storedBit(k);
  for (let link = trail; link; link = link.prior) {
    const step = link.steps.get(max)?.find(step =>
      (hp === undefined || hp === step.last) && (step.mask & bit));
    if (!step) break;
    if (link.roll) {
      const face = link.roll.rows[k]?.indexOf(step.first - step.last);
      if (face >= 0) rolls.push([link.roll.at, face]);
    }
    hp = link.adjacent ? step.first : undefined;
  }
  return rolls;
}

// Two different stored stats can reach the same printed HP through
// incompatible exact HP values. Split the earlier stat by the set of
// later values with which it shares an endpoint. Only add a family
// when some maximum really needs the distinction, and at most one
// per holder to bound its cross product with the held item reading.
function atEndpoint(maximum, first, second, paths, prior) {
  return jointInputs(maximum, first, second, prior, j => {
    const pairs = [...paths[j].values()].flatMap(choices => [...choices]);
    return i => {
      const bit = storedBit(i);
      let mask = 0n;
      for (const [earlier, later] of pairs) if (earlier & bit) mask |= later;
      return mask;
    };
  });
}

function jointInputs(maximum, first, second, prior, partners) {
  // A later pair of hits can compare the same two stats in reverse.
  // Intersect at the same maximum before grouping, so repeated hits
  // never create a second family of branches.
  const left = prior?.axes[1].space === first.space ? 1 : 0;
  if (prior && (prior.maximum !== maximum || prior.axes[left].space !== first.space ||
      prior.axes[1 - left].space !== second.space)) return prior;
  let width = 0;
  const products = [];
  for (let j = 0; j < maximum.values.length; j++) {
    const groups = new Map(), match = partners(j);
    for (let i = 0; i < first.space.values.length; i++) {
      const bit = storedBit(i);
      let mask = match(i);
      if (mask && prior) {
        let support = 0n;
        for (const row of prior.products[j]) if (row[left] & bit) support |= row[1 - left];
        mask &= support;
      }
      if (mask) groups.set(mask, (groups.get(mask) || 0n) | bit);
    }
    if (groups.size > 8) return prior;
    width = Math.max(width, groups.size);
    products.push(Array.from(groups, ([right, left]) => [left, right]));
  }
  if (width > 1 || prior && width) return { maximum, axes: [first, second], products, width };
  return prior;
}

function rememberLoss(ends, hp, loss, bit) {
  if (!ends.has(hp)) ends.set(hp, new Map());
  const from = ends.get(hp);
  from.set(loss, (from.get(loss) || 0n) | bit);
}

// Each compatible HP value remembers which values of one stored
// stat could reach it. A later hit on the same stat must follow one
// of those paths, even with a recovery or other observed callback in
// between. Keep only the union at the maximum after a gap, and match
// exact endpoints when a different input follows immediately.
function healthPath(chains, rec, maximum, previous, at, input, roll, maxima = maximum.values) {
  const prior = chains.get(rec);
  // A callback between hits can carry each earlier loss to a new
  // exact HP. Publish the new endpoints only with its completed path.
  const pair = !input && rec.lastPair;
  const ends = pair && pair.line === previous && pair.link.maximum === maximum ? new Map() : null;
  const same = !input || prior?.axis?.space === input.space;
  const axis = input || prior?.axis;
  const next = new Map(), union = new Map();
  const alive = new Uint8Array(maximum.values.length);
  let supported = 0n;
  const adjacent = prior && prior.at === previous;
  // A change of input drops the forward stat mask. The exact starting
  // HP can still tell which values of the earlier stat got this far.
  const earlier = adjacent && !same && prior.axis && rec.links?.get(prior.axis.stat);
  const reached = earlier && earlier.maximum === maximum && earlier.axis.space === prior.axis.space ?
    maximum.values.map(() => 0n) : null;
  // Keep the two masks together through the exact intermediate HP.
  // A pair that works at each transition separately may still need
  // two different values for the same point in the history.
  const partner = !roll && adjacent && prior.maximum === maximum && (reached ? prior.axis : same && prior.partner);
  const extend = partner && prior.pairs && (same || prior.partner.space === axis.space);
  let pairs = partner && maximum.values.map(() => new Map());
  const trail = roll || (same && prior?.trail) ?
    { roll, adjacent, prior: same ? prior?.trail : null, steps: new Map() } : null;
  const remember = () => chains.set(rec, { at, next, union, axis, trail, maximum, partner: pairs && partner, pairs });
  return {
    remember,
    proposal: () => ({ axis, maximum, support: union, trail }),
    starts(max, displays, token) {
      return adjacent ? prior.next.get(max)?.keys() : displays.get(token);
    },
    keep(i, first, last, mask = -1n) {
      const max = maximum.values[i];
      if (same && prior) mask &= (adjacent ? prior.next.get(max)?.get(first) : prior.union.get(max)) ?? 0n;
      if (!mask) return;
      if (ends) {
        const bit = storedBit(i);
        for (const [loss, bits] of pair.ends.get(first) || []) {
          if (bits & bit) rememberLoss(ends, last, loss, bit);
        }
      }
      if (reached) reached[i] |= prior.next.get(max)?.get(first) ?? -1n;
      if (pairs) {
        if (!pairs[i].has(last)) pairs[i].set(last, new Map());
        const out = pairs[i].get(last);
        const add = (a, b) => { if (b) out.set(a, (out.get(a) || 0n) | b); };
        if (extend) {
          const from = prior.pairs[i].get(first);
          if (!from) pairs = null;
          else for (const [a, b] of from) {
            if (same) add(a, b & mask);
            else add(b, a & mask);
          }
        } else add(prior.next.get(max)?.get(first) ?? -1n, mask);
        // Abandon only this joint reading if the paths fan out.
        if (out.size > 32) pairs = null;
      }
      if (trail) {
        if (!trail.steps.has(max)) trail.steps.set(max, []);
        trail.steps.get(max).push({ first, last, mask });
      }
      if (!next.has(max)) next.set(max, new Map());
      const exits = next.get(max);
      exits.set(last, (exits.get(last) || 0n) | mask);
      union.set(max, (union.get(max) || 0n) | mask);
      alive[i] = 1;
      supported |= mask;
      return mask;
    },
    apply() {
      const { hp } = rec.pokemon;
      const maxhp = maximum.values[maxima.indexOf(rec.pokemon.maxhp)];
      const control = next.get(maxhp)?.get(hp);
      if (!control || axis && !(control & storedBit(axis.own))) return false;
      if (reached && (reached[maximum.values.indexOf(maxhp)] & storedBit(prior.axis.own))) {
        earlier.support = earlier.support.map((mask, j) => mask & reached[j]);
      }
      if (pairs) {
        const here = pairs[maximum.values.indexOf(maxhp)].get(hp);
        if (!here || ![...here].some(([a, b]) => (a & storedBit(partner.own)) && (b & storedBit(axis.own)))) pairs = null;
        else rec.endpoints = atEndpoint(maximum, partner, axis, pairs, rec.endpoints);
      }
      remember();
      if (ends) rec.lastPair = { ...pair, line: at, ends };
      if (axis) {
        const links = (rec.links ??= new Map());
        const old = links.get(axis.stat);
        const support = maximum.values.map((max, j) => (union.get(max) || 0n) & (old?.support[j] ?? -1n));
        links.set(axis.stat, { axis, support, maximum });
      }
      if (!alive.every(Boolean)) project(rec, 'hp', maximum, alive);
      if (axis) {
        const kept = axis.space.values.map((_, i) => !!(supported & storedBit(i)));
        project(rec, axis.stat, axis.space, kept);
      }
      return true;
    },
  };
}

// A change of form belongs to its actor. It says nothing about another
// Pokémon's HP. A replacement can affect both names. A shared HP
// change prints a fresh display for each participant, so each starts
// a new path at its own line, just as on entry.
function breaksHealth(line, rec, byIdent) {
  const change = /^\|(-transform|detailschange|-formechange|replace|faint)\|/.exec(line);
  if (!change) return false;
  if (change[1] === 'replace') return true;
  const who = line.split('|')[2];
  const actor = byIdent.get(`${identSide(who)}:${identName(who)}`);
  return !actor || actor === rec;
}

// Stop at changes that can replace the holder or its maximum.
function priorHealth({ view, hpLine, byIdent, battle, suggest }, rec, i) {
  let prior;
  for (let j = i - 1; j >= 0; j--) {
    const e = view[j];
    if (breaksHealth(e.line, rec, byIdent)) break;
    const before = hpLine(e.line);
    if (before?.side !== rec.side || before.name !== rec.name) continue;
    if (!before.token.includes('/') || prior && prior.before.token !== before.token) break;
    prior = { before, previous: e.at };
    // Gen 3 has no silent bench heal. In the pinned Gen 9 games
    // the only SwitchOut heal changes the display whenever it
    // changes HP, even with either historical rounding rule.
    if (suggest || battle.gen !== 3 && battle.gen !== 9 || before.kind !== 'switch' && before.kind !== 'drag') break;
  }
  return prior;
}

// In Gen 9 an increase between the last display and the entrance
// itself can only come from the silent SwitchOut heal. Ask the
// simulator for every possible starting HP, without inferring which
// ability the holder started with.
function watchReturns(context, spaceOf, displaysFor, chains) {
  const { battle, state, byIdent, events, hpLine, view, tainted } = context;
  const entries = new Map();
  for (const [i, { line, at }] of view.entries()) {
    if (!/^\|(?:switch|drag)\|/.test(line)) continue;
    const hp = hpLine(line);
    if (!hp?.token.endsWith('/100')) continue;
    const rec = byIdent.get(hp.side + ':' + hp.name);
    if (!rec || rec.kn.known || rec.exact) continue;
    const prior = priorHealth(context, rec, i);
    if (!prior?.before.token.endsWith('/100') || parseInt(prior.before.token) >= parseInt(hp.token)) continue;
    entries.set(at, { rec, at, line, after: hp.token, ...prior });
  }
  if (!entries.size) return;
  const heals = battle.dex.abilities.all().filter(a => a.onSwitchOut && /\.heal\(/.test(String(a.onSwitchOut)));
  if (heals.length !== 1) return;
  const { onSwitchOut } = heals[0];
  const add = battle.add;
  // The public split line precedes the entrance effects. Only add
  // a transition once the actual replay has printed that line.
  battle.add = function (...args) {
    const result = add.apply(this, args);
    if (!state.dry && (args[0] === 'switch' || args[0] === 'drag') && !tainted()) {
      const entry = entries.get(this.log.length - 1);
      if (entry && entry.rec.pokemon === args[1] && this.log[entry.at] === entry.line) read(entry);
    }
    return result;
  };
  function read({ rec, before, previous, at, after }) {
    const p = rec.pokemon;
    if (p.transformed || p.species !== rec.startSpecies || p.baseMaxhp !== p.maxhp) return;
    const heal = Object.getPrototypeOf(p).heal;
    const space = spaceOf(rec, 'hp'), path = healthPath(chains, rec, space, previous, at);
    for (const [j, max] of space.values.entries()) {
      if (space.allowed && !space.allowed[j]) continue;
      const displays = displaysFor(rec, max), exits = displays.get(after);
      if (!exits) continue;
      for (const first of path.starts(max, displays, before.token) || []) {
        const target = { battle, hp: first, maxhp: max, baseMaxhp: max, heal };
        onSwitchOut(target);
        if (exits.includes(target.hp)) path.keep(j, first, target.hp);
      }
    }
    const prior = evSummary(rec.kn);
    if (path.apply()) events.push({
      turn: battle.turn, what: `${rec.name}'s return`, shown: `${before.token} → ${after}`, cuts: [cut(rec, prior)],
    });
  }
}

// Work from two printed displays of the same Pokémon.
function healthChange(context, rec, start = context.battle.log.length, faint = false) {
  const { view, hpLine } = context;
  const i = view.findIndex(e => e.at >= start);
  if (i < 1) return;
  const { line, at } = view[i];
  const after = hpLine(line);
  if (!after || !['-heal', '-damage'].includes(after.kind) || after.side !== rec.side || after.name !== rec.name ||
      !after.token.includes('/') && !(faint && after.token === '0')) return;
  const prior = priorHealth(context, rec, i);
  if (prior) return { line, at, ...prior, after, tags: tagsOf(line) };
}

// A hit with no roll and no unknown stat read can still constrain
// the recipient's maximum. Compare the two printed displays against
// the amount returned by Showdown, including their possible exact HP.
function fixedDamageReader(context, stableHP, displaysFor, chains) {
  const { battle, events, byPokemon, tainted } = context;
  return (hit, amounts) => {
    const target = byPokemon.get(hit.target);
    if (tainted() || !target || target.kn.known) return;
    const change = healthChange(context, target, battle.log.length, true);
    if (!change || change.after.kind !== '-damage' || change.tags.from) return;
    const { line, at, before, previous, after } = change;
    const faint = after.token === '0';
    const limit = faint && Math.max(...amounts);
    const space = stableHP(target);
    if (!space) return;
    const path = healthPath(chains, target, space, previous, at);
    for (const [j, max] of space.values.entries()) {
      if (space.allowed && !space.allowed[j]) continue;
      const displays = displaysFor(target, max);
      const exits = faint ? [0] : displays.get(after.token);
      if (!exits) continue;
      for (const first of path.starts(max, displays, before.token) || []) {
        for (const last of exits) if (faint ? first <= limit : amounts.has(first - last)) path.keep(j, first, last);
      }
    }
    return (start, end) => {
      if (tainted() || at < start || at >= end || battle.log[at] !== line) return;
      const prior = evSummary(target.kn);
      if (!path.apply()) return;
      events.push({
        turn: battle.turn, what: `${hit.source.name}'s ${hit.move.name} hit ${target.name}`,
        shown: `${before.token} → ${after.token}`, damage: true, cuts: [cut(target, prior)],
      });
    };
  };
}

// The action used one public damage line as the total for a
// second HP change. Try each compatible total in that same call.
// Neither participant's rebuilt maximum is a constraint on the other.
function responseReader(context, stableHP, displaysFor, chains, links, drain = false) {
  const { battle, events, tainted } = context;
  let remaining = 12_000;
  return (user, hit, total, ask, effect) => {
    const { rec: target, start, end } = hit;
    const p = user.pokemon;
    const { suggest } = context;
    if (tainted() || !remaining || user === target || user.kn.known && target.kn.known) return;
    const after = healthChange(context, user, battle.log.length, true);
    const from = effect ? `${effect.effectType.toLowerCase()}: ${effect.name}` : drain ? 'drain' : 'Recoil';
    if (!after || after.after.kind !== (drain ? '-heal' : '-damage') || after.tags.from !== from ||
        (effect || drain) && after.tags.of !== String(target.pokemon)) return;
    if (suggest && (suggest.at !== after.at || target.kn.known)) return;
    const taken = healthChange(context, target, start, true);
    if (!taken || taken.at >= end || taken.after.kind !== '-damage' || taken.tags.from) return;
    const foe = stableHP(target), own = stableHP(user);
    if (!foe || !own) return;
    const pair = links?.transfer(user, own, target, foe);
    const possible = new Map();
    const earlier = chains.get(target);
    const prior = earlier?.at === taken.at ? earlier : null;
    for (const [j, max] of foe.values.entries()) {
      if (foe.allowed && !foe.allowed[j]) continue;
      const displays = displaysFor(target, max);
      const exits = taken.after.token === '0' ? [0] : displays.get(taken.after.token);
      for (const first of displays.get(taken.before.token) || []) {
        for (const last of exits || []) {
          const dealt = first - last;
          const mask = prior ? prior.next.get(max)?.get(last) : -1n;
          if (!mask || dealt <= 0) continue;
          if (!possible.has(dealt)) possible.set(dealt, new Map());
          const choices = possible.get(dealt);
          choices.set(j, (choices.get(j) || 0n) | mask);
        }
      }
    }
    const totals = [...possible.keys()];
    const original = foe.values.indexOf(target.pokemon.maxhp);
    if (!possible.get(total)?.has(original)) return;
    const path = user.kn.known ? null : healthPath(chains, user, own, after.previous, after.at);
    const support = new Map(), losses = new Map();
    const inputs = [];
    for (const [i, max] of own.values.entries()) {
      if (own.allowed && !own.allowed[i]) continue;
      const displays = displaysFor(user, max);
      const exits = after.after.token === '0' ? [0] : displays.get(after.after.token);
      if (!exits) continue;
      const starts = path ? path.starts(max, displays, after.before.token) : displays.get(after.before.token);
      for (const hp of starts || []) {
        inputs.push({ i, max, hp, exits });
        if (inputs.length * totals.length > remaining) return;
      }
    }
    let control;
    for (const { i, max, hp, exits } of inputs) {
      remaining -= totals.length;
      const answers = ask(max, hp, totals);
      if (!answers) return;
      for (const [k, possibleHP] of answers.entries()) for (const last of possibleHP) {
        const dealt = totals[k];
        if (!exits.includes(last)) continue;
        losses.set(dealt, (losses.get(dealt) || 0n) | storedBit(i));
        if (hp === p.hp && max === p.maxhp && dealt === total && last === possibleHP[0]) control = last;
        for (const [j, mask] of possible.get(dealt)) {
          pair?.note(i, j);
          const value = foe.values[j];
          support.set(value, (support.get(value) || 0n) | mask);
        }
        path?.keep(i, hp, last);
      }
    }
    if (suggest) return suggest.take({ axis: prior?.axis, maximum: foe, support });
    if (control === undefined || !support.has(target.pokemon.maxhp)) return;
    return () => {
      if (tainted() || p.hp !== control || battle.log[after.at] !== after.line || battle.log[taken.at] !== taken.line) return;
      const before = new Map([user, target].filter(rec => !rec.kn.known).map(rec => [rec, evSummary(rec.kn)]));
      if (path && !path.apply()) return;
      pair?.apply();
      // A drain runs inside the hit, a recoil or contact response
      // after it. In either order the same loss must explain both
      // displays and the defender's stored stat at this maximum.
      if (!target.kn.known && (losses.size < totals.length || !user.kn.known && !prior?.rows)) {
        if (prior?.rows && chains.get(target) === prior) {
          const narrowed = healthPath(chains, target, foe, taken.at, taken.at);
          const rows = prior.rows.filter(([loss]) => losses.has(loss));
          for (const [, i, last, mask] of rows) narrowed.keep(i, last, last, mask);
          if (narrowed.apply()) chains.get(target).rows = rows;
        } else if (drain) {
          (context.responses ??= new Map()).set(taken.at, { losses, user, own });
        } else target.lastPair?.restrict(taken.at, { losses, user, own });
      }
      if (!target.kn.known && support.size < foe.values.length) {
        project(target, 'hp', foe, foe.values.map(max => support.has(max)));
      }
      const cuts = Array.from(before, ([rec, prior]) => cut(rec, prior));
      if (cuts.some(c => c.initialStats || c.narrowed.length)) events.push({
        turn: battle.turn, what: effect ? `${target.name}'s ${effect.name} affected ${user.name}` :
          `${user.name}'s ${drain ? 'drain' : 'recoil'} after hitting ${target.name}`,
        shown: `${after.before.token} → ${after.after.token}`, residual: after.after.kind, cuts,
      });
    };
  };
}

// A visible change from a held item, ability, status, weather or
// condition on a Pokémon or side can distinguish two maxima
// that both print the same percentages. Run its handler for every HP
// those displays can mean. Only chain consecutive displays of this
// Pokémon, and only after the actual callback printed the expected line.
function residualReader(context, stableHP, displaysFor, chains) {
  const { battle, events, tainted, suggest } = context;
  // Extra post-move questions must leave the end-of-turn budget intact.
  const remaining = { knockout: 4800, counter: 4800, residual: 4800, move: 4800, terrain: 4800, weather: 4800, condition: 4800, cost: 4800, heal: 4800, other: 4800 };
  return (rec, effect, ask, afterMove, { counter, holder, transfer } = {}) => {
    const weather = effect.effectType === 'Weather', terrain = effect.effectType === 'Terrain';
    const condition = effect.effectType === 'Condition';
    const move = effect.effectType === 'Move';
    if (move && suggest?.outgoing) return;
    const healing = move && (effect.heal || /\.heal\(/.test(effect.onHit));
    const p = rec.pokemon;
    if (tainted() || rec.exact || rec.kn.known) return;
    const change = healthChange(context, rec, transfer ? transfer.lines[1 - transfer.known].at : battle.log.length, !suggest);
    if (!change) return;
    const { line, at, before, previous, after, tags } = change;
    const faint = after.token === '0';
    const budget = holder ? 'other' : faint ? 'knockout' : counter ? 'counter' : move ? (healing ? 'heal' : 'cost') :
      condition ? 'condition' : terrain ? 'terrain' : weather ? 'weather' : afterMove ? 'move' : 'residual';
    if (!remaining[budget]) return;
    if ((!transfer && tags.of !== (holder && String(holder))) || (afterMove && after.kind !== '-damage')) return;
    if (transfer) {
      if (suggest && (transfer.known !== 1 || suggest.at !== transfer.lines[1].at)) return;
      if (after.kind !== (transfer.known ? '-damage' : '-heal')) return;
    } else if (effect.effectType === 'Status') {
      // The cause can name a different status. Require the exact status
      // on the HP display and the simulator's full line after the call.
      if (after.kind !== '-damage' || !faint && !line.split('|')[3]?.split(' ').includes(effect.id) ||
          (counter ? battle.dex.conditions.get(tags.from || '').effectType !== 'Status' : tags.from !== effect.id)) return;
    } else {
      const from = move ? undefined : weather || terrain || condition ? effect.name : `${effect.effectType.toLowerCase()}: ${effect.name}`;
      if (tags.from !== from || move && after.kind !== (healing ? '-heal' : '-damage')) return;
    }
    const space = stableHP(rec);
    if (!space) return;
    const own = space.values.indexOf(p.maxhp);
    if (own < 0) return;
    const path = healthPath(chains, rec, space, previous, at);
    const transfers = suggest?.history && [];
    let control;
    for (const [j, max] of space.values.entries()) {
      if (space.allowed && !space.allowed[j]) continue;
      const displays = displaysFor(rec, max);
      const ends = faint ? [0] : displays.get(after.token);
      if (!ends) continue;
      const starts = path.starts(max, displays, before.token);
      for (const hp of starts || []) {
        if (!remaining[budget]) return;
        remaining[budget]--;
        const possible = ask(max, hp);
        if (!possible) return;
        for (const result of possible) {
          if (!ends.includes(result)) continue;
          if (j === own && hp === p.hp && result === possible[0]) control = result;
          if (transfers) transfers.push([j, hp, result]);
          path.keep(j, hp, result);
        }
      }
    }
    if (transfers) {
      // The next callback only needs starts reached by this one. Asking
      // again about every HP that rounds to the same display can exhaust
      // the trial budget before it reaches the change we want to fit.
      path.remember();
      suggest.history.set(at, { transfers });
      return;
    }
    if (suggest && (suggest.at === at || transfer)) return suggest.take(path.proposal());
    if (control === undefined) return;
    return () => {
      if (tainted() || p.hp !== control || battle.log[at] !== line || battle.log.length <= at) return;
      const prior = evSummary(rec.kn);
      if (!path.apply()) return;
      const change = cut(rec, prior);
      if (change.initialStats || change.narrowed.length) events.push({
        turn: battle.turn, what: holder ? `${holder.name}'s ${effect.name} affected ${rec.name}` :
          healing ? `${effect.name} healed ${rec.name}` : `${rec.name}'s ${effect.name}`,
        shown: `${before.token} → ${after.token}`,
        residual: after.kind, cuts: [change],
      });
      return true;
    };
  };
}

// A slot effect can record its user's maximum and release a heal
// after another Pokémon switches into the position. Ask Showdown what
// state it writes for each maximum and which displays that state permits.
function delayedReader(context, spaceOf, displaysFor, chains, links) {
  const { battle, events, tainted, suggest } = context;
  let remaining = 65536;
  const eligible = rec => rec && !rec.kn.known && !rec.exact && !rec.pokemon.transformed &&
    rec.pokemon.species === rec.startSpecies && rec.pokemon.maxhp === rec.pokemon.baseMaxhp;
  return {
    prepare(rec, move, ask) {
      if (!remaining || tainted() || !rec) return;
      // In a private refit, use the other holder's trial maximum.
      // An actual reading still needs the entire eligible domain.
      if (suggest ? !suggest.history : !eligible(rec)) return;
      const [, kind, who, name] = String(battle.log.at(-1)).split('|');
      if (kind !== 'move' || identSide(who) !== rec.side || identName(who) !== rec.name || name !== move.name) return;
      const space = rec.kn.known ? { values: [rec.pokemon.maxhp] } : spaceOf(rec, 'hp'), writes = new Map();
      for (const [i, max] of space.values.entries()) {
        if (space.allowed && !space.allowed[i]) continue;
        const state = ask(max);
        if (!state) return;
        writes.set(max, state);
      }
      const own = rec.pokemon.maxhp, control = writes.get(own);
      if (!control) return;
      const keys = Object.keys(control);
      const values = [...writes.values()];
      if (values.some(row => Object.keys(row).length !== keys.length || keys.some(k => !Object.hasOwn(row, k)))) return;
      const variable = keys.filter(k => values.some(row => row[k] !== control[k]));
      return { rec, space, writes, own, variable, move: move.name };
    },
    finish(prepared, rec, ask) {
      if (!remaining || tainted() || !eligible(rec)) return;
      const { rec: user, space: source, writes, move } = prepared;
      const change = healthChange(context, rec);
      if (!change) return;
      const { line, at, before, previous, after, tags } = change;
      if (after.kind !== '-heal' || tags.from !== `move: ${move}` ||
          !Object.entries(tags).some(([k, value]) => k !== 'from' && value === user.name)) return;
      const p = rec.pokemon;
      const space = spaceOf(rec, 'hp');
      const path = healthPath(chains, rec, space, previous, at);
      const alive = new Uint8Array(source.values.length);
      // Some generations store no stat at all. In that case the
      // earlier user supplies no restriction on the current heal.
      const constant = !prepared.variable.length && rec !== user;
      const pair = constant ? null : links?.transfer(rec, space, user, source);
      const alternatives = [...source.values.entries()].filter(([k, from]) =>
        (!constant || from === prepared.own) && writes.has(from) && (!source.allowed || source.allowed[k]));
      const transfers = suggest?.history && [];
      let control;
      for (const [j, max] of space.values.entries()) {
        if (space.allowed && !space.allowed[j]) continue;
        const displays = displaysFor(rec, max);
        const ends = displays.get(after.token);
        if (!ends) continue;
        const users = user === rec ? alternatives.filter(([, from]) => from === max) : alternatives;
        if (!users.length) continue;
        const states = users.map(([, from]) => writes.get(from));
        for (const hp of path.starts(max, displays, before.token) || []) {
          if (remaining < states.length) return;
          remaining -= states.length;
          const answers = ask(max, hp, states);
          if (!answers) return;
          for (const [index, { hp: result }] of answers.entries()) {
            if (!ends.includes(result)) continue;
            const [k, from] = users[index];
            if (max === p.maxhp && hp === p.hp && from === prepared.own) control = result;
            alive[k] = 1;
            pair?.note(j, k);
            if (transfers) transfers.push([j, hp, result]);
            else path.keep(j, hp, result);
          }
        }
      }
      if (transfers) {
        suggest.history.set(at, { transfers });
        return;
      }
      if (control === undefined) return;
      return () => {
        if (tainted() || p.hp !== control || battle.log[at] !== line || battle.log.length <= at) return;
        const participants = rec === user || constant ? [rec] : [rec, user];
        const prior = participants.map(mon => [mon, evSummary(mon.kn)]);
        if (!path.apply()) return;
        pair?.apply();
        if (rec !== user && !constant && !alive.every(Boolean)) project(user, 'hp', source, alive);
        events.push({
          turn: battle.turn, what: `${user.name}'s ${move} healed ${rec.name}`, shown: `${before.token} → ${after.token}`,
          residual: after.kind, cuts: prior.map(([mon, old]) => cut(mon, old)),
        });
      };
    },
  };
}

const DAMAGE_ROWS = 36_000;

// A simulator row says which maxima work with a pair of stored stats.
// Missing rows allow every maximum. Intersect only hits that read the
// very same inputs, after their log lines have been confirmed.
function damageLinks() {
  const links = [], transfers = new Map();
  // A transfer can fit two maxima separately but only particular pairs
  // together. Keep those pairs through later hits on either participant.
  function transfer(a, one, b, two) {
    if (a === b || a.kn.known || b.kn.known) return;
    const reverse = a.id > b.id;
    const [left, right] = reverse ? [b, a] : [a, b];
    const [x, y] = reverse ? [two, one] : [one, two];
    const key = left.id + ' ' + right.id;
    const rows = x.values.map(() => 0n);
    return {
      note(i, j) {
        if (reverse) rows[j] |= storedBit(i);
        else rows[i] |= storedBit(j);
      },
      apply() {
        const earlier = transfers.get(key);
        if (earlier) rows.forEach((bits, i) => { rows[i] = bits & earlier.rows[i]; });
        const i = x.values.indexOf(left.pokemon.maxhp), j = y.values.indexOf(right.pokemon.maxhp);
        if (i < 0 || j < 0 || !(rows[i] & storedBit(j))) return;
        transfers.set(key, { left, right, x, y, rows });
      },
    };
  }
  // A knockout uses the starts at or below a simulated roll. Keep
  // its table on a separate allowance just like its row probes.
  let room = DAMAGE_ROWS, knockouts = DAMAGE_ROWS, replies = DAMAGE_ROWS;
  // Read the tested pairs the other way round, leaving holes for
  // every pair we never asked the simulator about.
  function reverse(own, other, cells, maximum, support) {
    if (cells.length > replies || other.rec.kn.known) return;
    const back = new Array(cells.length), width = own.alive.length, stride = other.alive.length;
    cells.forEach((bits, i) => {
      back[(i % width) * stride + Math.floor(i / width)] = bits && support(bits, i);
    });
    const held = back[own.own * stride + other.own] ?? -1n;
    if (!(held & storedBit(maximum.values.indexOf(other.rec.pokemon.maxhp)))) return;
    replies -= cells.length;
    links.push({ maximum, own: other, other: own, cells: back });
  }
  function collect(axes, target, maximum, { losses, faint, exits, previous, line }) {
    if (!maximum || axes.length !== 2) return;
    const side = axes.findIndex(a => a.rec === target);
    if (side < 0) return;
    const own = axes[side], other = axes[1 - side], width = own.alive.length;
    const size = width * other.alive.length;
    const prior = links.find(x => x.maximum === maximum && x.own.space === own.space && x.other.space === other.space);
    if (!prior && size > (faint ? knockouts : room)) return;
    const masks = new Map();
    for (const [n, indices] of losses) masks.set(n, indices.reduce((bits, i) => bits | storedBit(i), 0n));
    const at = (i, j) => side ? i * width + j : j * width + i;
    const cells = new Array(size);
    // Two hits reading the same pair can each match a display but
    // disagree on the exact HP between them. Join losses once per
    // display, then reuse the result for every tested pair of stats.
    const old = target.lastPair;
    const before = old && old.link === prior && old.line === previous ? old.ends : null;
    const joins = new Map(), ends = faint ? null : new Map();
    for (const [loss, paths] of exits) {
      const pairs = new Map();
      for (const [k, first, last] of paths) {
        const bit = storedBit(k);
        for (const [n, bits] of before?.get(first) || []) {
          if (bits & bit) pairs.set(n, (pairs.get(n) || 0n) | bit);
        }
        if (ends) rememberLoss(ends, last, loss, bit);
      }
      if (before) joins.set(loss, pairs);
    }
    const rolls = [];
    let asked = 0;
    return {
      note(i, j, row) {
        asked++;
        const pos = at(i, j);
        const earlier = before && old.rolls[pos];
        let support = 0n;
        // An unasked row has no history. A row without a matching
        // roll already rules out every maximum in its own table.
        for (const n of row) if (masks.has(n)) {
          if (ends) (rolls[pos] ??= []).push(n);
          if (!earlier) support |= masks.get(n);
          else for (const old of earlier) support |= joins.get(n).get(old) ?? 0n;
        }
        cells[pos] = support;
      },
      verify(i, j, k, loss) {
        const pos = at(i, j), earlier = before && old.rolls[pos];
        if (earlier && !exits.get(loss).some(([h, first]) => h === k &&
            earlier.some(n => (before.get(first)?.get(n) ?? 0n) & storedBit(h)))) return;
        if (!((cells[pos] ?? -1n) & storedBit(k))) throw new Error('VERIFY_ROWS lost a compatible maximum');
      },
      apply(allowed) {
        const witness = cells[other.own * width + own.own] ?? -1n;
        if (!(witness & storedBit(maximum.values.indexOf(target.pokemon.maxhp)))) return;
        count('EV stat pair rows retained', asked);
        const link = prior || { maximum, own, other, cells };
        if (prior) {
          count('EV hits joined on both stats');
          cells.forEach((bits, i) => { prior.cells[i] = (prior.cells[i] ?? -1n) & bits; });
        } else {
          links.push(link);
          if (faint) knockouts -= size;
          else room -= size;
        }
        // The second HP display limits the same total, whether the
        // response runs inside the hit or just after it. Only tested
        // pairs have rows. Every other pair keeps its former support.
        const restrict = (at, { losses: allowed, user, own: hp }) => {
          if (at !== line) return;
          const fits = row => row.reduce((bits, n) => allowed.has(n) ? bits | masks.get(n) : bits, 0n);
          const control = rolls[other.own * width + own.own];
          if (control && !(fits(control) & storedBit(maximum.values.indexOf(target.pokemon.maxhp)))) return;
          rolls.forEach((row, i) => { link.cells[i] &= fits(row); });
          // The same total must also explain the attacker's HP.
          if (other.rec === user) reverse(own, other, cells, hp, (_, i) =>
            rolls[i].reduce((mask, n) => mask | (allowed.get(n) || 0n), 0n));
        };
        target.lastPair = ends && { link, ends, rolls, line, restrict };
        if (allowed && ends) restrict(line, allowed);
      },
    };
  }
  function finish({ battle, events }) {
    // When a transfer links the two maxima, even an unrelated
    // hit on one participant can restrict the other's HP and stat.
    if (transfers.size) for (const { maximum, own, other, cells } of links.slice()) {
      const pair = transfers.get([own.rec.id, other.rec.id].sort().join(' '));
      if (!pair) continue;
      const forward = own.rec === pair.left;
      if (maximum !== (forward ? pair.x : pair.y)) continue;
      const cache = new Map();
      reverse(own, other, cells, forward ? pair.y : pair.x, bits => {
        if (!cache.has(bits)) {
          let allowed = 0n;
          pair.rows.forEach((row, i) => {
            if (forward ? bits & storedBit(i) : bits & row) allowed |= forward ? row : storedBit(i);
          });
          cache.set(bits, allowed);
        }
        return cache.get(bits);
      });
    }
    // At most a few passes. Every pass is a complete projection against
    // the current domains. Stopping early only retains extra support.
    for (let pass = 0; pass < 3; pass++) {
      let changed = false;
      for (const { left, right, x, y, rows } of transfers.values()) {
        const live = y.values.reduce((bits, _, j) => y.allowed && !y.allowed[j] ? bits : bits | storedBit(j), 0n);
        const first = rows.map((row, i) => x.allowed && !x.allowed[i] ? 0n : row & live);
        const support = first.reduce((a, b) => a | b, 0n);
        const second = y.values.map((_, j) => support & storedBit(j));
        const cuts = [];
        for (const [rec, space, retained] of [[left, x, first], [right, y, second]]) {
          if (!retained.some((bits, i) => !bits && (!space.allowed || space.allowed[i]))) continue;
          const before = evSummary(rec.kn);
          project(rec, 'hp', space, retained);
          cuts.push(cut(rec, before));
          changed = true;
        }
        if (cuts.length) events.push({ turn: battle.turn, what: 'Linked HP', shown: `${left.name} and ${right.name}`, cuts });
      }
      for (const { maximum, own, other, cells } of links) {
        const { rec, stat, space } = own;
        const old = rec.links?.get(stat);
        const cols = space.allowed, rows = other.space.allowed;
        // A response can fit every maximum separately, so the HP
        // path may not have needed a projection before this join.
        maximum.allowed ??= new Uint8Array(maximum.values.length).fill(1);
        const hp = maximum.allowed.reduce((mask, yes, i) => yes ? mask | storedBit(i) : mask, 0n);
        const allowed = Array(cols.length).fill(hp);
        if (old) for (let j = 0; j < cols.length; j++) {
          const bit = storedBit(j);
          allowed[j] = old.support.reduce((mask, bits, k) => bits & bit ? mask | storedBit(k) : mask, 0n) & hp;
        }
        // One holder can supply both stats. Keep them together under
        // one nature and maximum just as for two consecutive hits.
        if (!pass && rec === other.rec) {
          rec.endpoints = jointInputs(maximum, other, own, rec.endpoints, k => {
            const bit = storedBit(k);
            return i => !rows[i] ? 0n : allowed.reduce((mask, hp, j) =>
              cols[j] && (hp & bit & (cells[i * cols.length + j] ?? -1n)) ? mask | storedBit(j) : mask, 0n);
          });
        }
        const byColumn = Array(cols.length).fill(0n), live = new Uint8Array(rows.length);
        for (let i = 0; i < rows.length; i++) if (rows[i]) {
          for (let j = 0; j < cols.length; j++) if (cols[j]) {
            const mask = (cells[i * cols.length + j] ?? -1n) & allowed[j];
            if (!mask) continue;
            byColumn[j] |= mask;
            live[i] = 1;
          }
        }
        const support = maximum.values.map((_, k) => {
          const bit = storedBit(k);
          return byColumn.reduce((mask, bits, j) => bits & bit ? mask | storedBit(j) : mask, 0n);
        });
        if (byColumn.some((bits, j) => cols[j] && bits !== allowed[j])) {
          (rec.links ??= new Map()).set(stat, { maximum, axis: own, support });
          changed = true;
        }
        const before = new Map();
        for (const [axis, retained] of [[own, byColumn], [other, live], [{ rec, stat: 'hp', space: maximum }, support]]) {
          if (!axis.space.allowed.some((yes, i) => yes && !retained[i])) continue;
          if (!before.has(axis.rec)) before.set(axis.rec, evSummary(axis.rec.kn));
          project(axis.rec, axis.stat, axis.space, retained);
          changed = true;
        }
        if (before.size) events.push({
          turn: battle.turn, what: 'Linked hits', shown: other.rec === rec ? rec.name : `${other.rec.name} and ${rec.name}`,
          cuts: Array.from(before, ([rec, previous]) => cut(rec, previous)),
        });
      }
      if (!changed) break;
    }
  }
  return { collect, transfer, finish };
}

// A row can add support to either stored stat or to the target's
// maximum. Stop looking for a partner once the value has one. If a
// maximum is still unsupported, ask every remaining row until it too
// has support. Neither the order nor a sample can prove an exclusion.
function supportDamage(axes, hpAlive, losses, link, ask) {
  const [left, right] = axes;
  const width = right?.alive.length || 1;
  const tested = new Uint8Array(left.alive.length * width);
  let outstanding = new Set([...losses.values()].flat().filter(i => !hpAlive[i])).size;
  const probe = (i, j) => {
    if ((left.space.allowed && !left.space.allowed[i]) || (right?.space.allowed && !right.space.allowed[j])) return true;
    const pos = i * width + j;
    if (tested[pos]) return true;
    tested[pos] = 1;
    const row = ask([left.values[i], right?.values[j] ?? null], i);
    if (!row) return false;
    link?.note(i, j, row);
    for (const n of row) {
      const compatible = losses.get(n);
      if (!compatible) continue;
      left.alive[i] = 1;
      if (right) right.alive[j] = 1;
      if (outstanding) for (const k of compatible) {
        if (hpAlive[k]) continue;
        hpAlive[k] = 1;
        outstanding--;
      }
    }
    return true;
  };
  if (right) {
    for (const [a, b] of [[left, right], [right, left]]) {
      const order = x => sequence(x.alive.length).filter(i => !x.space.allowed || x.space.allowed[i])
        .sort((i, j) => x.space.values[i] - x.space.values[j]);
      const others = order(b);
      let cursor = others.indexOf(b.own);
      for (const i of order(a)) {
        if (a.alive[i]) continue;
        // A nearby stored stat often shares the previous partner. Try
        // both directions, including every value if none worked sooner.
        for (let d = 0; d < others.length; d++) {
          const at = (cursor + (d % 2 ? -(d + 1) / 2 : d / 2) + others.length) % others.length;
          const j = others[at];
          if (!(a === left ? probe(i, j) : probe(j, i))) return;
          if (a.alive[i]) { cursor = at; break; }
        }
      }
    }
  }
  if (!right || outstanding) {
    for (let i = 0; i < left.alive.length; i++) {
      for (let j = 0; j < width; j++) {
        if (!probe(i, j)) return;
        if (right && !outstanding) return hpAlive;
      }
    }
  }
  return hpAlive;
}

// Keep the initial maximum as the history key. Use the current
// forme's simulator result only for the display and the control.
function currentMaxima(rec, space) {
  const p = rec.pokemon;
  if (space.species === p.species) return space.values;
  const values = space.byForme?.get(p.species);
  if (!values || values[space.own] !== p.maxhp || p.transformed) return;
  if (new Set(values).size !== values.length || new Set(space.values).size !== values.length) return;
  return values;
}

// For a direct hit, pair the simulator's rolls with every
// loss the two HP displays can mean. A cap or a refused row discards
// the entire projection.
function damageReader(context, spaceOf, displaysFor, chains, links, { heldStats, abilityStats, currentForme, prepared = false }) {
  const { battle, view, byPokemon, hpLine, events, tainted } = context;
  const unchanged = rec => !rec.pokemon.transformed && rec.pokemon.species === rec.startSpecies;
  // Knockouts have their own allowance so a new proof never displaces
  // a later nonlethal hit.
  let remaining = DAMAGE_ROWS, knockouts = DAMAGE_ROWS;
  // Do not spend the share of a later hit that would have fitted
  // under the full-product accounting. Use the rows saved so far.
  let reserved = prepared ? 0 : remaining;
  const attacks = context.suggest?.outgoing && new Map();
  return (hit, inputs, rowsForHit, held, afterSkippedBatch, ability) => {
    const target = byPokemon.get(hit.target);
    const say = why => { const w = globalThis.process?.env?.SAYG; if (w && `${hit.source.name}>${hit.target.name}:${hit.move.name}:${battle.turn}` === w) process._rawDebug('[g]', why); };
    say(new Error().stack.split('\n').slice(2, 7).map(x => x.trim().split(' ').slice(1, 2) + x.match(/:\d+:/)).join(' < ')); say(`enter prepared=${prepared} inputs=${inputs.map(x => x.rec.id + x.stat)} hp=${hit.target.hp}/${hit.target.maxhp} real=${hit.real} remaining=${remaining} reserved=${reserved} tainted=${tainted()}`);
    const faint = !context.suggest && hit.target.hp <= hit.real;
    if (tainted() || !(faint ? knockouts : remaining)) return;
    // A changed target needs its own fresh HP display. priorHealth
    // stops at the last change. For an unknown recipient, keep the
    // original indices only with a one-to-one map of maxima.
    const changed = !unchanged(target);
    if (changed) {
      if (!currentForme?.(target)) return;
      if (target.kn.known ? !target.exact : context.suggest || inputs.length !== 1 || inputs[0].rec !== target) return;
    }
    const axes = [];
    for (const { rec, stat } of inputs) {
      const p = rec.pokemon;
      if (rec.unmapped.has(stat) || rec.deps[stat]) return;
      if (!unchanged(rec)) {
        const participant = target.kn.known ? hit.source : hit.target;
        if (inputs.length !== 1 || participant !== p || !currentForme?.(rec)) return;
      }
      const own = p.storedStats[stat];
      if (own !== battle.statModify(p.species.baseStats, p.set, stat)) return;
      const space = spaceOf(rec, stat);
      // The row index always describes the same starting investment.
      // Only the value supplied to the hit follows the announced forme.
      const values = p.species === space.species ? space.values : space.byForme?.get(p.species);
      const index = space.own ?? values?.indexOf(own);
      if (values?.[index] !== own) return;
      axes.push({ rec, stat, space, values, own: index, alive: new Uint8Array(values.length) });
    }
    const size = axes.reduce((n, axis) => n * axis.alive.length, 1);
    if (!faint) {
      if (size <= reserved) reserved -= size;
      if (remaining <= reserved) return;
    }
    // Ask while the original simulator call is still on the stack, then
    // require the anticipated line to fall inside that very call.
    const expected = battle.log.length;
    const i = view.findIndex(e => e.at >= expected);
    if (i < 1) return;
    const priorHP = priorHealth(context, target, i);
    if (!priorHP) return say('no prior hp');
    const { before: previous, previous: previousAt } = priorHP;
    if (changed && target.kn.known && previous.token !== target.pokemon.hp + '/' + target.pokemon.maxhp) return;
    let current, lineAt;
    for (let j = i; j < view.length; j++) {
      const hp = hpLine(view[j].line);
      if (hp?.side !== target.side || hp.name !== target.name) continue;
      current = hp;
      lineAt = view[j].at;
      break;
    }
    if (current?.kind !== '-damage' || (faint ? current.token !== '0' : !current.token.includes('/'))) return;
    // Only private proposals may use the trial's exact HP after the
    // change. Proofs start from every HP behind the printed fraction.
    const shared = context.suggest && previous.kind === '-sethp';
    if (shared && context.suggest?.at !== lineAt) return;
    const maxHP = target.kn.known ? null : spaceOf(target, 'hp');
    const maxima = maxHP ? currentMaxima(target, maxHP) : [target.pokemon.maxhp];
    if (!maxima) return;
    if (maxHP && target.pokemon.maxhp !== target.pokemon.baseMaxhp) return;
    const losses = new Map();
    // With one input every row is evaluated, so current HP can be
    // followed too. With two inputs, keep unasked pairs open.
    const roll = context.suggest && hit.rollAt != null ? { at: hit.rollAt, rows: [] } : null;
    const path = maxHP && axes.length === 1 && axes[0].rec === target ?
      healthPath(chains, target, maxHP, previousAt, lineAt, axes[0], roll, maxima) : null;
    // A hit with two unknown stats cannot extend the one-stat path,
    // but its starting HP must still be a reachable end of that path.
    const earlier = !context.suggest && !path && maxHP && chains.get(target);
    const exits = new Map();
    // Changing an ability can spoil several HP displays. Reaching the
    // same internal HP as the earlier trial can also keep its later
    // rolls useful. This only ranks proposals for a new simulation.
    const prior = context.suggest?.previousLog;
    const preferred = prior && new Set();
    const oldStart = prior && trialHP(prior, previousAt, target, hpLine);
    const oldEnd = prior && lineAt !== context.suggest.at && trialHP(prior, lineAt, target, hpLine);
    for (const [i, max] of maxima.entries()) {
      if (maxHP?.allowed && !maxHP.allowed[i]) continue;
      if (shared && max !== target.pokemon.maxhp) continue;
      const displays = displaysFor(target, max);
      const starts = shared ? [target.pokemon.hp] :
        path ? path.starts(maxHP.values[i], displays, previous.token) :
        earlier && earlier.at === previousAt ? earlier.next.get(max)?.keys() : displays.get(previous.token);
      for (const first of starts || []) {
        for (const last of faint ? [0] : displays.get(current.token) || []) {
          const loss = first - last;
          if (preferred && first === oldStart && (!Number.isInteger(oldEnd) || last === oldEnd)) preferred.add(loss);
          if (!losses.has(loss)) losses.set(loss, []);
          losses.get(loss).push(i);
          if (path || links && axes.length === 2 && maxHP) {
            if (!exits.has(loss)) exits.set(loss, []);
            exits.get(loss).push([i, first, last]);
          }
        }
      }
    }
    // A knockout gives a lower bound. Every starting HP at or below
    // some simulator roll fits, including rolls beyond the last HP.
    const starts = faint && [...losses.keys()];
    const enough = faint && Math.max(...starts);
    // When every compatible HP pair needs the same loss, one matching
    // roll supports them all. Private trials still need the roll indices.
    const witness = faint ? n => n >= enough :
      !context.suggest && losses.size === 1 ? n => losses.has(n) : null;
    const rolled = new Map();
    const link = links?.collect(axes, target, maxHP, { losses, faint, exits, previous: previousAt, line: lineAt });
    // A prepared pair runs this same projection once per assignment.
    // Already witnessed inputs need no new partner, but the remaining
    // inputs must be exhausted before the union can be published.
    const hpAlive = new Uint8Array(maxima.length);
    const masks = [...axes.map(x => x.alive), hpAlive];
    const ref = globalThis.process?.env?.ENCOREABLE_VERIFY_ROWS && masks.map(m => new Uint8Array(m.length));
    const projectRows = ask => {
      const complete = supportDamage(axes, hpAlive, losses, link, (values, i) => {
        if (faint ? !knockouts : remaining <= reserved) return;
        if (faint) knockouts--;
        else remaining--;
        let row = ask(values, witness);
        if (!row?.length || row.some(n => !Number.isInteger(n) || n <= 0)) return;
        if (faint) {
          const most = Math.max(...row);
          row = starts.filter(hp => hp <= most);
        }
        if (roll && (path || attacks)) roll.rows[i] = row;
        if (path) for (const n of row) rolled.set(n, (rolled.get(n) || 0n) | storedBit(i));
        return row;
      });
      if (!complete) return false;
      if (ref) {
        // Check the completed projection against the unabridged product.
        const width = axes[1]?.alive.length || 1;
        for (let i = 0; i < size; i++) {
          const a = Math.floor(i / width), b = i % width;
          if ((axes[0].space.allowed && !axes[0].space.allowed[a]) || (axes[1]?.space.allowed && !axes[1].space.allowed[b])) continue;
          const row = ask([axes[0].values[a], axes[1]?.values[b] ?? null]);
          if (!row?.length) throw new Error('VERIFY_ROWS could not read a stored stat pair');
          for (const n of faint ? starts : row) {
            if (!losses.has(n) || faint && !row.some(amount => amount >= n)) continue;
            ref[0][a] = 1;
            if (axes[1]) ref[1][b] = 1;
            for (const j of losses.get(n)) {
              link?.verify(a, b, j, n);
              ref.at(-1)[j] = 1;
            }
          }
        }
        if (masks.some((m, j) => m.some((v, k) => ref[j][k] !== v))) {
          throw new Error('VERIFY_ROWS changed a stored stat projection');
        }
      }
      return true;
    };
    if (!(prepared ? rowsForHit(projectRows) : projectRows(rowsForHit))) return say(`rows failed remaining=${remaining}`);
    say('rows ok');
    return (start, end) => {
      say(`end tainted=${tainted()} start=${start} expected=${expected} line=${lineAt} end=${end} alive=${axes.map(a => a.alive[a.own])} hpAlive=${hpAlive[maxima.indexOf(hit.target.maxhp)]} path=${!!path}`);
      if (tainted() || start !== expected || lineAt >= end) return;
      // Keep the masks after intersecting earlier hits, before
      // coalescing distinct losses that reach the same final HP.
      const rows = path && !context.suggest && !hit.move.drain ? [] : null;
      if (path) {
        if (context.suggest?.history && roll) {
          context.suggest.history.set(lineAt, { axis: axes[0], roll });
          return;
        }
        const allowed = context.responses?.get(lineAt)?.losses;
        for (const [loss, mask] of rolled) {
          if (allowed && !allowed.has(loss)) continue;
          for (const [i, first, last] of exits.get(loss) || []) {
            const kept = path.keep(i, first, last, mask);
            if (kept && rows) rows.push([loss, i, last, kept]);
          }
        }
        if (context.suggest?.at === lineAt) return context.suggest.take(path.proposal());
      }
      // A private trial can instead vary just the other participant.
      // Remember the faces on earlier hits using the same stored stat.
      if (roll && attacks && target.kn.known && axes.length === 1 && axes[0].rec.pokemon === hit.source) {
        const [axis] = axes;
        const earlier = attacks.get(axis.space) || [];
        const faces = roll.rows.map(row => row?.findIndex(n => losses.has(n)));
        const sameHP = preferred && roll.rows.map(row => row?.findIndex(n => preferred.has(n)));
        const hits = [...earlier, { at: roll.at, faces, sameHP }];
        if (context.suggest.refit) {
          attacks.set(axis.space, hits);
          if (context.suggest.refit === axis.rec.id && (!context.suggest.lastHit || context.suggest.at === lineAt)) {
            context.suggest.take({ axis, hits, refit: true });
          }
          return;
        }
        if (context.suggest.at === lineAt) return context.suggest.take({ axis, hits });
        if (axis.alive[axis.own]) attacks.set(axis.space, hits);
      }
      if (axes.some(axis => !axis.alive[axis.own]) || !hpAlive[maxima.indexOf(hit.target.maxhp)]) return;
      const before = new Map(axes.map(({ rec }) => [rec, evSummary(rec.kn)]));
      if (maxHP && !before.has(target)) before.set(target, evSummary(target.kn));
      if (path) {
        if (!path.apply()) return say('path not applied');
        if (rows) chains.get(target).rows = rows;
      } else {
        for (const { rec, stat, space, alive } of axes) project(rec, stat, space, alive);
        if (maxHP) project(target, 'hp', maxHP, hpAlive);
        link?.apply(context.responses?.get(lineAt));
      }
      if (held) {
        // Only a completed projection and a damage line inside this
        // simulator call can exclude a class. Test the same losses as
        // the stat projection, including every compatible HP maximum.
        keepDamageSupport(heldStats, axes[0], held, losses, starts,
          axes[0].rec === target && maxHP, maxima.indexOf(hit.target.maxhp));
      }
      if (ability) keepDamageSupport(abilityStats, axes[0], ability, losses, starts,
        axes[0].rec === target && maxHP, maxima.indexOf(hit.target.maxhp));
      // A hit recovered by skipping an earlier batch must not displace
      // the shared reader's independent link to the HP history.
      if (!afterSkippedBatch && !prepared) context.covered?.add(start);
      events.push({
        turn: battle.turn, what: `${hit.source.name}'s ${hit.move.name} hit ${target.name}`,
        shown: `${previous.token} → ${current.token}`, damage: true,
        cuts: Array.from(before, ([rec, prior]) => cut(rec, prior)),
      });
    };
  };
}

// The live and shared readers express compatible losses in the same
// coordinates: a simulator amount and all maximum indices that fit it.
function keepDamageSupport(byStatSpace, { rec, stat, space, own, values = space.values }, { amounts, slot }, losses, starts, maxHP, ownHP) {
  // A hit on the hidden holder also ties its item to every
  // maximum that can display this loss. The rolls in a Damage
  // event are already a union across all starting HP values.
  const maximaByLoss = new Map(), hpMasks = maxHP ? new Map() : null;
  const min = starts && Math.min(...starts);
  const atMaximum = new Map();
  const masks = new Map();
  for (const [id, rows] of amounts) {
    let mask = 0n, hp = 0n;
    const byStat = hpMasks && space.values.map(() => 0n);
    for (const [i, value] of values.entries()) {
      if (space.allowed && !space.allowed[i]) continue;
      for (const n of rows.get(value) || []) {
        if (starts ? n < min : !losses.has(n)) continue;
        mask |= storedBit(i);
        if (!hpMasks) break;
        if (!maximaByLoss.has(n)) {
          const fits = starts ? starts.filter(h => h <= n).flatMap(h => losses.get(h)) : losses.get(n);
          maximaByLoss.set(n, fits.reduce((m, j) => m | storedBit(j), 0n));
        }
        hp |= maximaByLoss.get(n);
        byStat[i] |= maximaByLoss.get(n);
      }
    }
    masks.set(id, mask);
    hpMasks?.set(id, hp);
    if (byStat) atMaximum.set(id, byStat);
  }
  const kept = keepEquipment(byStatSpace, rec, slot, space, stat, own, masks, hpMasks && atMaximum);
  if (hpMasks) keepEquipment(byStatSpace, rec, slot, maxHP, 'hp', ownHP, hpMasks);
  return kept;
}

// Which ids are inert can differ between moves, so expand
// their common row before intersecting with an earlier one.
function keepEquipment(byStatSpace, rec, slot, space, stat, own, masks, atMaximum) {
  const prior = byStatSpace.get(space), earlier = prior?.possible;
  const links = atMaximum ? new Map() : prior?.links;
  const possible = new Map();
  for (const id of slot.ids) {
    const fits = (masks.get(id) ?? masks.get('') ?? -1n) & (earlier?.get(id) ?? -1n);
    possible.set(id, fits);
    if (atMaximum) {
      const next = atMaximum.get(id) || atMaximum.get('');
      const old = prior?.links?.get(id);
      links.set(id, !old ? next : !next ? old : next.map((m, j) => m & old[j]));
    }
  }
  if (own >= 0 && ((possible.get(toID(rec.pokemon.set[slot.kind])) ?? 0n) & storedBit(own))) {
    byStatSpace.set(space, { rec, stat, own, possible, links });
    return true;
  }
}

// An item or ability can fit each stat in isolation but require two
// different natures or too many EVs. For each completed class,
// try every nature at every surviving maximum. The cheapest allowed
// pair per simulator value suffices: we leave unrelated links free.
function affordableEquipment(axes, kn) {
  // The same nature has to cover the announced highest stat too.
  // Leave the wider damage products and IV links out of this check.
  const highest = kn.axes?.filter(a => a.width);
  const rows = profilesOf({ ...kn, axes: highest?.length ? highest : null, link: null, ivClasses: null });
  const costs = new Map(), hp = axes.findIndex(a => a.stat === 'hp');
  const prices = (space, group, pairs) => {
    if (!costs.has(group)) costs.set(group, new Map());
    const cache = costs.get(group);
    if (cache.has(pairs)) return cache.get(pairs);
    const seen = new Uint8Array(space.values.length), values = [];
    let at = 0;
    for (let ev = 0; ev <= kn.cap; ev++) {
      const mask = pairs?.[ev] ?? allIVs;
      for (let iv = 0; iv <= kn.ivCap; iv++, at++) {
        const i = group.byPair[at];
        if (seen[i] || !(mask & bit(iv))) continue;
        seen[i] = 1;
        values.push({ ev, i, bit: storedBit(i) });
      }
    }
    cache.set(pairs, values);
    return values;
  };
  const profiles = [];
  for (const { names, row, min, cost } of rows) {
    const reserve = cost - axes.reduce((v, a) => v + min[a.stat], 0);
    const seen = new Set();
    for (const name of names[0] ? names : axes[0].space.sets.flatMap(g => g.natures)) {
      const indices = axes.map(a => a.space.sets.findIndex(g => g.natures.includes(name)));
      if (seen.has(indices.join())) continue;
      seen.add(indices.join());
      profiles.push({ reserve, row: axes.map((a, i) => prices(a.space, a.space.sets[indices[i]], row[a.stat])) });
    }
  }
  return id => {
    const masks = axes.map(a => a.possible.get(id) ?? -1n);
    const links = axes.map(a => a.links?.get(id));
    for (const { reserve, row } of profiles) {
      starts: for (const h of row[hp] || [{ ev: 0, bit: 1n }]) {
        if (hp >= 0 && !(masks[hp] & h.bit)) continue;
        let spent = reserve + h.ev;
        if (spent > kn.budget) continue;
        for (let i = 0; i < axes.length; i++) {
          if (i === hp) continue;
          const best = row[i].find(v => (masks[i] & v.bit) && (!links[i] || (links[i][v.i] & h.bit)));
          if (!best) continue starts;
          spent += best.ev;
          if (spent > kn.budget) continue starts;
        }
        return true;
      }
    }
    return false;
  };
}

// At each maximum, an original item or ability gives a product of
// stat masks. Split on the choices that still fit each value, leaving
// the last stat as their union. Even when several choices explain the
// same set the products are disjoint. A wide product falls back to
// pairwise links without using any partial results.
function commonEquipment(axes, omitted, rec, kind) {
  const hp = axes.find(a => a.stat === 'hp');
  const stats = axes.filter(a => a !== hp).sort((a, b) => !!a.links - !!b.links);
  if (!hp && stats.some(a => a.links)) return;
  const items = [...axes[0].possible.keys()].filter(id => !omitted.has(id));
  const groups = new Map();
  for (const id of items) {
    const row = axes.map(a => a.possible.get(id) ?? -1n);
    const key = row.concat(stats.map(a => a.links?.get(id)?.join(','))).join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(id);
  }
  if (!groups.size || groups.size > 24) return;
  // Even a single remaining class can tighten a defence at a given
  // maximum. The earlier HP path included the now excluded classes.
  if (groups.size === 1 && (!omitted.size || !stats.some(a => a.links))) return;
  const fits = affordableEquipment(axes, rec.kn);
  const lost = [...groups].filter(([, ids]) => !fits(ids[0]));
  if (lost.length === groups.size || lost.some(([, ids]) => ids.includes(toID(rec.pokemon.set[kind])))) return;
  for (const [key, ids] of lost) {
    for (const id of ids) omitted.add(id);
    groups.delete(key);
  }
  // Even with just HP and one defence, the item that permits the
  // maximum may not permit this defence at that same maximum.
  if (axes.length < 2 || (axes.length < 3 && !stats[0].links)) return;
  // Split first on the flat stats. Only then distinguish maxima,
  // so an unchanged offensive mask can be counted once across them.
  const dependent = stats.findIndex(a => a.links);
  const flat = dependent < 0 ? stats.length - 1 : dependent;
  const ids = [...groups.values()].map(ids => ids[0]);
  const products = [];
  const size = hp?.space.values.length || 1;
  const classes = new Map(), slots = new Map();
  function split(h, ids, prefix, parts) {
    const col = prefix.length, a = stats[col];
    const masks = ids.map(id => {
      let mask = a.possible.get(id) ?? -1n;
      if (col < flat) return mask;
      const bit = storedBit(h), link = a.links?.get(id);
      if (hp && !((hp.possible.get(id) ?? -1n) & bit)) return 0n;
      if (link) for (let i = 0; i < link.length; i++) if (!(link[i] & bit)) mask &= ~storedBit(i);
      return mask;
    });
    if (col === stats.length - 1) {
      // Each flat prefix gets the same slots at every maximum. A
      // varying number of defence branches would otherwise make
      // unrelated stats (often Speed) appear to vary with HP.
      const fixed = prefix.slice(0, flat);
      let slot = fixed.join(',');
      while (parts.has(slot)) slot += '+';
      if (!slots.has(slot)) slots.set(slot, [...fixed, ...Array(stats.length - flat).fill(0n)]);
      parts.set(slot, [...prefix, masks.reduce((m, n) => m | n, 0n)]);
      // Many of these partitions merge across all maxima. Bound the
      // scratch table here and apply the reading limit after merging.
      return slots.size <= 16;
    }
    const key = col + ':' + masks.join();
    if (!classes.has(key)) {
      const byItems = new Map();
      for (let i = 0; i < a.space.values.length; i++) {
        const bit = storedBit(i);
        const items = masks.reduce((m, mask, j) => mask & bit ? m | (1 << j) : m, 0);
        if (items) byItems.set(items, (byItems.get(items) || 0n) | bit);
      }
      classes.set(key, byItems);
    }
    for (const [items, mask] of classes.get(key)) {
      if (!split(h, ids.filter((_, j) => items & (1 << j)), [...prefix, mask], parts)) return false;
    }
    return true;
  }
  for (let h = 0; h < size; h++) {
    const parts = new Map();
    if (!split(h, ids, [], parts)) return;
    products.push(parts);
  }
  const length = slots.size;
  for (const [h, parts] of products.entries()) {
    products[h] = Array.from(slots, ([slot, empty]) => parts.get(slot) || empty.slice());
  }
  // Keep the compact link where the HP walk already joined these
  // same two inputs. There is only one union per maximum here.
  if (stats.length === 1 && rec.kn.link?.stat === stats[0].stat) {
    const prior = rec.links?.get(stats[0].stat);
    if (prior?.maximum === hp.space && prior.axis.space === stats[0].space) {
      const support = products.map((parts, h) => (prior.support[h] & parts[0][0]).toString(16));
      if (support.every((mask, h) => mask === rec.kn.link.support[h])) return { axes: [] };
      return { link: { ...rec.kn.link, support } };
    }
  }
  // Merge rectangles that differ in only one dimension.
  let branches = sequence(length);
  for (let col = stats.length - 2; col >= 0; col--) {
    const merged = new Map();
    for (const branch of branches) {
      const key = products.map(p => p[branch]?.filter((_, j) => j !== col).join(',')).join('|');
      if (!merged.has(key)) merged.set(key, branch);
      else for (const parts of products) if (parts[branch]) parts[merged.get(key)][col] |= parts[branch][col];
    }
    branches = [...merged.values()];
  }
  if (branches.length > 8) return;
  return { axes: packedBranches(hp?.space, stats, products, branches) };
}

// A branch names a disjoint product at each maximum. Record which
// simulator inputs give those stored values, separately by nature.
function packedBranches(maximum, stats, products, branches) {
  const axesOut = [];
  for (const [branch, index] of branches.entries()) {
    for (const [col, { stat, space }] of stats.entries()) {
      const groups = space.sets.map(({ natures, byInput }) => {
        const cache = new Map();
        const support = (maximum?.sets[0].byInput || [0]).map(h => {
          const mask = products[h][index]?.[col] ?? 0n;
          if (!cache.has(mask)) cache.set(mask, byInput.reduce((m, j, v) =>
            mask & storedBit(j) ? m | storedBit(v) : m, 0n).toString(16));
          return cache.get(mask);
        });
        return { natures, support: new Set(support).size === 1 ? [support[0]] : support };
      });
      axesOut.push({ stat, groups, branch });
    }
  }
  return axesOut;
}

// A newly read Speed may allow every item at every surviving value.
// If it has no link to another stat, keep trying the damage inputs
// instead of losing their earlier links.
function equipmentPairs(axes, omitted) {
  const rows = [];
  for (const [i, first] of axes.entries()) {
    for (const other of axes.slice(i + 1)) {
      const pairs = new Map();
      for (const [id, left] of first.possible) {
        if (omitted?.has(id)) continue;
        const right = other.possible.get(id) ?? -1n;
        if (left && right) pairs.set(left, (pairs.get(left) || 0n) | right);
      }
      const support = first.space.values.map((_, i) => {
        let mask = 0n;
        for (const [left, right] of pairs) if (left & storedBit(i)) mask |= right;
        return mask;
      });
      if (new Set(support.filter(Boolean)).size < 2) continue;
      const groups = [];
      for (const a of first.space.sets) for (const b of other.space.sets) {
        const natures = a.natures.filter(n => b.natures.includes(n));
        if (!natures.length) continue;
        const converted = new Map();
        const table = a.byInput.map(i => {
          const mask = support[i];
          if (!converted.has(mask)) converted.set(mask, b.byInput.reduce((m, j, v) =>
            mask & storedBit(j) ? m | storedBit(v) : m, 0n).toString(16));
          return converted.get(mask);
        });
        groups.push({ natures, support: table });
      }
      rows.push({ by: first.stat, stat: other.stat, groups });
    }
    if (rows.length) break;
  }
  return rows;
}

function projectEquipment(rec, space, { own, possible, stat }, omitted, previous) {
  let support = 0n;
  for (const [id, fits] of possible) if (!omitted.has(id)) support |= fits;
  if (!(support & storedBit(own)) || !space.values.some((_, i) =>
    (!space.allowed || space.allowed[i]) && !(support & storedBit(i)))) return;
  const before = previous || evSummary(rec.kn);
  project(rec, stat, space, space.values.map((_, i) => !!(support & storedBit(i))));
  return before;
}

// Two observations can each allow an investment only with different
// items or abilities. Join completed rows by one original slot at a
// time, leaving the other free to differ. The fallback links the
// first informative stat to the others separately, keeping more.
function equipmentLinks(table, refused, events, turn, summaries, kind) {
  const holders = new Map();
  for (const [space, { rec, stat, possible, links, own }] of table) {
    if (!holders.has(rec)) holders.set(rec, []);
    holders.get(rec).push({ space, stat, possible, links, own });
  }
  for (const [rec, axes] of holders) {
    const omitted = refused.get(rec.id);
    const reading = equipmentReading(rec, axes, omitted, kind);
    let before;
    if (kind === 'ability') {
      // The hit can fit a different ability at each stat value.
      // Keep the union after requiring one ability across hits.
      for (const axis of axes) {
        const previous = projectEquipment(rec, axis.space, axis, omitted, before || summaries?.get(rec.kn));
        before ||= previous;
      }
    }
    if (!reading && !before) continue;
    before ||= lastSummary(rec.kn, summaries);
    if (reading) intersectEVs(rec.kn, reading);
    const change = cut(rec, before, summaries);
    if (change.after < change.before) events.push({
      turn, what: `${rec.name}'s stats with one ${kind === 'item' ? 'held item' : 'ability'}`, cuts: [change],
    });
  }
}

function equipmentReading(rec, axes, omitted, kind) {
  if (!axes.length) return;
  axes.sort((a, b) => Number(b.stat === 'spe') - Number(a.stat === 'spe'));
  const reading = commonEquipment(axes, omitted, rec, kind) || { axes: equipmentPairs(axes, omitted) };
  if (reading.link || reading.axes.length) return { ...reading, pairs: {} };
}

// A changed stat needs an identified forme on this stay. On a
// return, use only what the entrance itself shows. Never borrow the
// last announcement for a transformation or an ambiguous replacement.
function announcedFormes({ battle, view, byIdent, suggest }) {
  const changes = new Map();
  if (suggest) return changes;
  for (const { line, at } of view) {
    if (!/^\|(?:detailschange|-formechange|switch|drag|replace|-transform)\|/.test(line)) continue;
    const [, kind, who, details] = line.split('|');
    const rec = byIdent.get(`${identSide(who)}:${identName(who)}`);
    if (!rec) continue;
    if (!changes.has(rec)) {
      if (kind !== 'detailschange' && kind !== '-formechange') continue;
      changes.set(rec, []);
    }
    const name = kind !== 'replace' && kind !== '-transform' && details?.split(',')[0];
    const forme = name && battle.dex.species.get(name);
    changes.get(rec).push({ at, forme: forme?.exists ? forme : null });
  }
  return changes;
}

/** Called within evidence.mjs's instrumented replay. Unknown or remapped
 * stored Speed, an unidentified forme or an unexplained action speed leaves the
 * order unused. The existing order reader does every comparison, including
 * uncertain priorities and the union over hidden equipment. */
function readTraining(context) {
  // The simulator comparison still uses the original lines. Only
  // attribute observations after a later replacement has settled them.
  if (context.view.some(e => e.line.startsWith('|replace|'))) {
    const lines = unmaskIllusion(context.view.map(e => e.line)).lines;
    context = { ...context, view: context.view.map((e, i) => ({ ...e, line: lines[i] })) };
  }
  // readHP scans the view before the simulator walks the inputs. A
  // later reveal may name a prior actor, but no later HP is evidence.
  const cutoff = context.prefix?.cutoffAt;
  if (cutoff < Infinity) context = { ...context, view: context.view.filter(e => e.at < cutoff) };
  const { battle, recs, state, events, checks, tainted } = context;
  const changes = announcedFormes(context);
  const inputs = new Map();
  const spaceOf = (rec, stat) => {
    const key = rec.id + '|' + stat;
    if (!inputs.has(key)) {
      const formes = changes.get(rec)?.map(x => x.forme).filter(Boolean);
      const space = inputSpace(battle, rec, stat, formes);
      // A pin or a fixed origin can leave several inputs. Project
      // the union of their simulator values before asking for rolls.
      if (rec.kn.pairs[stat] && (stat === 'hp' || context.origins?.has(rec.kn))) {
        project(rec, stat, space, new Uint8Array(space.values.length).fill(1));
      }
      inputs.set(key, space);
    }
    return inputs.get(key);
  };
  const displays = new Map();
  const displaysFor = (rec, max) => {
    const key = `${rec.exact}|${max}`;
    if (!displays.has(key)) displays.set(key, healthDisplays(rec.pokemon, rec.exact, max));
    return displays.get(key);
  };
  const chains = new Map();
  const links = context.suggest ? null : damageLinks();
  readHP(context, spaceOf, displaysFor);
  if (context.originalAbilities && !context.suggest && battle.gen === 9) watchReturns(context, spaceOf, displaysFor, chains);
  const spaces = new Map();
  const currentForme = rec => !rec.pokemon.transformed && (rec.pokemon.species === rec.startSpecies ||
    changes.get(rec)?.findLast(e => e.at < battle.log.length)?.forme === rec.pokemon.species);
  // The two HP displays must both follow any forme announcement.
  // Reuse the initial keys only if every possible maximum stayed the same.
  const stableHP = rec => {
    const p = rec.pokemon;
    if (!currentForme(rec) || p.baseMaxhp !== p.maxhp) return;
    // priorHealth stops at a forme change. The known side needs
    // only its current maximum, with no initial inputs to project.
    if (rec.kn.known) return { values: [p.maxhp] };
    const space = spaceOf(rec, 'hp');
    if (p.species === rec.startSpecies || currentMaxima(rec, space)?.every((max, i) => max === space.values[i])) return space;
  };
  const speedInputs = (actor, read, real) => {
    const p = actor.pokemon;
    if (actor.unmapped.has('spe')) return null;
    const rec = actor.deps.spe?.owner || actor;
    if (rec !== actor && (!context.originalAbilities || !p.transformed || rec.unmapped.has('spe') ||
        rec.deps.spe || p.species !== rec.pokemon.species)) return null;
    if (!currentForme(rec) || p.storedStats.spe !== battle.statModify(p.species.baseStats, rec.pokemon.set, 'spe')) return null;
    if (rec.kn.known) return { owner: rec.id, table: Float64Array.of(real), ownSpeed: real };
    if (!spaces.has(rec)) {
      const space = spaceOf(rec, 'spe');
      spaces.set(rec, space);
      rec.flat.spe = new Uint8Array(space.values.length);
      for (const { byPair } of space.sets) {
        let at = 0;
        for (let ev = 0; ev <= rec.kn.cap; ev++) {
          for (let iv = 0; iv <= rec.kn.ivCap; iv++) {
            if ((rec.kn.pairs.spe?.[ev] ?? allIVs) & bit(iv)) rec.flat.spe[byPair[at]] = 1;
            at++;
          }
        }
      }
    }
    const saved = p.storedStats.spe;
    try {
      const space = spaces.get(rec);
      const values = p.species === space.species ? space.values : space.byForme?.get(p.species);
      if (!values) return null;
      const table = Float64Array.from(values, value => {
        p.storedStats.spe = value;
        return read();
      });
      return { owner: rec.id, table, ownSpeed: real };
    } finally { p.storedStats.spe = saved; }
  };
  for (const rec of recs) {
    rec.startSpecies = rec.pokemon.species;
    rec.flat = { spe: Uint8Array.of(1) };
  }
  // Ask runImmunity before later turns can change the probe's
  // types or volatiles. Apply the result only after the taint check.
  const typing = !context.suggest && readTypes(context);
  const heldStats = new Map(), abilityStats = new Map(), orders = new Map();
  const refused = new Map(), refusedAbilities = new Map();
  let revisit;
  // A private HP trial returns its proposals before the order pass.
  // It never reads a Speed table or projects an order.
  const speed = !context.suggest && attachSpeed(battle, {
    ...context, sync() {}, frames: null, unmaskedAfter: () => false, speedInputs,
    measure: rec => rec.flat.spe.slice(),
    cutOf(rec, previous) {
      if (rec.kn.known || !rec.flat.spe.some((v, i) => v !== previous[i])) return null;
      const before = evSummary(rec.kn);
      project(rec, 'spe', spaces.get(rec), rec.flat.spe);
      return cut(rec, before, context.summaries);
    },
  });
  return {
    state,
    spaceOf(rec, stat) {
      const space = spaceOf(rec, stat);
      const values = space.byForme?.get(rec.pokemon.species);
      return values && values !== space.values ? { ...space, values } : space;
    },
    // Only completed hits enter these maps. An unassigned slot
    // represents every inert choice, even ones that were active on
    // the earlier hit, so it must keep the entire input space.
    earlierChoices(slot) {
      if (!context.originalAbilities || context.suggest) return slot;
      const table = slot.kind === 'item' ? heldStats : abilityStats;
      const refused = new Set();
      for (const { rec, possible } of table.values()) {
        if (rec !== slot.rec) continue;
        for (const [id, mask] of possible) if (id && !mask) refused.add(id);
      }
      if (!refused.size) return slot;
      const ids = slot.ids.filter(id => !refused.has(id));
      return ids.length && ids.length < slot.ids.length ? { ...slot, ids } : slot;
    },
    earlierRows(rec, stat, item, ability) {
      if (!context.originalAbilities || context.suggest) return;
      const space = spaceOf(rec, stat);
      const held = item ? heldStats.get(space)?.possible.get(item) : undefined;
      const innate = ability ? abilityStats.get(space)?.possible.get(ability) : undefined;
      if (held === undefined && innate === undefined) return;
      const mask = (held ?? -1n) & (innate ?? -1n);
      return i => mask & storedBit(i);
    },
    // getBestStat with unmodified=true reads each stat separately.
    // Sort each input by the simulator's getStat under each nature,
    // giving the winner the weakest possible untested competitors.
    highest(rec, best, unboosted, getBestStat) {
      const p = rec.pokemon;
      // Before Showdown 08e1601d7 even a pick made after a boost
      // compared only the original stored stats.
      if (tainted() || p.species !== rec.startSpecies || !(context.date >= Date.UTC(2022, 11, 1))) return;
      const stats = STAT_IDS.filter(s => s !== 'hp');
      if (stats.some(s => p.storedStats[s] !== battle.statModify(p.species.baseStats, p.set, s))) return;
      const spaces = stats.map(s => spaceOf(rec, s));
      const probe = Object.create(p);
      probe.storedStats = { ...p.storedStats };
      const favored = spaces.map(({ sets, values }, i) => {
        const stat = stats[i], options = new Map();
        for (const { byInput, natures } of sets) {
          const order = Array.from(byInput, (index, input) => {
            probe.storedStats[stat] = values[index];
            return { score: probe.getStat(stat, unboosted, true), index, input };
          }).sort((a, b) => a.score - b.score);
          for (const name of natures) options.set(name, { byInput, order });
        }
        return options;
      });
      const masks = spaces.map(({ values }) => new Uint8Array(values.length));
      const conditions = stats.map(() => new Map());
      const winner = stats.indexOf(best);
      let viable = 0;
      for (const nature of favored[0].keys()) {
        const options = favored.map(m => m.get(nature));
        for (const [i, stat] of stats.entries()) probe.storedStats[stat] = spaces[i].values[options[i].order[0].index];
        // Sweep from the weakest winner to the strongest. Each rival
        // it beat stays beaten, so resume at the first one it did not.
        // Showdown settles every boundary, including ties.
        for (const [i, stat] of stats.entries()) {
          const { order } = options[i], support = [];
          let at = 0, allowed = 0n;
          for (const { index, input } of options[winner].order) {
            probe.storedStats[best] = spaces[winner].values[index];
            if (i === winner) {
              if (getBestStat.call(probe, unboosted, true) !== best) continue;
              masks[i][index] = 1;
              viable++;
              allowed |= storedBit(input);
            } else {
              while (at < order.length) {
                probe.storedStats[stat] = spaces[i].values[order[at].index];
                if (getBestStat.call(probe, unboosted, true) !== best) break;
                masks[i][order[at].index] = 1;
                allowed |= storedBit(order[at++].input);
              }
              support[input] = allowed;
            }
          }
          probe.storedStats[stat] = spaces[i].values[order[0].index];
          conditions[i].set(nature, i === winner ? [allowed] : support);
        }
      }
      // Each winning input can multiply every HP row of this nature.
      // Keep narrow comparisons exact. Group broader ones in divisions
      // of the old 24-input bands, retaining every answer in a group.
      const width = [1, 2, 3, 4, 6, 8, 12].find(w => viable <= 8 * NATURES * w) || 24;
      // Check the live set with its own nature and winning input.
      const own = favored[winner].get(p.set.nature)?.byInput;
      if (!own?.some((index, w) => spaces[winner].values[index] === p.storedStats[best] &&
        stats.every((stat, i) => {
          const support = conditions[i].get(p.set.nature);
          const mask = axisAt(support, w);
          return favored[i].get(p.set.nature).byInput.some((v, j) =>
            spaces[i].values[v] === p.storedStats[stat] && (mask & storedBit(j)));
        }))) return;
      return () => {
        if (tainted()) return;
        const before = evSummary(rec.kn);
        // Keep at most one winning stat as a shared input. A later
        // different winner contributes its union, for both exact queries
        // and projections. Item links never consume this allowance.
        const earlier = rec.kn.axes?.find(a => a.width)?.by;
        for (const [i, stat] of stats.entries()) {
          if (!masks[i].every(Boolean)) project(rec, stat, spaces[i], masks[i]);
          const groups = new Map();
          let tighter = false, joint = false;
          for (const [nature, rows] of conditions[i]) {
            const step = earlier && earlier !== best ? rows.length : width;
            const masksByWinner = [];
            for (let j = 0; j < rows.length; j += step) masksByWinner.push(rows.slice(j, j + step).reduce((a, b) => a | b));
            const varies = masksByWinner.some(x => x !== masksByWinner[0]);
            joint ||= varies;
            const support = (varies ? masksByWinner : masksByWinner.slice(0, 1)).map(x => x.toString(16));
            const key = support.join();
            if (!groups.has(key)) groups.set(key, { natures: [], support });
            groups.get(key).natures.push(nature);
            tighter ||= favored[i].get(nature).byInput.some((index, j) => masks[i][index] && !(masksByWinner[0] & storedBit(j)));
          }
          if (tighter || joint) (rec.kn.axes ||= []).push({ stat, groups: [...groups.values()], ...(joint && { by: best, width }) });
        }
        const change = cut(rec, before);
        if (change.initialStats || change.narrowed.length || change.after < change.before) events.push({
          turn: battle.turn, what: `${rec.name}'s highest stat`, shown: best, cuts: [change],
        });
      };
    },
    // A public effect can act on someone other than its holder. For
    // DamagingHit the callback also gets the previous damage as input.
    // When not replaying every compatible loss, require the exact amount.
    recipient(holder, damage) {
      if (context.suggest) return;
      const i = context.view.findIndex(e => e.at >= battle.log.length);
      const line = context.view[i]?.line;
      if (!line || tagsOf(line).of !== String(holder)) return;
      if (damage !== undefined) {
        const owner = context.byPokemon.get(holder);
        if (!owner?.exact || !owner.kn.known || i < 1) return;
        const hit = healthChange(context, owner, context.view[i - 1].at);
        if (hit?.after.kind !== '-damage' || hit.tags.from ||
            Number(hit.before.token.split('/')[0]) - Number(hit.after.token.split('/')[0]) !== damage) return;
      }
      const who = line.split('|')[2];
      return recs.find(rec => rec.pokemon.isActive && rec.pokemon !== holder && String(rec.pokemon) === who);
    },
    exactLoss(target) {
      if (!target.kn.known || !target.exact || context.suggest) return;
      const d = healthChange(context, target);
      if (d?.after.kind === '-damage' && !d.tags.from) {
        return Number(d.before.token.split('/')[0]) - Number(d.after.token.split('/')[0]);
      }
    },
    attackerHP(rec) {
      const p = rec.pokemon;
      if (tainted() || p.transformed || p.species !== rec.startSpecies || p.baseMaxhp !== p.maxhp) return;
      const i = context.view.findIndex(e => e.at >= battle.log.length);
      const prior = priorHealth(context, rec, i);
      if (!prior) return;
      const starts = [];
      for (const maxhp of spaceOf(rec, 'hp').values) {
        const values = displaysFor(rec, maxhp).get(prior.before.token);
        for (const hp of values || []) starts.push({ hp, maxhp });
      }
      if (starts.some(s => s.hp === p.hp && s.maxhp === p.maxhp)) return starts;
    },
    damageStarts(target, knockout) {
      const d = healthChange(context, target, battle.log.length, knockout);
      // A raw roll can be lethal even when a Damage handler saves
      // the target. Only abbreviate the rows for a printed knockout.
      if (!d || d.after.kind !== '-damage' || d.tags.from || (knockout && d.after.token !== '0')) return;
      const space = spaceOf(target, 'hp');
      const starts = [];
      const maxima = currentMaxima(target, space);
      if (!maxima) return;
      // A smaller set of pre-hit HPs also earns fewer cache hits,
      // which can spend the ordinary row budget on an earlier table.
      // Keep every displayed start for these preparations. The final
      // projection still uses only maxima with a legal origin.
      const allowed = context.origins?.has(target.kn) ? null : space.allowed;
      for (const [j, max] of maxima.entries()) {
        if (allowed && !allowed[j]) continue;
        const displays = displaysFor(target, max);
        if (d.after.token !== '0' && !displays.has(d.after.token)) continue;
        for (const hp of displays.get(d.before.token) || []) starts.push([max, hp]);
      }
      return starts;
    },
    proposing: !!context.suggest,
    trialView: context.suggest && context.view,
    repeatHit: context.suggest?.repeatHit,
    rejectEntry: context.originalAbilities && !context.suggest && ((slot, rejected) => {
      const map = slot.kind === 'item' ? refused : refusedAbilities;
      if (!map.has(slot.rec.id)) map.set(slot.rec.id, new Set());
      for (const id of rejected) map.get(slot.rec.id).add(id);
      count('EV equipment ruled out on entry', rejected.length);
    }),
    rejectLock: context.originalAbilities && !context.suggest && ((rec, item) => {
      if (!refused.has(rec.id)) refused.set(rec.id, new Set());
      refused.get(rec.id).add(item);
      count('EV held items ruled out by a later move');
    }),
    outgoing: context.suggest?.outgoing,
    trialHistory: !!context.suggest?.history,
    damage: damageReader(context, spaceOf, displaysFor, chains, links, { heldStats, abilityStats, currentForme }),
    preparedPair: !context.suggest && damageReader(context, spaceOf, displaysFor, chains, null, { prepared: true }),
    fixedDamage: context.suggest ? null : fixedDamageReader(context, stableHP, displaysFor, chains),
    residual: residualReader(context, stableHP, displaysFor, chains),
    recoil: responseReader(context, stableHP, displaysFor, chains, links),
    drain: responseReader(context, stableHP, displaysFor, chains, links, true),
    contact: responseReader(context, stableHP, displaysFor, chains, links),
    delayed: delayedReader(context, spaceOf, displaysFor, chains, links),
    finish() {
      state.ended = true;
      if (context.suggest) return context.suggest.finish(chains, spaceOf, displaysFor);
      const rules = speed.rules();
      if (tainted()) return;
      // Only equipment that still fits the damage can support an
      // opponent's Speed. Keep starting abilities only where tracked.
      const rejectEmpty = (table, lost) => {
        for (const { rec, possible } of table.values()) {
          if (!lost.has(rec.id)) lost.set(rec.id, new Set());
          for (const [id, fits] of possible) if (!fits) lost.get(rec.id).add(id);
        }
      };
      rejectEmpty(heldStats, refused);
      if (context.originalAbilities) rejectEmpty(abilityStats, refusedAbilities);
      speed.apply(rules, refused, (rec, ids, supported, kind = 'item') => {
        if (kind === 'ability' && !context.originalAbilities) return;
        // An attack the shared reader alone can read may still need
        // this order. Keep such orders separate until that pass finishes.
        const table = kind === 'ability' ? abilityStats : refused.has(rec.id) ? heldStats : orders;
        const space = spaces.get(rec);
        if (!space) return;
        const possible = new Map(), prior = table.get(space)?.possible, masks = new Map();
        for (const id of ids) {
          const alive = supported(id);
          if (!alive) continue;
          if (!masks.has(alive)) masks.set(alive, alive.reduce((m, yes, i) => yes ? m | storedBit(i) : m, 0n));
          possible.set(id, masks.get(alive) & (prior?.get(id) ?? -1n));
        }
        const own = space.own ?? space.values.indexOf(rec.pokemon.storedStats.spe);
        if (own >= 0 && ((possible.get(toID(rec.pokemon.set[kind])) ?? 0n) & storedBit(own))) {
          table.set(space, { rec, stat: 'spe', own, possible, links: table.get(space)?.links });
        }
      }, refusedAbilities);
      for (const [space, axis] of heldStats) {
        const { rec } = axis;
        if (!space.allowed) continue;
        const before = projectEquipment(rec, space, axis, refused.get(rec.id));
        if (!before) continue;
        events.push({ turn: battle.turn, what: `${rec.name}'s hits with one held item`, cuts: [cut(rec, before, context.summaries)] });
      }
      links?.finish(context);
      // The one-link representation avoids splitting nature profiles by
      // maximum. If several stats share a maximum, the shared reader's
      // tables can keep them all, at the same HP input in every row.
      for (const rec of recs) {
        if (!rec.links?.size && !rec.endpoints) continue;
        const { kn } = rec, width = kn.ivCap + 1;
        const before = evSummary(kn);
        const names = [];
        for (const [stat, { maximum, support, axis }] of rec.links || []) {
          names.push(battle.dex.stats.names[stat]);
          if (rec.links.size === 1) {
            kn.link = {
              stat, hp: packedInput(maximum.sets[0].byPair, width),
              groups: axis.space.sets.map(({ natures, byPair }) => ({ natures, ...packedInput(byPair, width) })),
              support: support.map(bits => bits.toString(16)),
            };
          } else {
            const maxima = maximum.sets[0].byInput;
            const groups = axis.space.sets.map(({ natures, byInput }) => {
              const bits = byInput.map(storedBit);
              return { natures, support: maxima.map(h => bits.reduce((m, b, j) =>
                support[h] & b ? m | storedBit(j) : m, 0n).toString(16)) };
            });
            (kn.axes ||= []).push({ stat, groups });
          }
        }
        if (rec.endpoints) {
          const { maximum, axes, products, width } = rec.endpoints;
          for (const { stat } of axes) if (!names.includes(battle.dex.stats.names[stat])) names.push(battle.dex.stats.names[stat]);
          (kn.axes ||= []).push(...packedBranches(maximum, axes, products, sequence(width)));
        }
        const change = cut(rec, before, context.summaries);
        if (change.after < change.before) events.push({
          turn: battle.turn, what: `${rec.name}'s linked investments`,
          shown: `HP and ${names.join(' and ')} across observed hits`, cuts: [change],
        });
      }
      const losses = () => [...refused.values(), ...refusedAbilities.values()].reduce((n, ids) => n + ids.size, 0);
      const lostBefore = losses();
      equipmentLinks(heldStats, refused, events, battle.turn, context.summaries, 'item');
      // A later hit can settle a stat the first ability check left
      // open. Ask for the same starting ability at every surviving
      // value, including the HP maximum paired with each defence.
      for (const [space, { rec, possible, links, stat }] of abilityStats) {
        if (!refusedAbilities.has(rec.id)) refusedAbilities.set(rec.id, new Set());
        const joint = rec.links?.get(stat);
        const hp = joint && abilityStats.get(joint.maximum);
        const supports = (id, mask) => space.values.some((_, i) => {
          if (!(mask & storedBit(i)) || (space.allowed && !space.allowed[i])) return false;
          const maxima = links?.get(id);
          if (!maxima || !hp || joint.axis.space !== space) return true;
          const fits = maxima[i] & (hp.possible.get(id) ?? -1n);
          return joint.support.some((row, h) => (row & storedBit(i)) && (fits & storedBit(h)));
        });
        const lost = [...possible].filter(([id, mask]) => !supports(id, mask));
        if (lost.some(([id]) => id === toID(rec.pokemon.set.ability))) continue;
        for (const [id] of lost) refusedAbilities.get(rec.id).add(id);
      }
      if (context.originalAbilities && abilityStats.size) {
        equipmentLinks(abilityStats, refusedAbilities, events, battle.turn, context.summaries, 'ability');
      }
      // A holder's hits and orders can each fit an item or ability
      // but require incompatible investments. Recheck the other
      // actors' Speed bounds without the newly excluded choices.
      if (losses() > lostBefore) speed.apply(rules, refused, null, refusedAbilities);
      // The shared HP reader may rule out equipment that still
      // supported another actor's Speed. Reuse the completed orders.
      const prior = losses();
      revisit = () => {
        if (losses() === prior) return [];
        const from = events.length;
        speed.apply(rules, refused, null, refusedAbilities);
        return events.slice(from);
      };
      if (typing) applyTypes(typing, events, context.summaries);
    },
    result: () => ({ checks, events, refused, refusedAbilities, revisit, hiddenTaint: tainted(),
      item: [...heldStats, ...orders].map(([space, { rec, ...axis }]) => ({ id: rec.id, space, ...axis })),
      ability: [...abilityStats].map(([space, { rec, ...axis }]) => ({ id: rec.id, space, ...axis })),
    }),
  };
}

function possibleTeraTypes(validator, set) {
  const { dex, ruleTable } = validator;
  if (dex.gen !== 9 || ruleTable.has('terastalclause')) return;
  if (set.boxes?.teraType !== 'assumed' && set.teraType) return [set.teraType];
  const species = dex.species.get(set.species);
  if (species.requiredTeraType && ruleTable.has('obtainablemisc')) return [species.requiredTeraType];
  return dex.types.all().filter(t => t.exists && !t.isNonstandard && !validator.checkTeraType(set, t, {})).map(t => t.name);
}

// The shared pass can resolve another attack after orders and other
// hits have been read. Retain the same starting item or ability across both passes.
// Keep this work private until the entire pass has cleared its taint check.
function equipmentDamage(answer, knowledge, equipment, kind) {
  const field = kind === 'item' ? 'items' : 'abilities';
  const refused = kind === 'item' ? answer.refused : answer.refusedAbilities;
  const holders = new Map();
  function record(battle, { owner, stat, forme }, held, observed, attack) {
    const { id, pokemon } = owner;
    if (owner !== held.slot.rec || pokemon.transformed || forme !== pokemon.species ||
        forme !== battle.dex.species.get(pokemon.set.species)) return;
    if (!holders.has(id)) {
      const rec = { id, name: owner.name, kn: knowledge.get(id), pokemon: { set: pokemon.set } };
      const axes = new Map(answer[kind].filter(a => a.id === id).map(a => [a.space, a]));
      holders.set(id, { rec, axes });
    }
    const holder = holders.get(id), { rec, axes } = holder;
    const spaceFor = key => [...axes.keys()].find(space => axes.get(space).stat === key)
      || inputSpace(battle, { pokemon, kn: rec.kn }, key);
    const space = spaceFor(stat), maxHP = !attack && spaceFor('hp');
    if (space.species !== forme || (maxHP && maxHP.species !== forme)) return;
    const own = space.own ?? space.values.indexOf(owner.ownStat(stat, forme));
    if (held.fits) {
      const masks = new Map();
      for (const [choice, values] of held.fits) {
        masks.set(choice, space.values.reduce((mask, value, i) => values.has(value) ? mask | storedBit(i) : mask, 0n));
      }
      if (keepEquipment(axes, rec, held.slot, space, stat, own, masks)) holder.changed = true;
      return;
    }
    const ownHP = maxHP && maxHP.values.indexOf(owner.ownStat('hp'));
    // A public percentage may fit several starts and maxima. Keep
    // all maxima that allowed this amount from any surviving start.
    const losses = new Map();
    for (const [amount, maxima] of observed) {
      if (attack) losses.set(amount, []);
      else {
        const indices = maxHP.values.flatMap((m, j) => maxima.has(m) ? [j] : []);
        if (indices.length) losses.set(amount, indices);
      }
    }
    if (keepDamageSupport(axes, { rec, stat, space, own }, held, losses, null, maxHP, ownHP)) holder.changed = true;
  }
  function finish(id, before) {
    const holder = holders.get(id);
    if (!holder?.changed) return;
    const { rec, axes } = holder;
    const choices = equipment.get(id), omitted = new Set(refused.get(id));
    for (const { possible } of axes.values()) {
      for (const [value, mask] of possible) if (!mask) omitted.add(value);
    }
    const reading = equipmentReading(rec, Array.from(axes, ([space, axis]) => ({ ...axis, space })), omitted, kind);
    if (reading) intersectEVs(rec.kn, reading);
    for (const [space, axis] of axes) projectEquipment(rec, space, axis, omitted, before);
    const kept = choices[field].filter(value => !omitted.has(toID(value)));
    if (kept.some(value => toID(value) === toID(rec.pokemon.set[kind]))) {
      choices[field] = kept;
      refused.set(id, omitted);
    }
    return true;
  }
  return { record, finish };
}

// Project the shared reader's completed observations. Keep the serialized
// tables in input coordinates. A class groups only identical support.
function intersectHits(kn, rec) {
  const hp = rec.keys.reduce((mask, h) => mask | storedBit(h), 0n);
  const pairs = sequence(kn.cap + 1).map(e => Number((hp >> BigInt(e >> 2)) & 0xffffffffn));
  intersectEVs(kn, { pairs: { hp: pairs }, conditional: {} });
  if (!rec.natureSupport) return;
  for (const stat of Object.keys(rec.natureSupport.values().next().value)) {
    const groups = new Map();
    for (const [nature, axes] of rec.natureSupport) {
      const cells = axes[stat];
      const support = [];
      for (let base = 0; base < cells.length; base += EV_INPUTS) {
        let mask = 0n;
        for (let v = 0; v < EV_INPUTS; v++) if (cells[base + v]) mask |= storedBit(v);
        support.push(mask.toString(16));
      }
      const key = support.join();
      if (!groups.has(key)) groups.set(key, { natures: [], support });
      groups.get(key).natures.push(nature);
    }
    (kn.axes ||= []).push({ stat, groups: [...groups.values()] });
  }
}

// A current-generation species with no earlier evolution, transfer
// or other move source can require an event even with no moves known.
function eventInputs(validator, set, date) {
  const { dex } = validator;
  const species = dex.species.get(set.species);
  if (species.gen !== dex.gen || species.prevo || species.battleOnly) return;
  const data = validator.getEventOnlyData(species);
  if (!data || data.species.prevo || data.species.gen !== dex.gen) return;
  for (const form of new Set([species, data.species])) {
    const sources = dex.species.getLearnsetData(form.id);
    if (sources.pokemonGoData || sources.encounters?.length ||
        Object.values(sources.learnset || {}).some(list => list.some(s => !/^9[MLS]/.test(s)))) return;
  }
  // Use the most permissive level, no claimed Hidden Power type
  // and a fresh set for each call. validateEvent may fill fields.
  const accepts = (event, ivs) => !validator.validateEvent({
    species: species.name, ability: species.abilities[0], moves: [], ivs,
    gender: event.gender, shiny: event.shiny === true, level: 100,
  }, validator.allSources(species), event, data.species);
  if (!data.eventData.length || data.eventData.some(e => e.generation !== dex.gen)) return;
  // Without a fixed IV table the pinned validator distinguishes
  // only maximal and nonmaximal IVs. Ask about every such pattern
  // on every possible event. The last of these tables appeared in
  // Showdown's DLC 1 event data (021f17973). Leave earlier logs open.
  if (date >= Date.UTC(2023, 8, 21, 19, 5, 57) &&
      data.eventData.every(e => !e.ivs && e.perfectIVs && accepts(e, statsWith(() => 31)))) {
    const ivClasses = sequence(1 << STAT_IDS.length).filter(n =>
      data.eventData.some(e => accepts(e, statsWith((s, j) => n & bit(j) ? 31 : 0))));
    if (ivClasses.length < 1 << STAT_IDS.length) return { ivClasses };
    return;
  }
  // With fixed tables a union per stat deliberately allows mixes of
  // different events.
  const masks = statsWith(() => 0);
  for (const event of data.eventData) {
    if (!STAT_IDS.every(s => valid(event.ivs?.[s], 31)) || !accepts(event, { ...event.ivs })) return;
    for (const s of STAT_IDS) {
      for (let iv = 0; iv <= 31; iv++) if (accepts(event, { ...event.ivs, [s]: iv })) masks[s] |= bit(iv);
    }
  }
  if (STAT_IDS.every(s => masks[s] & bit(set.ivs?.[s] ?? 31))) return { masks };
}

// With no claimed move or type, the pinned Gen 9 validateStats
// distinguishes IVs only by whether they are maximal. Ask it for
// every pattern, with the original unrestricted sources and without
// a shiny requirement. Skip uncertain starting formes.
function originClasses(validator, name) {
  const { dex } = validator;
  const species = dex.species.get(name);
  // A format that admits past species still asks its own validator
  // about their ordinary origins and their transfers separately.
  const past = species.isNonstandard === 'Past' && validator.ruleTable.has('+tag:past');
  if (!validator.ruleTable.isBanned('nonexistent') || (species.isNonstandard && !past) || species.battleOnly ||
      species.requiredItem || species.requiredItems || species.requiredAbility) return;
  // Use the source generations of the format itself. Its validator
  // can allow earlier origins for the same species in National Dex.
  const accepts = n => {
    const set = { species: name, moves: [], level: 100, shiny: false, evs: TeamValidator.fillStats({ hp: 4 }, 0),
      ivs: statsWith((s, j) => n & bit(j) ? 31 : 0) };
    return !validator.validateStats(set, species, validator.allSources(species), null).length;
  };
  if (accepts(0)) return;
  const classes = sequence(1 << STAT_IDS.length).filter(accepts);
  if (!classes.length) return;
  // The transfer validator can follow an earlier forme or
  // evolution even when this species has no transfer data itself.
  // Ask about the exact starting forme, leaving a rewrite open.
  const source = { species: name, moves: [], ability: species.abilities[0], level: 100, shiny: false };
  if (validator.validateForme(source).length || source.species !== name ||
      validator.getValidationSpecies(source).outOfBattleSpecies.id !== species.id) return;
  const transfer = ivs => validator.validatePokemonGo(species, { ...source, ivs }, validator.allSources(species));
  const problems = transfer(TeamValidator.fillStats(null, 31));
  if (problems === null) return { ivClasses: classes };
  if (problems.length) return;
  // With the pinned validator the least restrictive probe for one
  // IV has every other IV maximal. Probe pairs on small tables below.
  const ivTransfer = STAT_IDS.map(stat => {
    let mask = 0;
    for (let iv = 0; iv <= 31; iv++) {
      if (!transfer(TeamValidator.fillStats({ [stat]: iv }, 31))?.length) mask |= bit(iv);
    }
    return mask >>> 0;
  });
  if (ivTransfer.every(m => m & bit(31))) return { ivClasses: classes, ivTransfer, transfer };
}

// Starting from the single-IV masks, ask the validator which pairs
// still work with the remaining four IVs maximal. Only transfers
// need this table. The other sources do not change.
function transferLinks(transfer, masks) {
  const values = masks.map(mask => sequence(31).filter(iv => mask & bit(iv)));
  const links = [];
  for (const [i, first] of STAT_IDS.entries()) for (let j = 0; j < i; j++) {
    const support = Array(32).fill(masks[j]);
    for (const a of values[i]) for (const b of values[j]) {
      const ivs = TeamValidator.fillStats({ [first]: a, [STAT_IDS[j]]: b }, 31);
      if (transfer(ivs)?.length) support[a] = (support[a] & ~bit(b)) >>> 0;
    }
    if (support.some(m => m !== masks[j])) links.push([i, j, support]);
  }
  return links;
}

const ORIGIN_PROFILES = 320;

// Try the populated product before forgetting origins. Bound the scratch
// join by one EV pair table, then charge each distinct vector profile
// and the state bound for spending all but the last stat as before.
function fitsVectors(joint, profiles, size, budget) {
  if (size * profiles.length > (joint.cap + 1) ** 2) return false;
  const domains = evDomains(joint, true, budget);
  if (!domains) return false;
  const sizes = STAT_IDS.map(s => new Set(domains.masks[s]).size).sort((a, b) => a - b);
  return sizes.slice(0, -1).reduce((a, b) => a * b, 1) <= 16_000;
}

// A wide reading cannot afford one product per distinct set of
// partners. Group the nonmaximal IVs, giving each the union of the
// answers for its group. The ordinary origins keep their own masks.
// Choose the finest partition that fits the existing profile budget.
function fitTransferLinks(joint, profiles, transfer) {
  if (profiles.length * ivProducts(joint).length > (joint.cap + 1) ** 2) return;
  const links = transferLinks(transfer, joint.ivTransfer);
  if (!links.length || profiles.length <= 24) return links;
  const budget = ORIGIN_PROFILES * ivProducts(joint).length;
  for (let size = 1; size < 32; size *= 2) {
    const groups = links.map(([i, j, support]) => {
      if (size === 1) return [i, j, support];
      const values = sequence(31).filter(n => joint.ivTransfer[i] & bit(n));
      const wider = support.slice();
      for (let k = 0; k < values.length; k += size) {
        const part = values.slice(k, k + size);
        const union = part.reduce((mask, n) => mask | support[n], 0) >>> 0;
        for (const n of part) wider[n] = union;
      }
      return [i, j, wider];
    });
    const test = { ...joint, ivTransferLinks: groups };
    const width = ivProducts(test, profiles).length;
    if (width * profiles.length <= budget || fitsVectors(test, profiles, width, budget)) return groups;
  }
}

// On a wide reading, forget one IV at a time in the ordinary
// sources. Either value of that flag is then allowed for every
// pattern we had. Transfers remain an independent alternative.
// Prefer forgetting a stat whose maximal IV is already possible
// on most rows. This changes only which exclusions we forgo.
function fitOrigins(joint, profiles) {
  const size = ivProducts(joint).length, budget = ORIGIN_PROFILES * size;
  if (profiles.length > budget) return false;
  if (fitsVectors(joint, profiles, size, budget)) return true;
  const order = STAT_IDS.map((s, j) => ({
    j, free: profiles.filter(({ row }) => !row[s] || row[s].some(m => m & joint.ivClassMask)).length,
  })).sort((a, b) => b.free - a.free);
  for (const { j } of order) {
    joint.ivClasses = [...new Set(joint.ivClasses.flatMap(n => [n, n ^ bit(j)]))];
    if (joint.ivClasses.length === (1 << STAT_IDS.length)) return false;
    const width = ivProducts(joint).length;
    if (profiles.length * width > budget) continue;
    return fitsVectors(joint, profiles, width, budget);
  }
  return false;
}

export async function inferEVs(options, playback, { candidatesFor, fielded, refute, itemClause }) {
  const { formatid, known, observed, channel, pin } = options;
  const { built, picks, sets, work } = playback;
  const { complete } = built.report;
  const validator = TeamValidator.get(formatid);
  const { dex } = validator;
  const training = trainingFor(formatid);
  const equipment = new Map();
  const knowledge = new Map();
  const survivingItems = new Map();
  const survivingAbilities = new Map();
  const issues = [];
  const checks = [];
  const uncertain = (turn, what, reason) => checks.push({ turn, what, reason });
  const from = evSummary(evKnowledge(training)).spreads;
  const units = [];
  const seen = new Set(fielded.map(({ s, i }) => `p${s + 1}:${i}`));
  const witness = built.inputLog.filter(l => /^>player p[12] /.test(l))
    .map(l => JSON.parse(l.slice(l.indexOf('{'))).team).filter(Boolean).map(t => Teams.unpack(t));
  let beforeTurn = Infinity;
  const possible = new Map();
  const addUser = (side, i) => {
    if (possible.has(side) && possible.get(side) !== i) beforeTurn = 0;
    possible.set(side, i);
  };
  for (const [s, team] of sets.entries()) {
    const side = `p${s + 1}`;
    const names = new Set();
    for (const [i, set] of team.entries()) {
      const id = `${side}:${i}`;
      const kn = evKnowledge(training, known[s] || (pin?.id === id && !set.boxes));
      if (pin?.id === id && !kn.known) {
        const pinned = fullEvs(pin.evs);
        kn.pairs = statsWith(stat => sequence(kn.cap + 1).map(ev => ev === pinned[stat] ? allIVs : 0));
      }
      const name = set.name || set.species;
      if (couldDisguise(dex, set)) addUser(side, i);
      if (names.has(name)) beforeTurn = 0;
      names.add(name);
      knowledge.set(id, kn);
      units.push({ s, i, id, side, name, set, kn, used: witness[s][i] });
      if (known[s] || set.boxes?.species === 'assumed') continue;
      const items = candidatesFor(s, i, 'item', sets);
      const abilities = candidatesFor(s, i, 'ability', sets);
      if (abilities.some(a => couldDisguise(dex, { ...set, ability: a }))) addUser(side, i);
      survivingItems.set(id, items);
      survivingAbilities.set(id, abilities);
    }
  }
  const replaced = observed.filter(l => l.startsWith('|replace|'));
  if (replaced.some(l => !possible.has(l.split('|')[2]?.slice(0, 2)))) beforeTurn = 0;
  if (possible.size) {
    const lines = observed.filter(l => typeof l === 'string');
    beforeTurn = Math.min(beforeTurn, forcedBefore(lines, built.forced));
    for (const [side, i] of possible) beforeTurn = Math.min(beforeTurn, illusionEntrances(lines, formatid, side, i).before);
  }
  if (beforeTurn < Infinity) uncertain(beforeTurn, 'Identities', 'a possible disguise or duplicate name makes attribution uncertain from here');
  // The new order witnesses both effects, but the first can change the
  // second's inputs. Only the unchanged prefix can prove stat cuts.
  if (built.report.reorderedSlots < beforeTurn) {
    beforeTurn = built.report.reorderedSlots;
    uncertain(beforeTurn, 'Stat evidence', 'historical effects were replayed in another order');
  }
  const changed = oldDamageTurn(observed);
  if (changed < beforeTurn) {
    beforeTurn = changed;
    uncertain(beforeTurn, 'Stat evidence', 'a damage modifier worked differently when this battle was played');
  }
  if (!complete) uncertain(0, 'Stat evidence', 'the replay was only partially reconstructed');
  const read = complete && beforeTurn > 0;
  const date = Date.parse(options.battleDate ?? battleDateOf(observed));
  // Only trainingEvidence follows public replacements. A refutation
  // also needs every entrance settled through the end of the replay.
  if (read && fielded.length && beforeTurn === Infinity && !replaced.length) {
    const proof = refute({
      formatid, dex, built, bestSets: sets, observed, channel, known, fielded, survivingItems, survivingAbilities,
      itemClause, eventCap: 350_000, deadline: Infinity,
      wholeValuesOnly: true, battleDate: options.battleDate ?? battleDateOf(observed),
    });
    proof.base.close();
  }
  const hidden = {};
  for (const { id, set, used, s, i, kn } of units) {
    if (kn.known || set.boxes?.species === 'assumed') continue;
    const items = survivingItems.get(id);
    const abilities = survivingAbilities.get(id);
    // A replay witness is itself a possibility. Never use a contradictory
    // negative result as a basis for a further exclusion.
    for (const [values, field] of [[items, 'item'], [abilities, 'ability']]) {
      if (!values.some(v => toID(v) === toID(used[field]))) {
        issues.push(`${id}'s ${field} proof disagreed with its replay witness`);
        values.splice(0, values.length, ...candidatesFor(s, i, field, sets), used[field]);
      }
    }
    const choices = { items, abilities };
    equipment.set(id, choices);
    if (items.length > 1 || abilities.length > 1) hidden[id] = choices;
  }
  // Once the live observations finish there are only three steps:
  // HP links, item links, then the shared reader's hits. Each cut's
  // result is the next step's starting point and the last is final.
  // Never reuse a summary during the mutable simulator walk.
  const summaries = new Map();
  let events = [];
  const origins = new Set(), patterns = new Map();
  // The validator needs no battle evidence. Let both readers start
  // with every input any legal origin supplies, keeping the replay
  // witness and the original row indices for all later links.
  if (read && !issues.length && beforeTurn === Infinity && !possible.size && !replaced.length && !pin &&
      dex.gen === 9 && Number.isFinite(date) && validator.ruleTable.has('obtainablemisc') &&
      eventIVsWhenPlayed(formatid, date, observed) === formatid) {
    for (const rec of units) {
      const { id, kn, used, set, side } = rec;
      if (kn.known || !seen.has(id) || set.boxes?.species === 'assumed') continue;
      const preview = '|poke|' + side + '|';
      if (!observed.some(l => l.startsWith(preview) && toID(l.slice(preview.length).split(/[,|]/)[0]) === toID(used.species))) continue;
      const event = eventInputs(validator, used, date);
      const masks = event?.masks;
      if (!masks) {
        const classes = originClasses(validator, used.species) || event;
        if (classes) patterns.set(rec, classes);
        continue;
      }
      origins.add(kn);
      const before = evSummary(kn);
      intersectEVs(kn, { pairs: statsWith(s => Array(kn.cap + 1).fill(masks[s] >>> 0)), conditional: {} });
      const change = cut(rec, before);
      if (STAT_IDS.some(s => change.ivs[s]?.count !== before.ivs[s]?.count)) {
        events.push({ turn: 0, what: `${rec.name}'s event IVs`, cuts: [change] });
      }
    }
  }
  if (read && !issues.length && built.inputLog.some(line => /^>p[12] /.test(line))) {
    const covered = new Set();
    const sideSlots = date < SWITCHES_TOGETHER;
    const answer = await trainingEvidence({ inputLog: built.inputLog, observed, channel, knowledge, hidden, beforeTurn,
      readTraining: context => readTraining({ ...context, covered, sideSlots, date, summaries, origins,
        originalAbilities: !possible.size && !replaced.length && !pin }) });
    if (answer) {
      events.push(...answer.events);
      checks.push(...answer.checks);
      if (answer.hiddenTaint) uncertain(0, 'Speed', 'a hidden equipment effect was not resolved');
      else if (!replaced.length && !pin) {
        // The orders of two unknown spreads use both full Speed tables.
        // An item that fails even with every opposing value available
        // is excluded in a spectator view too. The holder must be certain.
        for (const [id, excluded] of !possible.size && answer.refused || []) {
          const choices = equipment.get(id);
          const items = choices.items.filter(item => !excluded.has(toID(item)));
          if (items.length) choices.items = items;
        }
        const damage = possible.size ? null : {
          item: equipmentDamage(answer, knowledge, equipment, 'item'),
          ability: equipmentDamage(answer, knowledge, equipment, 'ability'),
        };
        // A second defensive link can force the origin join to forget
        // earlier IV evidence. Reserve the additional damage reading for
        // transfers with no existing joint table.
        const linkedOrigins = new Set();
        for (const [{ id, kn }, classes] of patterns) {
          if (classes.transfer && (kn.axes?.length || kn.link)) linkedOrigins.add(id);
        }
        const extra = await evEvidence({ inputLog: built.inputLog, observed, channel, knowledge, hidden, beforeTurn, covered, linkedOrigins,
          holdDamage: damage && ((battle, dep, table, ...args) => damage[table.slot.kind].record(battle, dep, table, ...args)),
          natures: dex.natures.all().map(n => n.name) });
        const excludeAbilities = (id, refused) => {
          if (!refused.size) return;
          const choices = equipment.get(id);
          choices.abilities = choices.abilities.filter(a => !refused.has(toID(a)));
        };
        if (!possible.size) for (const [id, refused] of answer.refusedAbilities) excludeAbilities(id, refused);
        for (const rec of extra.recs) {
          const kn = knowledge.get(rec.id);
          if (kn.known || !rec.seen || (!rec.natureSupport && rec.keys.length === EV_INPUTS)) continue;
          const before = lastSummary(kn, summaries);
          // Count the intersection once. The item and HP projections
          // below both come from the same completed rows.
          const held = !extra.hiddenTaint && damage?.item.finish(rec.id, before);
          const ability = !extra.hiddenTaint && damage?.ability.finish(rec.id, before);
          if (!extra.hiddenTaint && !possible.size && rec.refusedAbilities) {
            excludeAbilities(rec.id, rec.refusedAbilities);
            const lost = answer.refusedAbilities.get(rec.id) || new Set();
            for (const id of rec.refusedAbilities) lost.add(id);
            answer.refusedAbilities.set(rec.id, lost);
          }
          intersectHits(kn, rec);
          const change = cut({ kn, id: rec.id, name: units.find(u => u.id === rec.id).name }, before, summaries);
          if (change.after < change.before) events.push({ turn: extra.reach,
            what: ability ? `${change.pokemon}'s hits and orders with one ability` :
              held ? `${change.pokemon}'s hits and orders with one item` : `${change.pokemon}'s HP history`,
            shown: 'Stored stats and HP across observed hits', cuts: [change] });
        }
        if (!extra.hiddenTaint && damage) events.push(...answer.revisit());
      }
    } else {
      uncertain(0, 'Stat evidence', 'the input log did not reproduce the observed channel');
    }
  }
  // Apply this joint constraint once, after the individual rows.
  for (const [rec, { transfer, ...classes }] of patterns) {
    const { kn, used } = rec;
    if (kn.ivClasses) continue;
    // A branch or a second partner can multiply the number of
    // products. Bound the join before expanding any IVs.
    const axes = kn.axes || [];
    const linked = new Set(axes.filter(a => a.groups.some(g => g.support.length > 1)).map(a => a.stat));
    if (kn.link) linked.add(kn.link.stat);
    const multiple = linked.size > 1 || axes.some(a => a.branch > 0 || a.by);
    const profiles = (multiple || transfer) && profilesOf({ ...kn, axes });
    const joint = { ...kn, axes, ...classes, ivClassMask: bit(kn.ivCap) };
    if (multiple && profiles.length > ORIGIN_PROFILES && !fitOrigins(joint, profiles)) continue;
    if (transfer) joint.ivTransferLinks = fitTransferLinks(joint, profiles, transfer);
    if (!acceptsEVs(joint, ...packedSpread(used))) continue;
    const before = lastSummary(kn, summaries);
    Object.assign(kn, joint);
    events.push({ turn: 0, what: `${rec.name}'s possible IV combinations`, cuts: [cut(rec, before, summaries)] });
  }
  if (units.some(({ kn, used }) => !kn.known && !acceptsEVs(kn, ...packedSpread(used)))) {
    issues.push('The stat reading disagreed with its own replay witness, so the ranges were left open.');
    events = [];
    summaries.clear();
    // Discard the equipment readings that used those same stat rows.
    for (const [id, choices] of equipment) {
      choices.items = survivingItems.get(id);
      choices.abilities = survivingAbilities.get(id);
    }
    for (const { kn } of units) {
      delete kn.initialStats;
      delete kn.link;
      delete kn.axes;
      delete kn.ivClasses;
      delete kn.ivClassMask;
      delete kn.ivTransfer;
      delete kn.ivTransferLinks;
      Object.assign(kn, evKnowledge(training, kn.known));
    }
  }
  for (const warning of issues) uncertain(0, 'Evidence', warning);
  const skipped = observed.filter(line => line.startsWith('|-damage|')).length -
    events.filter(e => e.damage || e.residual === '-damage').length;
  if (skipped > 0) {
    uncertain(0, 'Damage', `${skipped} HP loss${skipped === 1 ? ' did' : 'es did'} not narrow these ranges. The ranges use direct hits and visible effects only when the simulator can check all relevant possibilities.`);
  }
  const pokemon = units.map(({ s, i, id, side, name, set, kn, used }) => ({
    id, side, name, known: kn.known, species: set.boxes?.species === 'assumed' ? null : set.species,
    seen: kn.known || seen.has(id), used: picks[s][i], usedIVs: used.ivs,
    from, ...lastSummary(kn, summaries), teraTypes: possibleTeraTypes(validator, set),
    contains: (evs, nature, ivs) => acceptsEVs(kn, evs, nature, ivs),
  }));
  return {
    ...playback, complete, rounds: 1, training, pokemon, knowledge, equipment, events, checks,
    stop: complete ? 'rebuilt' : playback.capped ? 'team search limit' : built.report.stop || 'no matching team found',
    limits: playback.capped && !complete ? ['trial teams'] : [], warnings: issues, lost: [], work,
  };
}

function trialHP(log, at, rec, hpLine) {
  if (log[at - 2] === '|split|' + rec.side) return Number(hpLine(log[at - 1])?.token.split('/')[0]);
}

// A provisional reading for the team search. Use the HP change in
// this trial to propose maxima that could show it at the desired pair
// of displays. This is only a guess, even when the change had no roll.
function guessedMaxima({ battle, hpLine, recs }, id, view, log) {
  const rec = recs.find(p => p.id === id);
  const end = view.at(-1), after = hpLine(end.line);
  if (!rec || !after?.token.includes('/') || after.side !== rec.side || rec.name !== after.name) return;
  const before = view.slice(0, -1).reverse().find(e => {
    const h = hpLine(e.line);
    return h?.side === rec.side && h.name === rec.name && h.token.includes('/');
  });
  if (!before) return;
  const loss = trialHP(log, before.at, rec, hpLine) - trialHP(log, end.at, rec, hpLine);
  if (!Number.isFinite(loss)) return;
  const maximum = inputSpace(battle, rec, 'hp'), support = new Map();
  const prior = hpLine(before.line).token;
  const pairs = [];
  for (const [j, max] of maximum.values.entries()) {
    const displays = healthDisplays(rec.pokemon, rec.exact, max);
    const ends = displays.get(after.token);
    if (!ends) continue;
    for (const hp of displays.get(prior) || []) {
      if (!ends.includes(hp - loss)) continue;
      support.set(max, -1n);
      pairs.push([j, hp, hp - loss]);
    }
  }
  // An unlabelled change may still be the same size after a spread
  // edit. Try that guess with the rolls that reached its first HP.
  // Never apply it to the knowledge or the links used for evidence.
  const follow = chains => {
    const chain = chains.get(rec);
    if (!chain?.axis || chain.at !== before.at) return;
    const path = healthPath(chains, rec, maximum, before.at, end.at);
    for (const pair of pairs) path.keep(...pair);
    return { ...path.proposal(), estimated: true };
  };
  return { maximum, support, estimated: true, follow };
}

// Map a simulator value to its nearest investment at this trial's IV.
// Values at other IVs remain available in the evidence pass.
function nearbyInvestments(set, stat, byPair, { cap, ivCap }, iv = set.ivs?.[stat] ?? ivCap) {
  const values = new Map();
  const distance = v => Math.abs(v - set.evs[stat]);
  for (let v = 0; v <= cap; v++) {
    const index = byPair[v * (ivCap + 1) + iv];
    if (!values.has(index) || distance(v) < distance(values.get(index))) values.set(index, v);
  }
  return values;
}

// A hit on a supplied team can have an exact loss. Ask which
// investments produced it and keep one roll per earlier hit on
// the same stat. Only a fresh replay can certify a proposed team.
function attacksAt({ axis, hits, refit }, set, source, training) {
  const { stat, space, alive } = axis;
  const given = set.ivs?.[stat] ?? training.ivCap;
  const width = training.ivCap + 1;
  const found = new Map();
  for (const { byPair, natures } of space.sets) {
    if (source.nature && !natures.includes(source.nature)) continue;
    const nature = natures.includes(set.nature) ? set.nature : natures[0];
    for (let j = 0; j < byPair.length; j++) {
      const k = byPair[j];
      if (!alive[k]) continue;
      const iv = j % width;
      if (iv !== given && source.ivs?.[stat] != null) continue;
      const v = (j - iv) / width;
      const distance = Math.abs(v - set.evs[stat]) + 4 * Math.abs(iv - given) + (nature === set.nature ? 0 : 128);
      if (found.has(k) && found.get(k).distance <= distance) continue;
      const ivs = iv === given ? undefined : { ...set.ivs, [stat]: iv };
      const rolls = hits.filter(h => h.faces[k] >= 0).map(h => [h.at, h.sameHP?.[k] >= 0 ? h.sameHP[k] : h.faces[k]]);
      if (refit && rolls.length !== hits.length) continue;
      const misses = refit ? hits.filter(h => h.sameHP[k] < 0).length : 0;
      found.set(k, { hp: set.evs.hp, stat, v, ivs, nature, rolls, distance, misses });
    }
  }
  return [...found.values()].sort((a, b) => a.misses - b.misses || a.distance - b.distance);
}

// A trial edit can fix a later change but disturb an earlier one on
// the second participant. Replay that edit, asking for rolls against
// the second participant. Use the other observed sizes as guesses.
function transferPath(context, id, actual, wanted, history, spaceOf, displaysFor) {
  const { recs, hpLine, view } = context;
  const rec = recs.find(x => x.id === id);
  if (!rec || !history.size) return;
  const maximum = spaceOf(rec, 'hp');
  const chains = new Map();
  // Fit the stat read on the most hits. Other inputs keep the
  // trial's stored value and can still use another roll.
  const counts = new Map();
  for (const { axis } of history.values()) if (axis) {
    const row = counts.get(axis.space) || { axis, n: 0 };
    row.n++;
    counts.set(axis.space, row);
  }
  const main = [...counts.values()].sort((a, b) => b.n - a.n)[0]?.axis;
  if (!main) return;
  let before, lastPath;
  for (const { line, at } of view) {
    const hp = hpLine(line);
    if (!hp || hp.side !== rec.side || hp.name !== rec.name) continue;
    const goal = hpLine(wanted[at]);
    if (goal?.side !== hp.side || goal.name !== hp.name || goal.kind !== hp.kind ||
        !goal.token.includes('/')) return;
    const held = trialHP(actual, at, rec, hpLine);
    if (!Number.isInteger(held)) return;
    // The guessed HP can still be the same at the next entrance.
    if (hp.kind === 'switch' && before?.held === held && before.token === goal.token) continue;
    if (before && ['-heal', '-damage'].includes(hp.kind)) {
      let { axis, roll, transfers } = history.get(at) || {};
      if (axis && axis.space !== main.space) {
        const row = roll.rows[axis.own];
        if (!row) return;
        roll = { at: roll.at, rows: Array(main.space.values.length).fill(row) };
        axis = main;
      }
      const masks = new Map();
      // A guessed change to the other holder can move several
      // transfers at once. Try their new sizes between direct hits.
      if (axis) {
        for (const [k, row] of roll.rows.entries()) {
          for (const n of row || []) masks.set(n, (masks.get(n) || 0n) | storedBit(k));
        }
      } else {
        masks.set(before.held - held, -1n);
      }
      const path = healthPath(chains, rec, maximum, before.at, at, axis, roll);
      if (transfers) {
        for (const [j, first, last] of transfers) path.keep(j, first, last);
      } else for (const [i, max] of maximum.values.entries()) {
        const displays = displaysFor(rec, max);
        const exits = displays.get(goal.token);
        if (!exits) continue;
        for (const first of path.starts(max, displays, before.token) || []) {
          for (const last of exits) {
            const mask = masks.get(first - last);
            if (mask) path.keep(i, first, last, mask);
          }
        }
      }
      path.remember();
      lastPath = path.proposal();
    }
    before = { at, held, token: goal.token };
  }
  if (lastPath?.axis) return lastPath;
}

// Ask about the desired HP display, under this trial's equipment and the
// other guessed spreads. The proposal never goes into the evidence. Only
// a validated, replayed team can supply a witness.
export async function evProposals(trial, source, slot, diff, observed, channel, training, { outgoing, previousLog, lastHit } = {}) {
  const { inputLog, rawLog } = trial.built;
  const set = trial.sets[slot.s][slot.i];
  const knowledge = new Map(), id = `${slot.side}:${slot.i}`;
  for (const [s, team] of trial.sets.entries()) {
    for (const i of team.keys()) {
      const pid = `p${s + 1}:${i}`;
      knowledge.set(pid, evKnowledge(training, pid !== id));
    }
  }
  let match, linked, guess;
  const read = context => {
    if (previousLog) {
      const start = previousLog.indexOf(`|turn|${diff.turn}`);
      // On a knockout the two split lines can be identical. Use the
      // one in the observed channel, even if the new trial survived.
      const stop = context.view.find(e => e.at > start && previousLog[e.at] === diff.actual)?.at ?? -1;
      if (start < 0 || stop < 0) return readTraining(context);
      const wanted = previousLog.slice(0, stop + 1);
      wanted[stop] = diff.expected;
      const actual = context.view.filter(e => e.at <= stop);
      if (actual.at(-1)?.at !== stop) return readTraining(context);
      const view = actual.map(e => ({ ...e, line: wanted[e.at] }));
      if (outgoing) {
        const recipient = diff.expected.split('|')[2];
        if (!actual.at(-1).line.startsWith(`|-damage|${recipient}|`)) return readTraining(context);
        return readTraining({
          ...context, view, suggest: {
            previousLog, refit: id, outgoing, lastHit, at: stop,
            take(value) { match = value; },
            finish() {},
          },
        });
      }
      const history = new Map();
      return readTraining({ ...context, view, suggest: {
        history,
        finish(chains, spaceOf, displaysFor) {
          match = transferPath({ ...context, view: actual }, id, rawLog, wanted, history, spaceOf, displaysFor);
        },
      } });
    }
    const start = context.view.findIndex(e => e.line === `|turn|${diff.turn}`);
    const at = context.view.findIndex((e, j) => j > start && e.line === diff.actual);
    if (start < 0 || at < 0) return readTraining(context);
    const view = context.view.slice(0, at + 1);
    view[at] = { ...view[at], line: diff.expected };
    if (!outgoing) guess = guessedMaxima(context, id, view, rawLog);
    // A later display on a spread target can need rolls from several
    // hits this turn. Only ask for those rows in this private trial.
    const recipient = diff.expected.split('|')[2];
    const repeatHit = !outgoing && view.slice(start, at).some(e => e.line.startsWith(`|-damage|${recipient}|`));
    return readTraining({
      ...context, view,
      suggest: {
        outgoing, repeatHit, at: view[at].at,
        take(value) { match = value; },
        finish(chains) { linked = guess?.follow(chains); },
      },
    });
  };
  await trainingEvidence({ inputLog, observed, channel, knowledge, hidden: {}, readTraining: read });
  if (outgoing) return match?.hits && match.axis.rec.id === id ? attacksAt(match, set, source, training) : [];
  const best = new Map();
  for (const result of [match, linked, guess]) {
    if (!result || best.size) continue;
    const { axis, maximum, support, estimated } = result;
    if (axis && axis.rec.id !== id) continue;
    // A previous edit may have lowered the HP IV. Try another one
    // if no amount of investment at the current IV can reach a match.
    const fits = iv => nearbyInvestments(set, 'hp', maximum.sets[0].byPair, training, iv);
    const usable = maxima => [...maxima.keys()].some(i => support.get(maximum.values[i]));
    let maxima = fits(), ivs;
    if (!usable(maxima) && source.ivs?.hp == null) {
      for (const hp of [training.ivCap, 0]) {
        maxima = fits(hp);
        if (!usable(maxima)) continue;
        ivs = { ...set.ivs, hp };
        break;
      }
    }
    if (!axis) {
      for (const [index, hp] of maxima) {
        if (!support.get(maximum.values[index]) || !ivs && hp === set.evs.hp) continue;
        best.set(index, { hp, ivs, estimated, distance: Math.abs(hp - set.evs.hp) });
      }
      continue;
    }
    const { stat, space } = axis;
    const spent = STAT_IDS.reduce((sum, id) => sum + set.evs[id], 0) - set.evs.hp - set.evs[stat];
    for (const { byPair, natures } of space.sets) {
      if (source.nature && !natures.includes(source.nature)) continue;
      const nature = natures.includes(set.nature) ? set.nature : natures[0];
      const stats = nearbyInvestments(set, stat, byPair, training);
      for (const [index, hp] of maxima) {
        const mask = support.get(maximum.values[index]);
        if (!mask) continue;
        for (const [k, v] of stats) {
          if (!(mask & storedBit(k)) || hp + v > training.budget) continue;
          // Prefer the same nature and avoid paying for this edit from
          // an unrelated stat, which can disturb an earlier observation.
          const distance = Math.abs(hp - set.evs.hp) + Math.abs(v - set.evs[stat]) +
            (nature === set.nature ? 0 : 128) + 4 * Math.max(0, spent + hp + v - training.budget);
          if (!best.has(index) || best.get(index).distance > distance) {
            best.set(index, { hp, ivs, stat, v, nature, distance, k });
          }
        }
      }
    }
    for (const [index, edit] of best) {
      edit.rolls = supportingRolls(result.trail, maximum.values[index], edit.k);
      delete edit.k;
    }
  }
  return [...best.values()].sort((a, b) => a.distance - b.distance);
}
