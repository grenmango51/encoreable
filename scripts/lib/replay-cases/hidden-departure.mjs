import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const wait = 'move 1, move 1', change = 'move 1, switch 3';
  const game = played('gen9doublesou', [
    [{ species: 'Weezing', ability: 'Neutralizing Gas', moves: ['Haze'] },
      { species: 'Magcargo', ability: 'Flame Body', moves: ['Protect'] },
      { species: 'Slowbro', ability: 'Regenerator', item: 'Ability Shield', moves: ['Substitute'] }],
    [{ species: 'Metagross', ability: 'Clear Body', moves: ['Iron Defense'] },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'] }],
  ], ['team 123', 'team 12'], [[change, wait], [wait, wait], [change, wait], [change, wait]], 0);
  assert(!game.observed.some(l => l.includes('Ability Shield')));
  const sets = structuredClone(game.sets);
  Object.assign(sets[0][2], { item: '', boxes: { item: 'assumed' } });
  const { built, work } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
