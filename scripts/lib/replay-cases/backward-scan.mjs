import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';
import { clearCensus, takeCensus } from '../inference/census.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // With no earlier die that can repair the last turn, the search
  // visits every preceding turn in reverse order.
  const game = played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', gender: 'M', moves: ['Swords Dance', 'Stealth Rock'] }],
    [{ species: 'Corviknight', ability: 'Pressure', gender: 'M', moves: ['Iron Defense'] }],
  ], ['team 1', 'team 1'], [...Array(19).fill(['move 1', 'move 1']), ['move 2', 'move 1']], 0);
  game.sets[0][0].moves.pop();
  const options = { ...game, packedTeams: game.sets.map(team => Teams.pack(team)), guessed: ['p1', 'p2'],
    stopAtMismatch: true, maxBacktracks: 1, maxDieBacktracks: 1, maxVariants: 4, maxProbes: 96, snapshotHint: 20 };
  clearCensus();
  const baseline = await reconstruct(options);
  const old = takeCensus().counts;
  clearCensus();
  const trial = await reconstruct({ ...options, trialPlan: {} });
  const now = takeCensus().counts;
  assert.equal(trial.report.diffs[0].turn, 20);
  assert.deepEqual(trial.report, baseline.report);
  assert.deepEqual(trial.pins, baseline.pins);
  assert.deepEqual(trial.cost, baseline.cost);
  assert(now['snapshots kept on a backward scan']);
  assert(now['plays from the start, to a later turn'] < old['plays from the start, to a later turn']);
};
