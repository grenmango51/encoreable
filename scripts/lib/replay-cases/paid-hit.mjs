import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The target's first HP difference can also change the next
  // recovery and the hit the recipient takes in the same turn.
  // A later drain needs the same target maximum as the first.
  const check = async (seed, known, hp, iv, spa, attack) => {
    const game = played('gen9ou', [
      [{ species: 'Vaporeon', ability: 'Water Absorb', nature: 'Bold',
        moves: ['Ice Beam'], evs: { hp: 252, def: 148, spa }, ivs: { hp } }],
      [{ species: 'Comfey', ability: 'Triage', nature: 'Modest', item: 'Leftovers',
        moves: ['Calm Mind', 'Draining Kiss', 'Giga Drain'], evs: { hp: 252, spa: attack, spd: 4 }, ivs: { hp: iv } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', known ? 'move 2' : 'move 3']],
    Number(known), '1,2,3,' + seed);
    for (const [s, [set]] of game.sets.entries()) {
      set.level = 100;
      if (s || !known) {
        set.evs = { hp: 252, spa: 4, spd: 0, def: 0 };
        set.ivs.hp = 31;
      }
    }
    const { built } = await searchReplay({ ...game, known: [known, false], maxTrials: 12 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  };
  await check(6, false, 29, 29, 8, 136);
  await check(27, true, 28, 28, 92, 28);
};
