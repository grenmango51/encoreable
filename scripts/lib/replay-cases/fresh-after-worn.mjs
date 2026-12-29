import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The pivot hit leaves enough behind to heal to 86% at several
  // maxima. The next Substitute breaks in one hit and narrows them.
  const game = played('gen9ou', [
    [{ species: 'Zamazenta', ability: 'Dauntless Shield', nature: 'Jolly', teraType: 'Water',
      moves: ['Substitute', 'Iron Defense'], evs: { hp: 204, spe: 252 } }],
    [{ species: 'Tropius', ability: 'Harvest', nature: 'Modest', moves: ['Substitute', 'Giga Drain'],
      evs: { hp: 252, spa: 252 } },
    { species: 'Dragapult', ability: 'Clear Body', nature: 'Modest', moves: ['U-turn'] }],
  ], ['team 1', 'team 12'], [['move 1 terastallize', 'move 1'], ['move 2', 'switch 2'], ['move 2', 'move 1'],
    ['', 'switch 2'], ['move 2', 'move 2'], ['move 1', 'move 2']], 0, '1,2,3,2');
  for (const set of game.sets.flat()) set.level = 100;
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
