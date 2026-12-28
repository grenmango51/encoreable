import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The guessed item puts Staraptor first in the sand. The item
  // needed by its hit leaves that earlier order to its Speed.
  const game = played('gen9ou', [
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Rock Slide'] },
      { species: 'Staraptor', ability: 'Reckless', item: 'Choice Band', nature: 'Adamant', evs: { atk: 252, spe: 252 }, moves: ['Brave Bird'] }],
    [{ species: 'Manaphy', ability: 'Hydration', nature: 'Modest', evs: { hp: 252, spe: 84 }, moves: ['Tail Glow'] }],
  ], ['team 12', 'team 1'], [['switch 2', 'move 1'], ['move 1', 'move 1']], 0);
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) Object.assign(set, game.sets[s][i]);
  Object.assign(sets[0][1], { item: 'Choice Scarf', evs: { atk: 252 } });
  assert.deepEqual(game.observed.filter(l => l.endsWith('|[from] Sandstorm')).slice(0, 2)
    .map(l => l.split('|')[2]), ['p1a: Staraptor', 'p2a: Manaphy']);
  const result = await searchReplay({ ...game, sets, pin: { id: 'p2:0', evs: sets[1][0].evs }, known: [false, false] }, null, { opening: 20, pause: true });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs));
};
