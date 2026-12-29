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

  // The same stop after a long prefix used to evict itself before
  // the next order could ask for the identical draws.
  const long = played('gen9ou', [
    [{ species: 'Corviknight', ability: 'Pressure', item: 'Mental Herb', moves: ['Bulk Up', 'Iron Defense', 'Agility'] }],
    [{ species: 'Corviknight', ability: 'Mirror Armor', moves: ['Bulk Up', 'Iron Defense', 'Agility', 'Taunt'] }],
  ], ['team 1', 'team 1'], [...Array.from({ length: 59 }, (_, i) =>
    Array(2).fill('move ' + (i < 30 ? 1 : i < 52 ? 2 : 3))), ['move 1', 'move 4']], 0);
  long.sets[0][0].item = '';
  clearCensus();
  const first = await searchReplay({ ...options, ...long }, null, { pause: true });
  const again = await first.more(() => true);
  assert(again.built.rawLog.length + again.built.dice.length > 1024);
  assert.equal(again.built.report.diffs[0].turn, 60);
  assert.match(again.built.report.diffs[0].expected, /^\|-enditem\|p1a: Corviknight\|Mental Herb/);
  assert(takeCensus().counts['repeated retries reused'] > 0);
};
