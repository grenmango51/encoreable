import assert from 'node:assert/strict';

export default async ({ played, searchReplay, bench, spare }) => {
  // At the request Rillaboom outspeeds Heatran. Tailwind reverses
  // that before it can move, but Grassy Glide would still act first.
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Grassy Glide', 'Wood Hammer'], evs: { spe: 32 } }, spare, ...bench],
    [{ species: 'Whimsicott', ability: 'Infiltrator', moves: ['Tailwind'], evs: { spe: 32 } },
      { species: 'Heatran', ability: 'Flash Fire', nature: 'Modest', moves: ['Overheat'], evs: { spa: 32, spe: 16 } }, ...bench],
  ], ['team 1234', 'team 1234'], [['move 2 +1, move 1', 'move 1, move 1 +1']], 0);
  assert(game.observed.includes('|faint|p1a: Rillaboom'));
  const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 1 });
  assert(built.report.complete);
  assert(!Object.values(built.pins.variants || {}).some(Boolean));
};
