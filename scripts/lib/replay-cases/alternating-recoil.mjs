import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';

export default async ({ played, searchReplay }) => {
  // After a quiet opening the targets alternate. Changing a roll on
  // either one can upset the next recoil even with the same damage bar.
  const game = played('gen9championsnationaldex', [
    [{ species: 'Skarmory', ability: 'Sturdy', nature: 'Impish', moves: ['Spikes', 'Brave Bird'], evs: { hp: 32, def: 32 } },
      { species: 'Corviknight', ability: 'Pressure', nature: 'Bold', moves: ['Bulk Up'], evs: { hp: 12, def: 32 } }],
    [{ species: 'Staraptor', ability: 'Intimidate', nature: 'Bold', moves: ['Brave Bird', 'Agility'], evs: { hp: 6, def: 28 } }],
  ], ['team 12', 'team 1'], [...Array(14).fill(['move 1', 'move 2']), ['move 1', 'move 1'],
    ...Array(4).fill(['switch 2', 'move 1'])], 0);
  for (const set of game.sets.flat()) set.level = 100;
  game.sets[1][0].evs.hp = 9;
  clearCensus();
  const start = await searchReplay({ ...game, known: [false, false] }, null, { opening: 1 });
  assert.match(start.built.report.diffs[0].expected, /Staraptor.*Recoil/);
  const { built, work } = await start.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 10, String(work.rebuilds));
  assert((takeCensus().counts['hit fit annealing steps'] || 0) <= 48000);
};
