import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Both intervals began on the same turn. Their residual order can
  // hide a correct duration until the tie is also drawn the other way.
  const set = { species: 'Toxapex', ability: 'Regenerator', moves: ['Infestation', 'Haze', 'Recover'] };
  for (const seed of [1, 3]) {
    const game = played('gen9ou', [[set], [set]], ['team 1', 'team 1'], [
      ['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 2'],
      ['move 3', 'move 2'], ['move 3', 'move 1'], ['move 1', 'move 2'],
    ], 0, '1,2,3,' + seed);
    const { report } = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)),
      guessed: ['p1', 'p2'], fixedReadings: true, stopAtMismatch: true,
      maxBacktracks: 3, maxDieBacktracks: 1, maxVariants: 8, maxProbes: 96 });
    assert(report.complete, JSON.stringify(report.diffs[0]));
  }
};
