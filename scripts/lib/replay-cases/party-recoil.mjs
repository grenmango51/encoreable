import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // All six HP histories constrain the same attacker's recoil. Each
  // switch can bring back a target whose earlier rolls still matter.
  const play = seed => played('gen3ou', [
    [['Snorlax', 'Thick Fat'], ['Blissey', 'Natural Cure'], ['Wailord', 'Water Veil'],
      ['Slaking', 'Truant'], ['Walrein', 'Thick Fat'], ['Hariyama', 'Thick Fat']]
      .map(([species, ability]) => ({ species, ability, gender: 'M', evs: { hp: 252, def: 252 }, nature: 'Bold', moves: ['Rest'] })),
    [{ species: 'Jirachi', nature: 'Bold', ivs: { atk: 0 }, evs: { hp: 252, def: 252 },
      ability: 'Serene Grace', moves: ['Double-Edge', 'Wish'], item: 'Leftovers' }],
  ], ['move 1', 'move 1'], Array.from({ length: 15 }, (_, i) => ['switch ' + (2 + i % 5), 'move 1']), 0, seed);

  for (const [seed, s, i, hp] of [[45, 0, 3, 228], [46, 1, 0, 236]]) {
    const game = play('1,2,3,' + seed);
    for (const set of game.sets.flat()) set.level = 100;
    game.sets[s][i].evs.hp = hp;
    const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 6 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }

  // With the teams fixed only the rolls are open. They must still
  // reproduce every later switch, recoil and recovery. The second
  // history needs the offered heal even at full HP.
  for (const seed of ['1,2,3,33', '1,2,3,38']) {
    const { built } = await searchReplay({ ...play(seed), known: [true, true] }, { opening: 3 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
