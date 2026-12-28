import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { inferEVs } from '../inference/evs.mjs';

export default async ({ played, searchReplay }) => {
  const game = played('gen9ou@@@+pokemon:baxcalibur', [
    [{ species: 'Baxcalibur', ability: 'Thermal Exchange', moves: ['Glaive Rush'] }],
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['U-turn'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const { observed } = game;
  const dated = ['|t:|' + Date.parse('2023-01-09') / 1000, ...observed];
  const old = dated.filter(line => !line.startsWith('|-singlemove|'));
  assert.equal(old.length + 1, dated.length);
  assert.deepEqual(inTodaysLines(dated), dated);
  assert.deepEqual(inTodaysLines(old), dated);
  // Matching a printed hit on today's server cannot prove the same
  // stats while the damage modifier had a different duration.
  const playback = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  assert(playback.built.report.complete);
  for (const lines of [observed, inTodaysLines(old)]) {
    const reading = await inferEVs({ ...game, observed: lines, known: [true, false] }, playback, {
      fielded: [], candidatesFor: (s, i, field) => [game.sets[s][i][field]],
    });
    assert.equal(reading.checks.some(c => c.what === 'Stat evidence' && c.turn === 1), lines !== observed);
  }
};
