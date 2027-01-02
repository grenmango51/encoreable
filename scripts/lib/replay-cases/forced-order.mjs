import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Tinkaton', ability: 'Mold Breaker', item: 'Choice Scarf', nature: 'Jolly', evs: { spe: 252, atk: 252 },
      moves: ['Gigaton Hammer', 'Play Rough'] }],
    [{ species: 'Zamazenta', ability: 'Dauntless Shield', nature: 'Jolly', evs: { spe: 252, hp: 252 }, moves: ['Iron Defense'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0);
  assert(game.observed.includes('|-activate|p1a: Tinkaton|move: Struggle'));
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[0][0], { item: 'Choice Band', boxes: { item: 'assumed' } });
  const { built, work } = await searchReplay({ ...game, known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
