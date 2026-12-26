import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';
import { itemTimes } from '../inference/replay-search.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

// The damage of a hit with another item is asked for with dice that stand still. The dice a rebuild
// forces for the battle itself may not land on such a question, nor may the question use one up.
export default async ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Mamoswine', ability: 'Thick Fat', moves: ['Earthquake'] }],
    [{ species: 'Alomomola', ability: 'Regenerator', moves: ['Wish'], evs: { hp: 252, def: 252 } }],
  ], ['team 1', 'team 1'], Array(4).fill(['move 1', 'move 1']), 2);
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)) });
  assert(built.report.complete && built.inputLog.some(line => line.startsWith('>rng at ')));
  for (let again = 0; again < 2; again++) {
    const hits = await itemTimes({ built }, { s: 0, i: 0 }, ['Leftovers', 'Soft Sand'], 4);
    assert.deepEqual(hits.map(hit => [hit.turn, hit.held, [...hit.weights.keys()]]), [1, 2, 3, 4].map(turn => [turn, hits[0].held, ['Soft Sand']]));
  }
};
