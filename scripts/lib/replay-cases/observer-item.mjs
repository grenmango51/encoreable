import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The damage needs an item. The guessed ability on the Pokemon
  // that switched out would have announced it at the start.
  const game = played('gen9ou', [
    [{ species: 'Pikachu', ability: 'Static', item: 'Light Ball', moves: ['Thunderbolt'], evs: { spa: 252 }, nature: 'Modest' }],
    [{ species: 'Wyrdeer', ability: 'Sap Sipper', moves: ['Protect'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'], evs: { def: 252 } }],
  ], ['team 1', 'team 12'], [['move 1', 'switch 2']], 0, '1,2,3,7');
  const sets = readOff(game);
  Object.assign(sets[0][0], { item: '', ability: 'Static', nature: 'Modest' });
  sets[1][0].ability = 'Frisk';
  const { built } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 20, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
