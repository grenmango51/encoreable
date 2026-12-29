import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';
import { itemTimes, itemWeights } from '../inference/replay-search.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, readOff, searchReplay }) => {
  const match = item => played('gen9ou', [
    [{ species: 'Mamoswine', item, ability: 'Thick Fat', moves: ['Earthquake', 'Ice Shard'] }],
    [{ species: 'Alomomola', ability: 'Regenerator', moves: ['Wish'], evs: { hp: 252, def: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 2', 'move 1']], 2);
  const game = match('');
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)) });
  assert(built.report.complete);
  const losses = g => g.observed.filter(l => l.startsWith('|-damage|'));
  const real = match('Metronome');
  const boosted = losses(real), ordinary = losses(game);
  assert.equal(ordinary[0], boosted[0]);
  assert.notEqual(ordinary[1], boosted[1]);
  const slot = { s: 0, i: 0 }, items = ['Metronome', 'Leftovers'];
  const weights = await itemTimes({ built }, slot, items, 3);
  assert.deepEqual(weights.map(h => [...h.weights.keys()]), [[], ['Metronome'], []]);
  assert.deepEqual(await itemWeights({ built }, slot, 2, Infinity, items), weights[1].weights);

  // Swapping away the holder's item must also take away the
  // condition it installed on entry. The real hit keeps it.
  const held = await reconstruct({ ...real, packedTeams: real.sets.map(t => Teams.pack(t)) });
  assert(held.report.complete);
  const reverse = await itemTimes({ built: held }, slot, ['', ...items], 3);
  assert.deepEqual(reverse.map(h => [...h.weights.keys()]), [[], ['', 'Leftovers'], []]);
  assert.equal(reverse[1].weights.get(''), weights[1].held / reverse[1].held);

  // The earlier hit still has to play after a change of item.
  const hidden = readOff(real)[0];
  const { ability, moves, nature, evs } = real.sets[0][0];
  Object.assign(hidden[0], { ability, moves, nature, evs, item: '' });
  const result = await searchReplay({ ...real, sets: [hidden, real.sets[1]], known: [false, true], maxTrials: 35 });
  assert(result.built.report.complete);

  // With the trial's Attack the second hit would end the battle.
  // A lower Attack with the item reaches the third hit.
  const repeated = (item, atk, turns = 3) => played('gen9ou', [
    [{ species: 'Mamoswine', item, ability: 'Thick Fat', nature: 'Adamant', moves: ['Earthquake'], evs: { hp: 252, atk } }],
    [{ species: 'Alomomola', ability: 'Regenerator', moves: ['Wish'], evs: { hp: 24 } }],
  ], ['team 1', 'team 1'], Array(turns).fill(['move 1', 'move 1']), 0);
  const trial = repeated('', 252);
  assert.equal(losses(trial).length, 3);
  assert.match(losses(repeated('Metronome', 252, 2))[1], /0 fnt/);
  assert.equal(losses(repeated('Metronome', 0)).length, 3);
  const later = await itemWeights({ built: trial }, slot, 3, Infinity, items);
  assert(later.get('Metronome') > weights[1].weights.get('Metronome'));
};
