import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const teams = [
    [{ species: 'Landorus', ability: 'Sand Force', moves: ['Earth Power'], evs: { spa: 84 } },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Pachirisu', ability: 'Run Away', moves: ['Rain Dance'], evs: { hp: 4 } },
      { species: 'Gengar', ability: 'Cursed Body', item: 'Focus Sash', evs: { hp: 4 }, moves: ['Nasty Plot'] }],
  ];
  const game = played('gen9doublesou', teams, ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1'], ['move 1 2, move 1', 'pass, move 1']], 0, '1,2,3,6');
  assert(game.observed.includes('|faint|p2a: Pachirisu'));
  assert(game.observed.includes('|-unboost|p2b: Gengar|spd|1'));
  // The guessed ability explains the knockout and conceals the
  // guessed item. Removing it for the later drop needs a new
  // spread on the first target and a new item on the attacker.
  const sets = readOff(game);
  Object.assign(sets[0][0], { ability: 'Sheer Force', item: 'Life Orb', evs: { spa: 84 } });
  Object.assign(sets[1][0], { evs: { hp: 252, spd: 252 }, nature: 'Calm' });
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false], budgetScale: 0.05 });
  assert(work.rebuilds < 40, String(work.rebuilds));
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
