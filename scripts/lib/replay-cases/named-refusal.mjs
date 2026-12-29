import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The guessed vest and glasses fit the opening hit together. Taunt
  // names the move that the vest would not have let Metagross choose.
  const game = played('gen9nationaldex', [
    [{ species: 'Magikarp', ability: 'Swift Swim', moves: ['Splash'] },
    { species: 'Metagross', ability: 'Clear Body', nature: 'Adamant',
      moves: ['Agility', 'Earthquake'], evs: { hp: 252, atk: 252 } }],
    [{ species: 'Raging Bolt', ability: 'Protosynthesis', nature: 'Modest',
      moves: ['Volt Switch'], evs: { hp: 252, spa: 252 } },
    { species: 'Landorus-Therian', ability: 'Intimidate', nature: 'Jolly',
      moves: ['Taunt', 'Earthquake'], evs: { spe: 252, atk: 252 } }],
  ], ['team 12', 'team 12'], [['switch 2', 'move 1'], ['', 'switch 2'], ['move 1', 'move 1']], 0);
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[1][0], { item: 'Choice Specs', boxes: { item: 'assumed' } });
  Object.assign(game.sets[0][1], { item: 'Assault Vest', boxes: { item: 'assumed', standIns: ['Earthquake'] } });
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
