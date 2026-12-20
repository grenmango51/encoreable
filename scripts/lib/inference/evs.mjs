/**
 * EV and IV domains for the main-series formats. Keep a bit for every IV
 * at each EV investment, separately for each stat. Combine equivalent
 * simulator stats only while asking about an observation. A missing table
 * means all inputs remain possible. No SP grids or usage cut are involved.
 */
import { fullEvs, STAT_IDS } from './knowledge.mjs';
import { settledEntrances } from '../replay-source.mjs';
import { unmaskIllusion } from '../protocol.mjs';
import { trainingFor } from '../replay-teams.mjs';
import { attachSpeed } from './speed.mjs';
import { trainingEvidence } from './evidence.mjs';
import { couldDisguise, identName, identSide, tagsOf } from '../reconstruct.mjs';
import { createRequire } from 'module';

const { TeamValidator, Teams, toID } = createRequire(import.meta.url)('pokemon-showdown');
const allIVs = 0xffffffff;
const sequence = n => Array.from({ length: n }, (_, i) => i);
const statsWith = fn => Object.fromEntries(STAT_IDS.map((s, i) => [s, fn(s, i)]));
const bounds = values => values.length ? { min: values[0], max: values.at(-1), count: values.length } : null;
const bit = iv => (1 << iv) >>> 0;
const valid = (x, max) => Number.isInteger(x) && x >= 0 && x <= max;

export function evKnowledge(training, known = false) {
  return { kind: 'evs', cap: training.cap, ivCap: training.ivCap, budget: training.budget, known, pairs: {}, conditional: {} };
}

