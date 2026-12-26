import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';
import { itemTimes, itemWeights } from '../inference/replay-search.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const match = item => played('gen9ou', [
    [{ species: 'Mamoswine', item, ability: 'Thick Fat', moves: ['Earthquake', 'Ice Shard'] }],
    [{ species: 'Alomomola', ability: 'Regenerator', moves: ['Wish'], evs: { hp: 252, def: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 2', 'move 1']], 2);
  const game = match('');
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)) });
  assert(built.report.complete);
  const losses = g => g.observed.filter(l => l.startsWith('|-damage|'));
  const boosted = losses(match('Metronome')), ordinary = losses(game);
  assert.equal(ordinary[0], boosted[0]);
  assert.notEqual(ordinary[1], boosted[1]);
  const slot = { s: 0, i: 0 }, items = ['Metronome', 'Leftovers'];
  const weights = await itemTimes({ built }, slot, items, 3);
  assert.deepEqual(weights.map(h => [...h.weights.keys()]), [[], ['Metronome'], []]);
  assert.deepEqual(await itemWeights({ built }, slot, 2, Infinity, items), weights[1].weights);
};
