import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The first four drains match before Leech Seed gives
  // Tropius 76% instead of 77%. Keep the two earlier targets' rolls
  // together while adjusting the recipient's maximum.
  for (const [seed, hp, other, tries, full] of [
    [2, 228, 252, 2], [3, 232, 244, 4],
    // A donor still at full HP prints no earlier drain. The transfer
    // needs a much smaller maximum than the starting guess.
    [3, 252, 12, 2, true],
  ]) {
    const game = played('gen9doublesou', [
      [{ species: 'Tropius', ability: 'Harvest', nature: 'Careful', moves: ['Growth', 'Leech Seed'], evs: { hp, spd: 252, spe: 6 } },
      { species: 'Maushold', ability: 'Friend Guard', moves: [full ? 'Tidy Up' : 'Super Fang'], evs: { hp: 252, spe: 252 } }],
      [{ species: 'Bellibolt', ability: 'Electromorphosis', nature: 'Modest', moves: ['Charge', 'Parabolic Charge'],
        evs: { hp: other, spa: 252, spe: 6 } },
      { species: 'Oranguru', ability: 'Telepathy', nature: 'Sassy', moves: ['Calm Mind', 'Instruct'], ivs: { spe: 0 } }],
    ], ['team 12', 'team 12'], full ? [
      ['move 1, move 1', 'move 1, move 1'], ['move 2 1, move 1', 'move 2, move 1'],
    ] : [
      ['move 1, move 1 1', 'move 1, move 1'], ['move 2 1, move 1 1', 'move 2, move 2 -1'],
    ], 0, '1,2,3,' + seed);
    for (const set of game.sets.flat()) set.level = 100;
    if (full) game.sets[1][0].evs.hp = 252;
    const { built, work } = await searchReplay({ ...game, known: [false, false], maxTrials: 4 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert(work.rebuilds <= tries, String(work.rebuilds));
  }
};
