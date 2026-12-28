import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The second target shows the drop. Allowing it changes the damage
  // on the first target as well, a turn before the drop.
  const game = played('gen9championsnationaldex', [
    [{ species: 'Skarmory', ability: 'Sturdy', moves: ['Defog'], nature: 'Gentle', evs: { hp: 15, def: 5 } },
      { species: 'Tapu Lele', ability: 'Psychic Surge', moves: ['Thunderbolt'], nature: 'Hasty', evs: { hp: 3, def: 3 } }],
    [{ species: 'Kingler', ability: 'Hyper Cutter', moves: ['Liquidation'], nature: 'Adamant', evs: { atk: 32, spe: 32 } }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 1']], 0, '5,2,3,4');
  assert(game.observed.includes('|-unboost|p1a: Tapu Lele|def|1'));
  const sets = readOff(game);
  sets[1][0].ability = 'Sheer Force';
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 46 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
