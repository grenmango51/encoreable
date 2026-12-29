import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';
import { clearCensus, takeCensus } from '../inference/census.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Increasing Attack changes the first HP figure and then knocks out
  // a target that survived the second hit. Reading beyond the first
  // difference must keep the excess damage a fresh simulation reports.
  const game = played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Earthquake'], nature: 'Adamant', evs: { hp: 4 } }],
    [{ species: 'Snorlax', ability: 'Immunity', moves: ['Amnesia'], nature: 'Serious', evs: { hp: 4 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 1);
  game.sets[0][0].evs.atk = 252;
  const options = { ...game, packedTeams: game.sets.map(team => Teams.pack(team)), openSheet: true, lookahead: true,
    maxVariants: 4, maxProbes: 36, maxBacktracks: 0, maxDieBacktracks: 0 };
  const saved = process.env.ENCOREABLE_VERIFY_PROBES;
  try {
    clearCensus();
    delete process.env.ENCOREABLE_VERIFY_PROBES;
    const trial = await reconstruct(options);
    assert.equal(trial.report.diffs[0].turn, 1);
    assert.equal(trial.ahead.through, 2);
    assert(takeCensus().counts['lookaheads using the best-effort replay']);
    process.env.ENCOREABLE_VERIFY_PROBES = '1';
    const checked = await reconstruct(options);
    assert.deepEqual(trial.report, checked.report);
    assert.deepEqual(trial.ahead.inputLog, checked.ahead.inputLog);
  } finally {
    if (saved === undefined) delete process.env.ENCOREABLE_VERIFY_PROBES;
    else process.env.ENCOREABLE_VERIFY_PROBES = saved;
  }
};
