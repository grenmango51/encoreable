/** Independent planted battles. Sample the published usage tables with a
 * private seed, then let TeamValidator accept the cast and the simulator
 * play it. No calls to the log reader, replay search or inference. */
import { createRequire } from 'node:module';
import { seedFor, randomSpread } from './fuzz.mjs';
import { hash } from './replay-corpus.mjs';
import { trainingFor, replayMovePool } from './replay-teams.mjs';
import { STAT_IDS } from './inference/knowledge.mjs';
import { formatGuesses } from './inference/usage.mjs';
import snapshots from '../fixtures/usage-formats.json' with { type: 'json' };

const require = createRequire(import.meta.url);
const { TeamValidator, toID } = require('pokemon-showdown');
const { PRNG } = require('pokemon-showdown/dist/sim/prng.js');
export const PLANT_DATE = '2026-12-07';

/** A generated battle from its name, `<planted|fuzz>:<format>:<fold>:<n>`, or
 * null. The benchmark takes the `dev` fold; the audits hold out the others. */
export function plantOf(id) {
  const [, kind, format, fold, n] = /^(planted|fuzz):(gen[a-z0-9]+):(dev|[a-d]):([1-9]\d*)$/.exec(id) || [];
  return kind ? { id, kind, format, fold, cap: Number(n) % 5 ? 12 : 60 } : null;
}

function pick(rng, options, weight) {
  let n = rng.random() * options.reduce((total, entry) => total + weight(entry), 0);
  return options.find(entry => (n -= weight(entry)) < 0) || options.at(-1);
}

function ranked(rng, values, n = 1) {
  const shuffled = values.map((value, i) => ({ value, rank: -Math.log(1 - rng.random()) * (1 + i) ** 1.5 }));
  return shuffled.sort((a, b) => a.rank - b.rank).slice(0, n).map(x => x.value);
}

function member(ctx, name, used, preferred = []) {
  const { rng, validator, data, training, varied, items, types, natures } = ctx;
  const { dex, ruleTable } = validator;
  const species = dex.species.get(name);
  if (!species.exists) return null;
  const base = species.baseSpecies;
  const usage = data.sets[name] || data.sets[base];
  if (!usage) return null;
  const moves = [...new Set(usage.moves.concat(preferred))].map(id => dex.moves.get(id)).filter(m => m.exists);
  if (!moves.length) return null;
  const rare = () => varied && rng.random() < 0.3;
  const available = id => !id || !used.has(toID(id));
  const options = (species.requiredItems || usage.items).filter(available);
  if (species.requiredItems && !options.length) return null;
  const abilities = Object.values(species.abilities).filter(Boolean);
  for (let attempt = 0; attempt < 12; attempt++) {
    const item = !species.requiredItems && rare() ? rng.sample(items) : ranked(rng, options)[0] || '';
    if (!available(item)) continue;
    const ability = rare() || !usage.abilities.length ? rng.sample(abilities) : ranked(rng, usage.abilities)[0];
    const spread = pick(rng, data.spreads[name] || data.spreads[base] || [], row => row[2]);
    const usual = spread && rng.random() < (varied ? 0.2 : 0.8);
    const nature = usual ? spread[0] : rng.sample(natures);
    const total = rng.random() < (varied ? 0.5 : 0.1) ? rng.random(training.budget + 1) : training.budget;
    const vector = usual && spread[1].split('/').map(Number);
    const evs = usual ? Object.fromEntries(STAT_IDS.map((s, i) => [s, vector[i]])) : randomSpread(rng, total, training.cap);
    const ivs = training.evs && (rare() || rng.random() < 0.1)
      ? Object.fromEntries(STAT_IDS.map(s => [s, rng.random() < 0.65 ? 31 : rng.random(32)])) : undefined;
    const fixed = attempt < 4 ? preferred.map(m => dex.moves.get(m).name).filter(Boolean) : [];
    // Keep the generation pool stable for the same planted battle seed.
    const odd = rare() ? [...replayMovePool(dex, validator.format.id, species.id, { historical: false })] : [];
    if (odd.length) fixed.unshift(dex.moves.get(rng.sample(odd)).name);
    const chosen = [...new Set(fixed.concat(ranked(rng, moves.map(m => m.name), ruleTable.maxMoveCount)))];
    const set = {
      species: species.name, name: species.name, item: dex.items.get(item).name || '',
      ability: dex.abilities.get(ability).name, evs, nature, ...(ivs && { ivs }),
      moves: chosen.slice(0, ruleTable.maxMoveCount), gender: species.gender || rng.sample(['F', 'M']),
      level: ruleTable.adjustLevel || ruleTable.defaultLevel,
      ...(training.tera && { teraType: species.requiredTeraType || rng.sample(types) }),
    };
    if (!validator.validateSet(set, {})?.length) return set;
  }
  return null;
}

function team(ctx, roster = [], habits = new Map()) {
  const { validator, rng, cast, varied } = ctx;
  const { dex, ruleTable } = validator;
  const size = ruleTable.maxTeamSize;
  for (let batch = 0; batch < 24; batch++) {
    const members = [], used = new Set(), seen = new Set();
    for (let i = 0; i < size * 24 && members.length < size; i++) {
      const name = roster[i] || (varied && rng.random() < 0.25 ? rng.sample(cast) : pick(rng, cast, r => r.weight)).name;
      const base = dex.species.get(name).baseSpecies;
      if (seen.has(base)) continue;
      const set = member(ctx, name, used, habits.get(base));
      if (!set) continue;
      members.push(set);
      seen.add(base);
      if (ruleTable.has('itemclause') && set.item) used.add(toID(set.item));
    }
    if (members.length === size && !validator.validateTeam(members)?.length) return members;
  }
  throw new Error('could not generate a legal team');
}

export function plantRecipe({ formatid, n, varied = false, rosters, intents, cap }) {
  const validator = TeamValidator.get(formatid);
  const { dex } = validator;
  const data = formatid === 'gen9championsvgc2026regmd'
    ? snapshots.gen9championsvgc2026regmcbo3 : formatGuesses(formatid, PLANT_DATE);
  if (!data) throw new Error(`missing planted usage sample for ${formatid}`);
  const seed = BigInt('0x' + hash(`plants-v1/${formatid}/${varied}/${n}`).slice(0, 16));
  const ctx = {
    rng: new PRNG(seedFor(seed, 1)), validator, data, training: trainingFor(formatid), varied,
    types: dex.types.all().filter(t => t.exists && !t.isNonstandard).map(t => t.name),
    natures: dex.natures.all().map(n => n.name),
    items: dex.items.all().filter(item => item.exists && item.gen <= dex.gen).map(item => item.id).concat(''),
    cast: Object.entries(data.spreads).map(([name, rows]) => ({ name, weight: rows.reduce((w, r) => w + r[2], 0) })),
  };
  return {
    formatid, sides: ['p1', 'p2'].map((side, s) => team(ctx, rosters?.[s], intents?.habits[side])),
    ai: [seedFor(seed, 2), seedFor(seed, 3)], seed: seedFor(seed, 4), cap, intents,
  };
}
