import assert from 'node:assert/strict';

export default async ({ played, searchReplay, bench }) => {
  // A full bar on one side and the reading on the other have to
  // come from the same two HP values. Either one can be supplied.
  for (const channel of [1, 2]) {
    const source = channel === 1;
    const game = played('gen9ou', [
      [{ species: 'Dusclops', gender: 'M', nature: 'Timid', ability: 'Pressure', moves: ['Pain Split', 'Shadow Ball'],
        ivs: { hp: 29 }, evs: { hp: 68, spe: 4, spa: 116 } }],
      [{ species: 'Torkoal', gender: 'F', nature: 'Calm', ability: 'Drought', moves: ['Sunny Day'],
        evs: { hp: 124, spd: 44, spe: 4 }, ivs: { atk: 0 } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], channel, '1,2,3,20359');
    for (const set of game.sets.flat()) set.level = 100;
    const hidden = game.sets[source ? 1 : 0][0];
    hidden.evs = { hp: 252, spe: 4 };
    if (!source) hidden.ivs = { hp: 31 };
    const { built } = await searchReplay({ ...game, known: [source, !source] }, null, { opening: 18, pause: true });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }

  // The next hit can be from a third participant on the same turn.
  const duo = played('gen9championsdoublesou', [
    [{ species: 'Sableye', gender: 'M', nature: 'Timid', ability: 'Prankster', moves: ['Pain Split'], evs: { hp: 4, spe: 30 } },
      { species: 'Slowbro', gender: 'M', nature: 'Modest', ability: 'Oblivious', moves: ['Psychic'], evs: { spa: 23, spe: 2 } }, ...bench],
    [{ species: 'Torkoal', gender: 'F', nature: 'Calm', ability: 'Drought', moves: ['Sunny Day'], evs: { hp: 30, spd: 22 } },
      { species: 'Scizor', gender: 'M', ability: 'Technician', moves: ['Protect'], evs: { hp: 25 } }, ...bench],
  ], ['team 123456', 'team 123456'], [['move 1 1, move 1 1', 'move 1, move 1']], 0, '1,2,3,18249');
  for (const set of duo.sets.flat()) set.level = 50;
  duo.sets[0][1].evs = { hp: 24, spa: 1 };
  const pair = await searchReplay({ ...duo, known: [false, true] }, null, { opening: 12, pause: true });
  assert(pair.built.report.complete, JSON.stringify(pair.built.report.diffs[0]));
};
