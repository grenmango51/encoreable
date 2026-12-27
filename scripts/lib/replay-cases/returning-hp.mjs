import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Two rolls both leave 52% on turn one, but only one gives the
  // observed 85% on return. There is no other die to change.
  const game = played('gen9ou', [
    [{ species: 'Alomomola', ability: 'Regenerator', moves: ['Mirror Coat'] },
      { species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'] }],
    [{ species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Close Combat', 'Stealth Rock'], evs: { atk: 252 } }],
  ], ['team 12', 'team 1'], [
    ['move 1', 'move 1'], ['switch 2', 'move 2'], ...Array(4).fill(['move 1', 'move 2']), ['switch 2', 'move 2'],
  ], 0, '1,2,3,2');
  const options = { ...game, packedTeams: game.sets.map(team => Teams.pack(team)), guessed: ['p1', 'p2'],
    stopAtMismatch: true, maxBacktracks: 3, maxVariants: 4, maxProbes: 96, directed: 0.03, trialPlan: {} };
  const first = await reconstruct({ ...options, maxDieBacktracks: 0 });
  assert.equal(first.report.diffs[0].turn, 7);
  assert.match(first.report.diffs[0].expected, /^\|switch\|.*\|85\/100$/);
  clearCensus();
  const retry = await reconstruct({ ...options, maxDieBacktracks: 1 });
  assert(retry.report.complete);
  assert.equal(retry.cost.dieBacktracks, 1);
  // Verification runs the same trial a second time without a shared plan.
  const { counts } = takeCensus();
  assert.equal(counts['redraw scans for other lines'], counts['rebuild backtracks over a die']);
};
