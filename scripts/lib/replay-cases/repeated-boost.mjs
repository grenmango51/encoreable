import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The target keeps raising its Special Defence. Refitting only
  // one ability at a time loses the earlier Moonblasts.
  const game = played('gen9ou', [
    [{ species: 'Clefable', ability: 'Unaware', item: 'Leftovers', moves: ['Moonblast', 'Stealth Rock'] }],
    [{ species: 'Frosmoth', ability: 'Ice Scales', item: 'Chesto Berry', moves: ['Quiver Dance'] }],
  ], ['team 1', 'team 1'], [['move 2', 'move 1'], ...Array.from({ length: 5 }, () => ['move 1', 'move 1'])], 0, '1,2,3,4');
  const sets = readOff(game);
  Object.assign(sets[0][0], { ability: 'Magic Guard', item: 'Leftovers' });
  Object.assign(sets[1][0], { ability: 'Shield Dust', item: 'Chesto Berry' });
  const { built, sets: found } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 10, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert.deepEqual(found.flat().map(set => set.ability), ['Unaware', 'Ice Scales']);
};
