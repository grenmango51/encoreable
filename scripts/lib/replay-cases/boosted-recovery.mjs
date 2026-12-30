import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The KO names the highest stat. Raising it reverses the order
  // of the two terrain recoveries unless the foe had a Speed item.
  const game = played('gen9nationaldex', [
    [{ species: 'Kartana', ability: 'Beast Boost', nature: 'Timid', item: 'Grassium Z',
      evs: { hp: 252, spe: 252 }, ivs: { atk: 19 }, moves: ['Leaf Blade'] },
      { species: 'Slowking', ability: 'Regenerator', moves: ['Slack Off'] }],
    [{ species: 'Tapu Bulu', item: 'Choice Scarf', ability: 'Grassy Surge', nature: 'Jolly',
      evs: { atk: 252, spe: 252 }, moves: ['Wood Hammer'] },
      { species: 'Magikarp', ability: 'Swift Swim', moves: ['Splash'] }],
  ], ['team 21', 'team 12'], [['switch 2', 'move 1'], ['move 1', 'switch 2']], 0, '1,2,3,7');
  assert(game.observed.includes('|-boost|p1a: Kartana|spe|1'));
  assert.match(game.observed.find(l => l.startsWith('|-heal|')), /Tapu Bulu/);
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[0][0], { nature: '', evs: { hp: 252, spe: 0 }, ivs: { atk: 19, spe: 0 } });
  Object.assign(game.sets[1][0], { item: '', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 10, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
