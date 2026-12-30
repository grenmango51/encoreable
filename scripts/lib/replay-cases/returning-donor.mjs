import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The target of Endeavor switches out, then returns at the same
  // percentage under either guess. Its remaining HP distinguishes
  // the earlier user's maxima only when a third Pokémon drains it.
  const game = played('gen9ou', [
    [{ species: 'Donphan', ability: 'Sturdy', level: 25, moves: ['Endeavor'], ivs: { hp: 23 } },
      { species: 'Hitmonchan', ability: 'Iron Fist', moves: ['Substitute', 'Drain Punch'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Amnesia'] }],
  ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['switch 2', 'switch 2'],
    ['move 1', 'switch 2'], ['move 2', 'move 1']], 0);
  for (const set of game.sets.flat()) set.level ??= 100;
  game.sets[0][0].ivs.hp = 31;
  const start = await searchReplay({ ...game, known: [false, false] }, null, { opening: 1 });
  assert.match(start.built.report.diffs[0].expected, /Hitmonchan\|92\/100\|\[from\] drain/);
  const { built, work } = await start.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 3, String(work.rebuilds));
};
