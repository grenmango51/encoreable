import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou@@@+pokemon:archaludon', [
    [{ species: 'Archaludon', ability: 'Stamina', moves: ['Electro Shot'] },
      { species: 'Zebstrika', ability: 'Motor Drive', moves: ['Agility'] },
      { species: 'Magcargo', ability: 'Flame Body', moves: ['Protect'] }],
    [{ species: 'Slowbro', ability: 'Own Tempo', moves: ['Iron Defense'] },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'] }],
  ], ['team 123', 'team 12'], [
    ['move 1 2, move 1', 'move 1, move 1'],
    ['move 1, switch 3', 'move 1, move 1'],
  ], 0);
  assert(game.observed.some(l => l.startsWith('|move|p1a: Archaludon|Electro Shot|p2b: Torkoal|')));
  const sets = structuredClone(game.sets);
  Object.assign(sets[0][1], { ability: 'Lightning Rod', boxes: { ability: 'assumed' } });
  const { built, work } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
