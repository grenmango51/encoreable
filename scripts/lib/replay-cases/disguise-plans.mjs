import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';
import { clearCensus, takeCensus } from '../inference/census.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Corviknight', ability: 'Pressure', moves: ['Protect'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1']], 0);
  const at = game.observed.findIndex(l => l.startsWith('|switch|p1a: Corviknight|'));
  assert(at >= 0);
  const trialPlan = {};
  const trial = async (reused, teams, changes = {}) => {
    const options = { ...game, packedTeams: teams.map(t => Teams.pack(t)), guessed: ['p1', 'p2'],
      fixedReadings: true, stopAtMismatch: true, maxProbes: 8, ...changes };
    const expected = await reconstruct(options);
    clearCensus();
    const got = await reconstruct({ ...options, trialPlan });
    assert.equal(takeCensus().counts['trial disguise analyses reused'] || 0, reused);
    assert.deepEqual(got.report, expected.report);
    assert.deepEqual(got.inputLog, expected.inputLog);
    return got.report.complete;
  };
  assert(await trial(0, game.sets));
  const other = structuredClone(game.sets);
  other[1][0].evs = { def: 252 };
  assert(await trial(1, other));
  await trial(1, other, { forced: [at] });
  // A guess on either possible actor has the same HP span. An exact
  // sheet has a different maximum each time.
  const invested = structuredClone(other);
  for (const set of invested[0]) {
    set.evs = { def: 252 };
    assert(await trial(1, invested));
    assert(await trial(0, invested, { guessed: ['p2'] }));
  }
  const changed = structuredClone(other);
  changed[0][0].moves.push('Protect');
  await trial(0, changed);
  await trial(0, other, { guessed: ['p2'] });
  const next = played(game.formatid, game.sets, ['team 21', 'team 1'], [['move 1', 'move 1']], 0);
  assert(await trial(0, other, { observed: next.observed }));
};
