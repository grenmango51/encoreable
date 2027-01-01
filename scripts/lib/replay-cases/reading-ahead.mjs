import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ProbeVerificationError, reconstruct, verifyTrial } from '../reconstruct.mjs';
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
    const raw = trial.ahead.rawLog;
    const withLog = rawLog => ({ ...trial, ahead: { ...trial.ahead, rawLog } });
    const clock = raw.findIndex(line => line.startsWith('|t:|'));
    const hit = raw.findIndex(line => line.startsWith('|-damage|'));
    assert(clock >= 0 && hit >= 0);
    verifyTrial(trial, withLog(raw.with(clock, '|t:|0')), 'later clock');
    assert.throws(() => verifyTrial(trial, withLog(raw.toSpliced(clock, 1)), 'missing clock'), ProbeVerificationError);
    const changed = raw.with(hit, raw[hit].replace(/\d+\//, '0/'));
    assert.throws(() => verifyTrial(trial, withLog(changed), 'different hit'), ProbeVerificationError);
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
