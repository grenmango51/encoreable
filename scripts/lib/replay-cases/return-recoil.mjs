import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const play = (hp, seed) => played('gen3ou', [
    [{ species: 'Snorlax', gender: 'M', ability: 'Immunity', moves: ['Double-Edge', 'Curse'], evs: { hp: 4, atk: 100 } }],
    [{ species: 'Voltorb', ability: 'Static', moves: ['Substitute'], evs: { hp: 252 }, ivs: { hp } },
      { species: 'Celebi', ability: 'Natural Cure', item: 'Leftovers', moves: ['Calm Mind'], evs: { hp: 252 } }],
  ], ['move 1', 'move 1'], [['move 1', 'switch 2'], ['move 2', 'switch 2'], ['move 2', 'switch 2']], 0, '1,2,3,' + seed);
  // The guessed Substitute and the next hit print both recoils, but
  // leave the recipient a point short on its return. Changing the hit
  // alone breaks the second recoil. The maker's HP must change too.
  const game = play(23, 3), { sets } = play(19, 10);
  for (const set of sets.flat()) set.level ??= 100;
  const pin = { id: 'p2:1', evs: sets[1][1].evs };
  const start = await searchReplay({ ...game, sets, pin, known: [true, false] }, null, { opening: 20 });
  const { built } = start.more ? await start.more(() => true) : start;
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
