import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Tailwind precedes Bulk Up, but follows Aqua Jet. Taking away
  // Prankster alone puts the swimmer first in the rain.
  const game = played('gen9doublesou', [
    [{ species: 'Floatzel', ability: 'Water Veil', moves: ['Bulk Up', 'Protect'] },
      { species: 'Politoed', ability: 'Drizzle', moves: ['Rain Dance'], nature: 'Quiet' }],
    [{ species: 'Whimsicott', ability: 'Infiltrator', moves: ['Tailwind'], nature: 'Timid', evs: { spe: 252 } },
      { species: 'Azumarill', ability: 'Huge Power', moves: ['Protect', 'Aqua Jet'] }],
  ], ['team 12', 'team 12'], [
    ['move 1, move 1', 'move 1, move 1'],
    ['move 2, move 1', 'move 1, move 2 +1'],
  ], 0);
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) {
    Object.assign(set, game.sets[s][i]);
    set.boxes.item = 'read';
    if (i) set.boxes.ability = 'read';
  }
  sets[0][0].ability = 'Swift Swim';
  sets[1][0].ability = 'Prankster';
  const result = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 16 });
  assert(result.built.report.complete);
};
