import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both hits fit without the modifier until the second adds a boost.
  // Restoring it triggers a survival effect on the first target.
  const game = played('gen9nationaldex', [
    [{ species: 'Druddigon', ability: 'Sheer Force', moves: ['Fire Punch', 'Power-Up Punch'], nature: 'Adamant', evs: { atk: 252 } }],
    [{ species: 'Forretress', ability: 'Sturdy', item: 'Leftovers', moves: ['Stealth Rock'], evs: { hp: 252, def: 160 } },
      { species: 'Suicune', ability: 'Pressure', item: 'Leftovers', moves: ['Toxic'], evs: { hp: 252 } }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2']], 0);
  const sets = readOff(game);
  Object.assign(sets[0][0], { ability: 'Rough Skin', nature: 'Adamant', moves: game.sets[0][0].moves, evs: { hp: 252, atk: 252 } });
  for (const set of sets[1]) Object.assign(set, { nature: 'Gentle', evs: { hp: 252, def: 4 } });
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
