import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Gengar', ability: 'Cursed Body', moves: ['Confuse Ray', 'Nasty Plot'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind', 'Protect'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,1');
  assert(game.observed.some(l => l.endsWith('[from] confusion')));
  // Slowbro was second, then tried to move first. Make the first
  // guess count even though the second move was never announced.
  const result = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)),
    variantBudget: 1, maxBacktracks: 0, maxDieBacktracks: 0, stopAtMismatch: true });
  assert(result.report.complete, JSON.stringify(result.report.diffs[0]));
};
