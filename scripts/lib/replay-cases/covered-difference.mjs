import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The damage callback sees both HPs even behind a substitute.
  // Lowering the attacker's maximum also needs a different Zapdos
  // to reproduce the earlier recoil.
  const game = played('gen9nationaldex', [
    [{ species: 'Archeops', ability: 'Defeatist', item: 'Heavy-Duty Boots', evs: { hp: 4, atk: 252 }, moves: ['Head Smash', 'Endeavor'] }],
    [{ species: 'Zapdos', ability: 'Pressure', item: 'Heavy-Duty Boots', evs: { spa: 252 }, moves: ['Defog'] },
      { species: 'Iron Valiant', ability: 'Quark Drive', item: 'Heavy-Duty Boots', evs: { hp: 248, spe: 252 }, moves: ['Substitute', 'Swords Dance'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['', 'switch 2'], ['move 2', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,8');
  assert.equal(game.observed.filter(l => l === '|-end|p2a: Iron Valiant|Substitute').length, 2);
  assert(game.observed.includes('|-activate|p2a: Iron Valiant|move: Substitute|[damage]'));
  for (const set of game.sets.flat()) set.level = 100;
  game.sets[0][0].evs.hp = 212;
  game.sets[1][0].evs.hp = 248;
  game.sets[1][1].evs.hp = 4;
  const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 8, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
