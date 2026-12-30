import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // One fixed hit already distinguishes distant maxima. Its recipient
  // must still fit a second hit, recovery and a final hit at that HP.
  for (const format of ['gen3ou', 'gen9ou']) {
    const turns = [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 1']];
    const game = played(format, [
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'], evs: { spe: 252 }, nature: 'Timid' }],
      [{ species: 'Venusaur', ability: 'Overgrow', moves: ['Growth', 'Synthesis'], nature: 'Quiet',
        evs: { hp: 76, spd: 4 }, ivs: { spe: 0, hp: 18 } }],
    ], format === 'gen3ou' ? turns.shift() : ['team 1', 'team 1'], turns, 1, '1,2,3,5');
    for (const set of game.sets.flat()) set.level = 100;
    game.sets[1][0].evs.hp = 252;
    game.sets[1][0].ivs.hp = 31;
    const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 8 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
