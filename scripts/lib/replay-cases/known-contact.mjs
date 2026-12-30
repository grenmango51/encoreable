import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const check = async (game, hp, def, iv) => {
    for (const set of game.sets.flat()) set.level = 100;
    Object.assign(game.sets[1][0], { evs: { hp, def }, ivs: { hp: iv } });
    const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 32 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  };

  // The known attacker's contact cost and recovery distinguish rolls
  // that display the same damage on the defender. Its maximum and
  // Defence may both have to move far from the initial guess.
  for (const doubles of [false, true]) {
    const ally = doubles ? [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'], evs: { hp: 252 } }] : [];
    const round = move => doubles ? ['move 1 1, move 1', 'move ' + move + ', move 1'] : ['move 1', 'move ' + move];
    const game = played(doubles ? 'gen9doublesou' : 'gen9ou', [
      [{ species: 'Scizor', ability: 'Swarm', item: 'Shell Bell', nature: 'Adamant',
        evs: { hp: 228, atk: 144 }, moves: ['Metal Claw'] }, ...ally],
      [{ species: 'Skarmory', ability: 'Sturdy', item: 'Rocky Helmet', nature: 'Impish',
        evs: { hp: 116, def: 60 }, moves: ['Sandstorm', 'Spikes'] }, ...ally],
    ], doubles ? ['team 12', 'team 12'] : ['team 1', 'team 1'], [1, 1, 2, 1].map(round), 0, '1,2,3,5913');
    await check(game, 208, 200, 12);
  }

  // The player's exact recovery can distinguish the very first roll.
  // Keep the earlier redraw and nearby Defence changes available too.
  const play = (seed, user, atk, hp, def) => played('gen9ou', [
    [{ species: 'Heracross', ability: 'Swarm', item: 'Shell Bell', nature: 'Adamant',
      evs: { hp: user, atk }, moves: ['Brick Break'] }],
    [{ species: 'Forretress', ability: 'Sturdy', item: 'Rocky Helmet', nature: 'Impish',
      evs: { hp, def }, moves: ['Sandstorm', 'Spikes'] }],
  ], ['team 1', 'team 1'], [1, 1, 2, 1].map(n => ['move 1', 'move ' + n]), 1, '1,2,3,' + seed);
  await check(play(29579, 236, 140, 48, 188), 44, 108, 21);
  await check(play(29534, 56, 104, 192, 80), 112, 36, 4);
  await check(play(29571, 64, 100, 124, 208), 204, 196, 13);
};
