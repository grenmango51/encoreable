import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A larger drain on a smaller remainder fits the first heal.
  // On the fresh Substitute that same modifier gives too much.
  const game = played('gen9ou', [
    [{ species: 'Cottonee', ability: 'Prankster', nature: 'Bold', item: 'Eviolite', teraType: 'Water',
      moves: ['Substitute', 'Cotton Guard', 'Growth'], evs: { hp: 252, def: 252 } }],
    [{ species: 'Tropius', ability: 'Harvest', nature: 'Modest', moves: ['Substitute', 'Giga Drain'],
      evs: { hp: 252, spa: 252 } },
    { species: 'Dragapult', ability: 'Clear Body', nature: 'Adamant', moves: ['U-turn'] }],
  ], ['team 1', 'team 12'], [['move 1 terastallize', 'move 1'], ['move 2', 'switch 2'], ['move 3', 'move 1'],
    ['', 'switch 2'], ['move 3', 'move 2'], ['move 1', 'move 2']], 0, '1,2,3,1');
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[0][0], { item: '', boxes: { item: 'assumed' } });
  Object.assign(game.sets[1][0], { item: 'Big Root', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
