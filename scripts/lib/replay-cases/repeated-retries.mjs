import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';

export default async ({ played, searchReplay }) => {
  // The missing item stops the replay after an earlier Speed tie.
  // Each order tries other draws of that tie from the same teams.
  const game = played('gen9ou', [
    [{ species: 'Corviknight', ability: 'Pressure', item: 'Mental Herb', moves: ['Bulk Up', 'Roost'] }],
    [{ species: 'Corviknight', ability: 'Mirror Armor', moves: ['Bulk Up', 'Taunt'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0);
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
