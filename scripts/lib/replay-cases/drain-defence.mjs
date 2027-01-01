import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A larger maximum and a healing item can reproduce the first
  // drain. The next one needs the defence item on the earlier hit.
  for (const [move, hp, atk, def, other, wall, seed] of [
    ['Wing Attack', 8, 176, 40, 36, 24, 20563],
    ['Fire Punch', 12, 204, 84, 64, 36, 20564],
  ]) {
    const game = played('gen9nationaldex', [
      [{ species: 'Quilladin', gender: 'F', nature: 'Impish', ability: 'Overgrow', item: 'Eviolite',
        moves: ['Bulk Up', 'Drain Punch'], evs: { hp, atk, def } }],
      [{ species: 'Dragonite', gender: 'M', nature: 'Modest', ability: 'Multiscale', item: 'Flame Orb',
        moves: [move, 'Dragon Dance'], evs: { hp: other, def: wall, spd: 4 }, ivs: { atk: 0, def: 0 } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 2'], ['move 2', 'move 2']], 0, '1,2,3,' + seed);
    for (const set of game.sets.flat()) set.level = 100;
    Object.assign(game.sets[0][0], { item: 'Big Root', boxes: { item: 'assumed' }, evs: { hp: 252, atk, def: 256 - atk } });
    const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 10, pause: true });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