export function intersectEVs(kn, other) {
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

// A Pokémon has one nature for all six stats. Group natures only while
// they have exactly the same retained IV masks at every EV investment.
function profilesOf(kn) {
  const groups = Object.values(kn.conditional)[0];
  const profiles = new Map();
  for (const name of groups?.flatMap(g => g.natures) || [null]) {
    const indices = STAT_IDS.map(s => kn.conditional[s]?.findIndex(g => g.natures.includes(name)) ?? -1);
    const key = indices.join();
    if (!profiles.has(key)) {
      const row = statsWith((s, i) => kn.conditional[s]?.[indices[i]]?.pairs || kn.pairs[s]);
      const min = statsWith(s => row[s]?.findIndex(Boolean) ?? 0);
      const cost = STAT_IDS.reduce((sum, s) => sum + (min[s] < 0 ? Infinity : min[s]), 0);
      profiles.set(key, { names: [], row, min, cost });
    }
    profiles.get(key).names.push(name);
  }
  return [...profiles.values()].filter(p => p.cost <= kn.budget);
}

export function acceptsEVs(kn, evs, nature = null, ivs = null) {
  if (!evs || STAT_IDS.reduce((sum, s) => sum + (evs[s] ?? 0), 0) > kn.budget) return false;
  return profilesOf(kn).some(({ names, row }) => {
    if (nature && names[0] && !names.includes(nature)) return false;
    return STAT_IDS.every(stat => {
      const ev = evs[stat] ?? 0;
      if (!valid(ev, kn.cap)) return false;
      const ivMask = row[stat]?.[ev] ?? allIVs;
      if (!ivs) return !!ivMask;
      const iv = ivs[stat] ?? kn.ivCap;
      return valid(iv, kn.ivCap) && !!(ivMask & bit(iv));
    });
  });
}

// Seeds for a spread-only pin. Keep the replay witness's IVs and nature
// where possible. If a slider has moved, choose an allowed IV at the
// new investment for each stat, all under the same nature.
export function evSeeds(kn, evs, preferred, ivs) {
  const seeds = [];
  for (const { names, row } of profilesOf(kn)) {
    const nature = names.includes(preferred) ? preferred : names[0] || preferred;
    const values = statsWith(s => {
      const mask = row[s]?.[evs[s] ?? 0] ?? allIVs;
      const old = ivs?.[s] ?? kn.ivCap;
      return mask & bit(old) ? old : 31 - Math.clz32(mask);
    });
    if (STAT_IDS.every(s => values[s] >= 0)) seeds.push({ nature, ivs: values });
  }
  return seeds.sort((a, b) => Number(b.nature === preferred) - Number(a.nature === preferred));
}

// For each value, the bit set names the profiles that can still afford
// it when the other five stats take their least expensive allowed EVs.
function evDomains(kn) {
  const profiles = profilesOf(kn);
  const masks = statsWith(() => new Uint32Array(kn.cap + 1));
  const ivs = statsWith(() => 0);
  for (const [i, { row, min, cost }] of profiles.entries()) {
    for (const s of STAT_IDS) {
      const last = Math.min(kn.cap, kn.budget - cost + min[s]);
      for (let ev = min[s]; ev <= last; ev++) {
        const kept = row[s]?.[ev] ?? allIVs;
        if (!kept) continue;
        masks[s][ev] |= bit(i);
        ivs[s] |= kept;
      }
    }
  }
  const values = statsWith(s => sequence(kn.cap + 1).filter(v => masks[s][v]));
  return { profiles, masks, ivs, values };
}

export function evValues(kn) {
  return evDomains(kn).values;
}

export function evReach(kn, values, current) {
  const { masks, profiles } = evDomains(kn);
  const spent = STAT_IDS.reduce((sum, s) => sum + current[s], 0);
  return statsWith(s => {
    const compatible = STAT_IDS.reduce((mask, t) => t === s ? mask : mask & masks[t][current[t]], bit(profiles.length) - 1);
    return values[s].filter(v => spent - current[s] + v <= kn.budget && (compatible & masks[s][v]));
  });
}

/** Move a slider. Keep the closest compatible investments under one
 * nature, then pay any budget excess from the other sliders. */
export function moveEV(kn, values, current, stat, value) {
  if (!values[stat]?.includes(value)) return null;
  const { profiles, masks } = evDomains(kn);
  let best = null, distance = Infinity;
  for (const [i] of profiles.entries()) {
    if (!(masks[stat][value] & bit(i))) continue;
    const allowed = statsWith(s => values[s].filter(v => masks[s][v] & bit(i)));
    const spread = statsWith(s => s === stat ? value : allowed[s].reduce((a, b) =>
      Math.abs(b - current[s]) < Math.abs(a - current[s]) ? b : a));
    let excess = STAT_IDS.reduce((sum, s) => sum + spread[s], -kn.budget);
    for (const other of STAT_IDS.filter(s => s !== stat).sort((a, b) => spread[b] - spread[a])) {
      if (excess <= 0) break;
      const next = allowed[other].findLast(x => x <= spread[other] - excess) ?? allowed[other][0];
      excess -= spread[other] - next;
      spread[other] = next;
    }
    const change = STAT_IDS.reduce((sum, s) => sum + Math.abs(spread[s] - current[s]), 0);
    if (excess <= 0 && change < distance) {
      if (current.nature) {
        const { names } = profiles[i];
        spread.nature = names.includes(current.nature) ? current.nature : names[0] || current.nature;
      }
      best = spread;
      distance = change;
    }
  }
  return best && { spread: best, reach: evReach(kn, values, best) };
}

// Count each EV vector once, even if several natures and IVs permit it.
// A state is its remaining set of compatible profiles and total cost.
// Consecutive investments with the same mask add one sliding window.
function evCount(kn, { profiles, masks }) {
  const empty = () => new Float64Array(kn.budget + 1);
  const start = empty();
  start[0] = 1;
  let counts = new Map([[bit(profiles.length) - 1, start]]);
  for (const s of STAT_IDS) {
    const next = new Map();
    for (let first = 0, end; first <= kn.cap; first = end) {
      const mask = masks[s][first];
      end = first + 1;
      while (end <= kn.cap && masks[s][end] === mask) end++;
      if (!mask) continue;
      for (const [before, ways] of counts) {
        const after = before & mask;
        if (!after) continue;
        if (!next.has(after)) next.set(after, empty());
        const out = next.get(after);
        let sum = 0;
        for (let cost = first; cost <= kn.budget; cost++) {
          sum += ways[cost - first];
          if (cost >= end) sum -= ways[cost - end];
          out[cost] += sum;
        }
      }
    }
    counts = next;
  }
  let total = 0;
  for (const ways of counts.values()) for (const count of ways) total += count;
  return total;
}

export function evSummary(kn) {
  const domains = evDomains(kn);
  const ivs = statsWith(s => bounds(sequence(kn.ivCap + 1).filter(iv => domains.ivs[s] & bit(iv))));
  const natures = domains.profiles.flatMap(p => p.names).filter(Boolean);
  return {
    stats: statsWith(s => bounds(domains.values[s])), ivs, spreads: evCount(kn, domains),
    ...(kn.initialStats && { initialStats: { ...kn.initialStats } }),
    ...(natures.length && { natures }),
  };
}


function cut(rec, before) {
  const after = evSummary(rec.kn);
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
function inputSpace(battle, rec, stat) {
  const { pokemon: p, kn } = rec;
  const species = p.species;
  const groups = new Map();
  for (const n of battle.dex.natures.all()) {
    const key = stat === n.plus ? '+' : stat === n.minus ? '-' : '=';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(n.name);
  }
  const sets = [];
  const values = new Map();
  for (const natures of groups.values()) {
    const set = { ...p.set, nature: natures[0], evs: { ...p.set.evs }, ivs: { ...p.set.ivs } };
    const byPair = new Uint16Array((kn.cap + 1) * (kn.ivCap + 1));
    let index = 0;
    for (let ev = 0; ev <= kn.cap; ev++) {
      set.evs[stat] = ev;
      for (let iv = 0; iv <= kn.ivCap; iv++) {
        set.ivs[stat] = iv;
        const value = (stat === 'hp' && species.maxHP) || battle.statModify(species.baseStats, set, stat);
        if (!values.has(value)) values.set(value, values.size);
        byPair[index++] = values.get(value);
      }
    }
    sets.push({ natures, byPair });
  }
  return { values: [...values.keys()], sets, species };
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
  if (stat === 'hp') space.allowed = kept;
  if (conditional.length > 1) kn.conditional[stat] = conditional;
  // An order can rule out a stored Speed without ruling out any EV
  // investment on its own. Report what Showdown read, before modifiers.
  const values = space.values.filter((_, i) => kept[i]);
  if (values.length && values.length < space.values.length) {
    (kn.initialStats ||= {})[stat] = bounds(values.sort((a, b) => a - b));
  }
}

// Invert Showdown's own display. For any one maximum, a percentage can
// describe more than one HP value. Keep them all, including at 100%.
function healthDisplays(mon, exact, max) {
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

// A visible change from a held item, ability, status or weather can distinguish two maxima
// that both print the same percentages. Run its handler for every HP
// those displays can mean. Only chain consecutive displays of this
// Pokémon, and only after the actual callback printed the expected line.
function residualReader({ battle, view, hpLine, events, tainted }, spaceOf, displaysFor) {
  const chains = new Map();
  // Extra post-move questions must leave the end-of-turn budget intact.
  const remaining = { residual: 4800, move: 4800, weather: 4800 };
  return (rec, effect, ask, afterMove) => {
    const weather = effect.effectType === 'Weather';
    const budget = weather ? 'weather' : afterMove ? 'move' : 'residual';
    const p = rec.pokemon;
    if (tainted() || rec.exact || rec.kn.known || p.transformed || p.species !== rec.startSpecies ||
        p.baseMaxhp !== p.maxhp || !remaining[budget]) return;
    const start = battle.log.length;
    const i = view.findIndex(e => e.at >= start);
    if (i < 1) return;
    const { line, at } = view[i];
    const after = hpLine(line);
    if (!after || !['-heal', '-damage'].includes(after.kind) || after.side !== rec.side || after.name !== rec.name ||
        !after.token.includes('/')) return;
    const from = effect.effectType === 'Status' ? effect.id : weather ? effect.name : `${effect.effectType.toLowerCase()}: ${effect.name}`;
    const tags = tagsOf(line);
    if (tags.from !== from || tags.of || afterMove && after.kind !== '-damage') return;
    let before, previous;
    for (let j = i - 1; j >= 0; j--) {
      const e = view[j];
      if (/^\|(-sethp|-transform|detailschange|-formechange|replace)\|/.test(e.line)) return;
      const hp = hpLine(e.line);
      if (hp?.side === rec.side && hp.name === rec.name) {
        before = hp;
        previous = e.at;
        break;
      }
    }
    if (!before?.token.includes('/')) return;
    if (effect.effectType === 'Status' && !line.split('|')[3]?.split(' ').includes(effect.id)) return;
    const space = spaceOf(rec, 'hp');
    const own = space.values.indexOf(p.maxhp);
    if (own < 0) return;
    const chain = chains.get(rec);
    const next = new Map();
    const alive = new Uint8Array(space.values.length);
    let control;
    for (const [j, max] of space.values.entries()) {
      if (space.allowed && !space.allowed[j]) continue;
      const displays = displaysFor(rec, max);
      const ends = displays.get(after.token);
      if (!ends) continue;
      const starts = chain?.at === previous ? chain.next.get(max) : displays.get(before.token);
      for (const hp of starts || []) {
        if (!remaining[budget]) return;
        remaining[budget]--;
        const result = ask(max, hp);
        if (result == null) return;
        if (!ends.includes(result)) continue;
        if (j === own && hp === p.hp) control = result;
        if (!next.has(max)) next.set(max, new Set());
        next.get(max).add(result);
        alive[j] = 1;
      }
    }
    if (control === undefined) return;
    return () => {
      if (tainted() || p.hp !== control || battle.log[at] !== line || battle.log.length <= at) return;
      chains.set(rec, { at, next });
      if (alive.every(Boolean)) return;
      const prior = evSummary(rec.kn);
      project(rec, 'hp', space, alive);
      const change = cut(rec, prior);
      if (change.initialStats || change.narrowed.length) events.push({
        turn: battle.turn, what: `${rec.name}'s ${effect.name}`, shown: `${before.token} → ${after.token}`,
        residual: after.kind, cuts: [change],
      });
    };
  };
}

// A row can add support to either stored stat or to the target's
// maximum. Stop looking for a partner once the value has one. If a
// maximum is still unsupported, ask every remaining row until it too
// has support. Neither the order nor a sample can prove an exclusion.
function supportDamage(axes, maxima, losses, ask) {
  const [left, right] = axes;
  const width = right?.alive.length || 1;
  const tested = new Uint8Array(left.alive.length * width);
  const hpAlive = new Uint8Array(maxima.length);
  let outstanding = maxima.length;
  const probe = (i, j) => {
    const pos = i * width + j;
    if (tested[pos]) return true;
    tested[pos] = 1;
    const row = ask([left.space.values[i], right?.space.values[j] ?? null]);
    if (!row?.length || row.some(n => !Number.isInteger(n) || n <= 0)) return false;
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
      const order = x => sequence(x.alive.length).sort((i, j) => x.space.values[i] - x.space.values[j]);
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

// For a direct nonlethal hit, pair the simulator's rolls with every
// loss the two HP displays can mean. A cap or a refused row discards
// the entire projection.
function damageReader(context, spaceOf, displaysFor) {
  const { battle, view, byPokemon, hpLine, events, tainted } = context;
  const unchanged = rec => !rec.pokemon.transformed && rec.pokemon.species === rec.startSpecies;
  let remaining = 36_000;
  // Do not spend the share of a later hit that would have fitted
  // under the full-product accounting. Use the rows saved so far.
  let reserved = remaining;
  return (hit, inputs, ask) => {
    const target = byPokemon.get(hit.target);
    if (tainted() || !unchanged(target) || !remaining) return;
    const axes = [];
    for (const { rec, stat } of inputs) {
      if (!unchanged(rec) || rec.unmapped.has(stat) || rec.deps[stat]) return;
      const own = rec.pokemon.storedStats[stat];
      if (own !== battle.statModify(rec.startSpecies.baseStats, rec.pokemon.set, stat)) return;
      const space = spaceOf(rec, stat);
      axes.push({ rec, stat, space, own: space.values.indexOf(own), alive: new Uint8Array(space.values.length) });
    }
    const size = axes.reduce((n, axis) => n * axis.alive.length, 1);
    if (size <= reserved) reserved -= size;
    if (remaining <= reserved) return;
    // Ask while the original simulator call is still on the stack, then
    // require the anticipated line to fall inside that very call.
    const expected = battle.log.length;
    let previous, current, lineAt;
    for (const { line, at } of view) {
      const hp = hpLine(line);
      if (!hp || hp.side !== target.side || hp.name !== target.name) continue;
      if (at < expected) previous = hp;
      else { current = hp; lineAt = at; break; }
    }
    if (current?.kind !== '-damage' || !previous?.token.includes('/') || !current.token.includes('/')) return;
    const maxHP = target.kn.known ? null : spaceOf(target, 'hp');
    const maxima = maxHP?.values || [target.pokemon.maxhp];
    const losses = new Map();
    for (const [i, max] of maxima.entries()) {
      const displays = displaysFor(target, max);
      for (const first of displays.get(previous.token) || []) {
        for (const last of displays.get(current.token) || []) {
          const loss = first - last;
          if (!losses.has(loss)) losses.set(loss, []);
          losses.get(loss).push(i);
        }
      }
    }
    const hpAlive = supportDamage(axes, maxima, losses, values => {
      if (remaining <= reserved) return;
      remaining--;
      return ask(values);
    });
    if (!hpAlive) return;
    if (globalThis.process?.env?.ENCOREABLE_VERIFY_ROWS) {
      // Check the completed projection against the unabridged product.
      const width = axes[1]?.alive.length || 1;
      const masks = [...axes.map(x => x.alive), hpAlive];
      const ref = masks.map(m => new Uint8Array(m.length));
      for (let i = 0; i < size; i++) {
        const a = Math.floor(i / width), b = i % width;
        const row = ask([axes[0].space.values[a], axes[1]?.space.values[b] ?? null]);
        if (!row?.length) throw new Error('VERIFY_ROWS could not read a stored stat pair');
        for (const n of row) {
          if (!losses.has(n)) continue;
          ref[0][a] = 1;
          if (axes[1]) ref[1][b] = 1;
          for (const j of losses.get(n)) ref.at(-1)[j] = 1;
        }
      }
      if (masks.some((m, j) => m.some((v, k) => ref[j][k] !== v))) {
        throw new Error('VERIFY_ROWS changed a stored stat projection');
      }
    }
    return (start, end) => {
      if (tainted() || start !== expected || lineAt >= end) return;
      if (axes.some(axis => !axis.alive[axis.own]) || !hpAlive[maxima.indexOf(hit.target.maxhp)]) return;
      const before = new Map(axes.map(({ rec }) => [rec, evSummary(rec.kn)]));
      if (maxHP && !before.has(target)) before.set(target, evSummary(target.kn));
      for (const { rec, stat, space, alive } of axes) project(rec, stat, space, alive);
      if (maxHP) project(target, 'hp', maxHP, hpAlive);
      events.push({
        turn: battle.turn, what: `${hit.source.name}'s ${hit.move.name} hit ${target.name}`,
        shown: `${previous.token} → ${current.token}`, damage: true,
        cuts: Array.from(before, ([rec, prior]) => cut(rec, prior)),
      });
    };
  };
}

/** Called within evidence.mjs's instrumented replay. Unknown or remapped
 * stored Speed, a changed forme, or an unexplained action speed leaves the
 * order unused. The existing order reader does every comparison, including
 * uncertain priorities and the union over hidden equipment. */
function readTraining(context) {
  // The simulator comparison still uses the original lines. Only
  // attribute observations after a later replacement has settled them.
  if (context.view.some(e => e.line.startsWith('|replace|'))) {
    const lines = unmaskIllusion(context.view.map(e => e.line)).lines;
    context = { ...context, view: context.view.map((e, i) => ({ ...e, line: lines[i] })) };
  }
  const { battle, recs, state, events, checks, tainted } = context;
  const inputs = new Map();
  const spaceOf = (rec, stat) => {
    const key = rec.id + '|' + stat;
    if (!inputs.has(key)) inputs.set(key, inputSpace(battle, rec, stat));
    return inputs.get(key);
  };
  const displays = new Map();
  const displaysFor = (rec, max) => {
    const key = `${rec.exact}|${max}`;
    if (!displays.has(key)) displays.set(key, healthDisplays(rec.pokemon, rec.exact, max));
    return displays.get(key);
  };
  readHP(context, spaceOf, displaysFor);
  const spaces = new Map();
  const speedInputs = (rec, read, real) => {
    const p = rec.pokemon;
    if (rec.unmapped.has('spe') || rec.deps.spe || p.transformed || p.species !== rec.startSpecies) return null;
    if (p.storedStats.spe !== battle.statModify(p.species.baseStats, p.set, 'spe')) return null;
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
      const table = Float64Array.from(spaces.get(rec).values, value => {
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
  const speed = attachSpeed(battle, {
    ...context, sync() {}, frames: null, unmaskedAfter: () => false, speedInputs,
    measure: rec => rec.flat.spe.slice(),
    cutOf(rec, previous) {
      if (rec.kn.known || !rec.flat.spe.some((v, i) => v !== previous[i])) return null;
      const before = evSummary(rec.kn);
      project(rec, 'spe', spaces.get(rec), rec.flat.spe);
      return cut(rec, before);
    },
  });
  return {
    state,
    damage: damageReader(context, spaceOf, displaysFor),
    residual: residualReader(context, spaceOf, displaysFor),
    finish() {
      state.ended = true;
      const rules = speed.rules();
      if (!tainted()) speed.apply(rules);
    },
    result: () => ({ checks, events, hiddenTaint: tainted() }),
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
  let disguised = false;
  const possible = new Map();
  const addUser = (side, i) => {
    if (possible.has(side) && possible.get(side) !== i) disguised = true;
    possible.set(side, i);
  };
  for (const [s, team] of sets.entries()) {
    const side = `p${s + 1}`;
    const names = new Set();
    for (const [i, set] of team.entries()) {
      const id = `${side}:${i}`;
      const kn = evKnowledge(training, known[s] || (pin?.id === id && !set.boxes));
      if (pin?.id === id && !kn.known) {
        kn.pairs = statsWith(stat => sequence(kn.cap + 1).map(ev => ev === pin.evs[stat] ? allIVs : 0));
      }
      const name = set.name || set.species;
      if (couldDisguise(dex, set)) addUser(side, i);
      if (names.has(name)) disguised = true;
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
  if (observed.some(l => l.startsWith('|replace|') && !possible.has(l.split('|')[2]?.slice(0, 2)))) disguised = true;
  for (const [side, i] of possible) {
    if (built.forced?.length || !settledEntrances(observed, formatid, side, i)) disguised = true;
  }
  // With unresolved identities, even a correct playback cannot establish
  // which slot incurred a hit or moved first.
  if (disguised) uncertain(0, 'Identities', 'a possible disguise or duplicate name makes attribution uncertain');
  if (!complete) uncertain(0, 'Stat evidence', 'the replay was only partially reconstructed');
  const read = complete && !disguised;
  // The equipment refuter reads raw identities, so a resolved
  // replacement still leaves the full equipment lists in play.
  if (read && fielded.length && !possible.size) {
    const proof = refute({
      formatid, dex, built, bestSets: sets, observed, channel, known, fielded, survivingItems, survivingAbilities,
      itemClause, eventCap: 350_000, deadline: Infinity,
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
  let events = [];
  if (read && !issues.length && built.inputLog.some(line => /^>p[12] /.test(line))) {
    const answer = await trainingEvidence({ inputLog: built.inputLog, observed, channel, knowledge, hidden, readTraining });
    if (answer) {
      events = answer.events;
      checks.push(...answer.checks);
      if (answer.hiddenTaint) uncertain(0, 'Speed', 'a hidden equipment effect was not resolved');
    } else {
      uncertain(0, 'Stat evidence', 'the input log did not reproduce the observed channel');
    }
  }
  // Showdown omits the EV field when all six investments are zero.
  if (units.some(({ kn, used }) => !kn.known && !acceptsEVs(kn, fullEvs(used.evs), used.nature, used.ivs))) {
    issues.push('The stat reading disagreed with its own replay witness, so the ranges were left open.');
    events = [];
    for (const { kn } of units) {
      delete kn.initialStats;
      Object.assign(kn, evKnowledge(training, kn.known));
    }
  }
  for (const warning of issues) uncertain(0, 'Evidence', warning);
  const skipped = observed.filter(line => line.startsWith('|-damage|')).length -
    events.filter(e => e.damage || e.residual === '-damage').length;
  if (skipped > 0) {
    uncertain(0, 'Damage', `${skipped} HP loss${skipped === 1 ? ' did' : 'es did'} not narrow these ranges. Only fully evaluated direct hits and visible item, ability, status or weather effects qualify.`);
  }
  const pokemon = units.map(({ s, i, id, side, name, set, kn, used }) => ({
    id, side, name, known: kn.known, species: set.boxes?.species === 'assumed' ? null : set.species,
    seen: kn.known || seen.has(id), used: picks[s][i], usedIVs: used.ivs,
    from, ...evSummary(kn), teraTypes: possibleTeraTypes(validator, set),
    contains: (evs, nature, ivs) => acceptsEVs(kn, evs, nature, ivs),
  }));
  return {
    ...playback, complete, rounds: 1, training, pokemon, knowledge, equipment, events, checks,
    stop: complete ? 'rebuilt' : playback.capped ? 'team search limit' : built.report.stop || 'no matching team found',
    limits: playback.capped && !complete ? ['trial teams'] : [], warnings: issues, lost: [], work,
  };
}
