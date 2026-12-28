import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Talonflame', ability: 'Flame Body', moves: ['Feather Dance', 'Roost', 'Will-O-Wisp'] },
     { species: 'Breloom', ability: 'Technician', moves: ['Spore', 'Bulk Up'] }],
    [{ species: 'Torkoal', ability: 'Shell Armor', moves: ['Iron Defense'] },
     { species: 'Farigiraf', ability: 'Armor Tail', item: 'Lum Berry', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [
    ['move 3 2, move 2', 'move 1, move 1'], ['move 2, move 2', 'move 1, move 1'],
    ['move 1 1, move 1 2', 'move 1, move 1']], 0);
  // The eaten berry rules out Cud Chew. Restoring Armor Tail now
  // stops the earlier attack until we remove Gale Wings too.
  const sets = readOff(game);
  sets[1][0].ability = 'Shell Armor';
  sets[0][0].ability = 'Gale Wings';
  sets[1][1].ability = 'Sap Sipper';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
