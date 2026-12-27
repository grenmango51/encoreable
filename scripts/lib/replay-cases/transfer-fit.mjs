import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Starmie', ability: 'Natural Cure', moves: ['Ice Beam', 'Recover'], evs: { hp: 8 } }],
    [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Calm Mind', 'Leech Seed'], item: 'Leftovers' }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2'], ['move 2', 'move 2']], 2, '1,2,3,3');
  const hidden = setsFromLog(game.observed, 'p1', game.formatid, { standIn: true, channel: 2 }).sets;
  // The guessed donor can reproduce its percentage while healing the
  // known side too much. A later recovery repeats the same constraint.
  const source = game.sets[0][0];
  Object.assign(hidden[0], source, { evs: { ...source.evs, hp: 252 } });
  const sets = game.sets.with(0, hidden);
  clearCensus();
  const { built, work } = await searchReplay({ ...game, sets, known: [false, true] });
  assert(takeCensus().counts['hit readings reused'] > 0);
  assert(built.report.complete && work.rebuilds <= 5, JSON.stringify([built.report.diffs, work]));
};
