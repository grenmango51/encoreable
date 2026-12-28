import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { reconstruct, verifyTrial } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, searchReplay }) => {
  // The missing item stops the replay after an earlier Speed tie.
  // Each order tries other draws of that tie from the same teams.
  const game = played('gen9ou', [
    [{ species: 'Corviknight', ability: 'Pressure', item: 'Mental Herb', moves: ['Bulk Up', 'Roost'] }],
    [{ species: 'Corviknight', ability: 'Mirror Armor', moves: ['Bulk Up', 'Taunt'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0);
  await checkPlays(game);
  game.sets[0][0].item = '';
  clearCensus();
  const options = { ...game, known: [true, true], budgetScale: 0.03, maxProbes: 8 };
  const { work, built } = await searchReplay(options);
  assert(!built.report.complete);
  assert.match(built.report.diffs[0].expected, /^\|-enditem\|p1a: Corviknight\|Mental Herb/);
  assert(takeCensus().counts['repeated retries reused'] > 0);
  assert(work.probes < 300, String(work.probes));
  game.sets[0][0].item = 'Mental Herb';
  assert((await searchReplay(options)).built.report.complete);
};

async function checkPlays(game) {
  const trialPlan = {};
  const play = (item, extra = {}) => reconstruct({
    ...game, guessed: ['p1', 'p2'], trialPlan, stopAtMismatch: true,
    packedTeams: [Teams.pack([{ ...game.sets[0][0], item }]), Teams.pack(game.sets[1])],
    maxVariants: 4, maxProbes: 32, maxBacktracks: 0, maxDieBacktracks: 0, ...extra,
  });
  const first = await play('');
  assert(!first.report.complete);
  // A caller can annotate a failed report. The next search has its own
  // result and budget, even when it asks for the very same plays.
  first.report.diffs[0].expected = 'annotated';
  first.rawLog.length = 0;
  const settings = { maxProbes: 96, maxBacktracks: 3 };
  clearCensus();
  const second = await play('', settings);
  const { counts } = takeCensus();
  assert(counts['failed plays reused across searches'] || counts['failed plays verified across searches']);
  verifyTrial(second, await play('', { ...settings, trialPlan: {} }), 'another probe budget');
  clearCensus();
  await play('', { maxVariants: 8 });
  assert((await play('Mental Herb')).report.complete);
  const separate = takeCensus().counts;
  assert(!separate['failed plays reused across searches'] && !separate['failed plays verified across searches']);
}
