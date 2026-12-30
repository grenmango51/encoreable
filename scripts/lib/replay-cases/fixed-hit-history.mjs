import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // One fixed hit already distinguishes distant maxima. Its recipient
  // must still fit the later recovery or a knockout which the trial
  // survives at 1%. Keep the same maximum throughout.
  const check = async (format, heal, hp, iv, seed) => {
    const turns = [['move 1', 'move 1'], ['move 1', heal ? 'move 2' : 'move 1'], ['move 1', 'move 1']];
    const game = played(format, [
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'], evs: { spe: 252 }, nature: 'Timid' }],
      [{ species: 'Venusaur', ability: 'Overgrow', moves: ['Growth', 'Synthesis'], nature: 'Quiet',
        evs: { hp, spd: 4 }, ivs: { spe: 0, hp: iv } }],
    ], format === 'gen3ou' ? turns.shift() : ['team 1', 'team 1'], turns, Number(heal), '1,2,3,' + seed);
    if (!heal) assert(game.observed.includes('|faint|p2a: Venusaur'));
    for (const set of game.sets.flat()) set.level = 100;
    game.sets[1][0].evs.hp = 252;
    game.sets[1][0].ivs.hp = 31;
    const { built } = await searchReplay({ ...game, known: [heal, false], maxTrials: 8 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  };
  for (const format of ['gen3ou', 'gen9ou']) {
    await check(format, true, 76, 18, 5);
    await check(format, false, 72, 12, 20);
  }
};
