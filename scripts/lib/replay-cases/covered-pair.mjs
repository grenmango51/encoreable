import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The first target's loss is hidden. Keep its roll while fitting the
  // second heal. Stopping at the first heal misses the second example.
  for (const [seed, hp] of [[411, 164], [406, 200]]) {
    const game = played('gen9doublesou', [
      [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Substitute', 'Growth'], evs: { hp: 252, spd: 100 } },
        { species: 'Gholdengo', ability: 'Good as Gold', moves: ['Nasty Plot'], evs: { hp: 180, spd: 12 } }],
      [{ species: 'Sinistcha', ability: 'Hospitality', moves: ['Substitute', 'Matcha Gotcha'], evs: { hp, spa: 116 } },
        { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 2, move 1']], 0, '1,2,3,' + seed);
    assert.equal(game.observed.filter(line => line.includes('[from] drain')).length, 2);
    for (const set of game.sets.flat()) set.level = 100;
    game.sets[1][0].evs.hp = 252;
    game.sets[0][1].evs.hp = 252;
    const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 5 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
