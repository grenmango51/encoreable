import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';
import { clearCensus, takeCensus } from '../inference/census.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Many low damage rolls leave exactly the same HP. None can repair
  // a missing move several turns later, even after the intervening heals.
  const game = played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', gender: 'M', moves: ['Stealth Rock', 'Dragon Claw', 'Swords Dance'] }],
    [{ species: 'Corviknight', ability: 'Pressure', gender: 'M', moves: ['Iron Defense', 'Roost'] }],
  ], ['team 1', 'team 1'], [
    ['move 1', 'move 1'], ...Array(4).fill(['move 2', 'move 2']), ['move 3', 'move 1'],
  ], 0);
  game.sets[0][0].moves.pop();
  const options = { ...game, packedTeams: game.sets.map(team => Teams.pack(team)), guessed: ['p1'],
    stopAtMismatch: true, maxBacktracks: 0, maxDieBacktracks: 1, maxVariants: 4, maxProbes: 96 };
  const saved = process.env.ENCOREABLE_VERIFY_PROBES;
  try {
    clearCensus();
    delete process.env.ENCOREABLE_VERIFY_PROBES;
    const trial = await reconstruct(options);
    assert.equal(trial.report.diffs[0].turn, 6);
    const reused = takeCensus().counts;
    assert(reused['redraw scores reused']);
    // The failed edit visits other turns before it comes back to
    // this same position. Verify those local probes too.
    assert(reused['turn plays reused']);
    process.env.ENCOREABLE_VERIFY_PROBES = '1';
    const checked = await reconstruct(options);
    const verified = takeCensus().counts;
    assert(verified['redraw scores verified']);
    assert(verified['turn plays verified']);
    assert.deepEqual(trial.report, checked.report);
    assert.deepEqual(trial.pins, checked.pins);
    assert.deepEqual(trial.cost, checked.cost);
  } finally {
    if (saved === undefined) delete process.env.ENCOREABLE_VERIFY_PROBES;
    else process.env.ENCOREABLE_VERIFY_PROBES = saved;
  }
};
