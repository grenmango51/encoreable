import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Incineroar', ability: 'Intimidate', item: 'Sitrus Berry', moves: ['Bulk Up'] },
     { species: 'Talonflame', ability: 'Flame Body', moves: ['Tailwind'] }],
    [{ species: 'Whimsicott', ability: 'Infiltrator', item: 'Choice Scarf', moves: ['Switcheroo'] },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1']], 0);
  const sets = readOff(game);
  sets[0][1].ability = 'Gale Wings';
  sets[1][0].ability = 'Prankster';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
