import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Both stats are sampled before the first change is announced.
  // Choosing a different first stat changes the second list of faces.
  const game = played('gen9doublesou', [
    [{ species: 'Smeargle', ability: 'Moody', moves: ['Protect'] },
      { species: 'Glalie', ability: 'Moody', moves: ['Protect'] }],
    [{ species: 'Milotic', ability: 'Marvel Scale', moves: ['Protect'] },
      { species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)),
    maxProbes: 6, maxVariants: 1, maxBacktracks: 0, maxDieBacktracks: 0, stopAtMismatch: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
