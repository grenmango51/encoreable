import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A first item gets close. A later one fits with a change of
  // spread but then prints its recoil. The first can fit too.
  const game = played('gen9doublesou', [
    [{ species: 'Scrafty', ability: 'Intimidate', nature: 'Adamant', moves: ['Drain Punch'],
      evs: { hp: 252, atk: 236, spe: 20 } },
    { species: 'Maushold-Four', ability: 'Technician', moves: ['Tidy Up'] }],
    [{ species: 'Incineroar', ability: 'Intimidate', nature: 'Adamant', moves: ['Fake Out'],
      evs: { hp: 252, atk: 252 } },
    { species: 'Grimmsnarl', ability: 'Prankster', moves: ['Reflect'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1 1, move 1']], 0, '1,2,3,7');
  for (const set of game.sets.flat()) set.level = 100;
  game.sets[0][0].nature = undefined;
  Object.assign(game.sets[0][1], { ability: 'Friend Guard', boxes: { ability: 'assumed' } });
  Object.assign(game.sets[1][0], { nature: 'Hasty', boxes: { item: 'assumed', assumedItems: ['Choice Band'] } });
  const { built } = await searchReplay({ ...game, battleDate: '2026-01-16', known: [false, false], maxTrials: 29 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
