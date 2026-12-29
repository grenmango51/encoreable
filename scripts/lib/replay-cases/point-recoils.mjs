import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';

export default async ({ played, searchReplay }) => {
  // A later recoil can separate Stat Point maxima that agree
  // on every earlier hit and on the target's remaining HP.
  const game = played('gen9championsnationaldex', [
    [{ species: 'Skarmory', ability: 'Sturdy', item: 'Leftovers', nature: 'Impish', moves: ['Spikes'], evs: { hp: 32, def: 32 } }],
    [{ species: 'Staraptor', ability: 'Intimidate', nature: 'Bold', moves: ['Brave Bird', 'Roost', 'Agility'], evs: { hp: 28, def: 28 } }],
  ], ['team 1', 'team 1'], [...Array.from({ length: 14 }, () => ['move 1', 'move 3']),
    ...Array.from({ length: 6 }, (_, i) => ['move 1', i === 4 ? 'move 2' : 'move 1'])], 0);
  for (const set of game.sets.flat()) set.level = 100;
  game.sets[1][0].evs.hp = 32;
  clearCensus();
  const start = await searchReplay({ ...game, known: [false, false] }, null, { opening: 1 });
  assert(start.built.report.diffs[0].expected.includes('[from] Recoil'));
  const { built, work } = await start.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 3, String(work.rebuilds));
  assert.equal(takeCensus().counts['hit fit annealing steps'] || 0, 0);
};
