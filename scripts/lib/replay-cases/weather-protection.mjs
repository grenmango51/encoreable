import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The target needs protection from the weather. Changing its item
  // reveals a drop that the attacker can prevent, changing damage too.
  const game = played('gen9doublesou', [
    [{ species: 'Cresselia', ability: 'Levitate', item: 'Safety Goggles', moves: ['Calm Mind'] },
      { species: 'Tyranitar', ability: 'Sand Stream', moves: ['Protect'] }],
    [{ species: 'Kleavor', ability: 'Sheer Force', moves: ['Lunge'] },
      { species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1']], 0, '1,2,3,7');
  Object.assign(game.sets[0][0], { item: 'Covert Cloak', boxes: { item: 'assumed' } });
  Object.assign(game.sets[1][0], { ability: 'Sharpness', boxes: { ability: 'assumed' } });
  const first = await searchReplay({ ...game, known: [false, false], maxTrials: 1 });
  assert.match(first.built.report.diffs[0].actual, /\[from\] Sandstorm$/);
  const { built, sets } = await searchReplay({ ...game, known: [false, false], maxTrials: 14 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert.equal(sets[1][0].ability, 'Sheer Force');
};
