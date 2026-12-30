import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // What the first recipient gained can fit with a healing item.
  // The second returns its remaining HP on the last hit, revealing
  // a different maximum on the attacker.
  const play = seed => played('gen9nationaldex', [
    [{ species: 'Ceruledge', ability: 'Flash Fire', item: 'Life Orb', nature: 'Adamant',
      moves: ['Shadow Claw', 'Bitter Blade', 'Bulk Up'], evs: { hp: 136, atk: 252 } }],
    [{ species: 'Gourgeist-Small', ability: 'Frisk', nature: 'Bold',
      moves: ['Leech Seed', 'Substitute'], evs: { def: 252 } },
    { species: 'Reuniclus', ability: 'Magic Guard', nature: 'Quiet',
      moves: ['Endure', 'Shadow Ball'], evs: { hp: 252, spa: 252 } }],
  ], ['team 1', 'team 12'], [['move 3', 'move 1'], ['move 3', 'move 2'], ['move 1', 'move 1'],
    ['move 1', 'move 1'], ['', 'switch 2'], ['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,' + seed);
  // Even the right initial item can leave a wrong maximum hidden.
  // A later residual on the donor must still fit the earlier gains.
  for (const [seed, item] of [[1, 'Big Root'], [201, ''], [214, 'Big Root']]) {
    const game = play(seed);
    for (const set of game.sets.flat()) set.level = 100;
    Object.assign(game.sets[1][0], { item, boxes: { item: 'assumed' } });
    const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 4 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
