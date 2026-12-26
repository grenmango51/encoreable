import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';
import { itemTimes } from '../inference/replay-search.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

// Calculating a hit advances a volatile. Asking about an inert item
// twice must neither strengthen this hit nor change any later hit.
export default async ({ played }) => {
  const game = played('gen3ou', [
    [{ species: 'Wailord', ability: 'Water Veil', moves: ['Rollout'] }],
    [{ species: 'Swampert', ability: 'Torrent', moves: ['Growl'] }],
  ], ['move 1', 'move 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0);
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)) });
  assert(built.report.complete);
  const hits = names => itemTimes({ built }, { s: 0, i: 0 }, names, 3);
  const once = await hits(['Choice Band']);
  assert.equal(once.length, 3);
  assert(once.every(hit => hit.weights.get('Choice Band') > 1));
  assert.deepEqual(await hits(['Leftovers', 'Choice Band', 'Mystic Water']), once);
};
