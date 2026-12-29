import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Pelipper can enter before the gas ends. Then its weather
  // announcement comes between the end and the actual switch.
  const fast = { nature: 'Jolly', evs: { spe: 252 }, ivs: {} };
  const slow = { nature: 'Relaxed', evs: { hp: 4 }, ivs: { spe: 0 } };
  for (const [one, two] of [[slow, fast], [fast, slow]]) {
    const game = played('gen9doublesou', [
      [{ species: 'Weezing', ability: 'Neutralizing Gas', moves: ['Haze'], ...one },
        { species: 'Toxapex', ability: 'Regenerator', moves: ['Protect'] },
        { species: 'Dragonite', ability: 'Multiscale', moves: ['Dragon Dance'] }],
      [{ species: 'Incineroar', ability: 'Blaze', moves: ['Protect'], ...two },
        { species: 'Slowbro', ability: 'Own Tempo', moves: ['Amnesia'] },
        { species: 'Pelipper', ability: 'Drizzle', moves: ['Tailwind'] }],
    ], ['team 123', 'team 123'], [['switch 3, move 1', 'switch 3, move 1']], 0);
    const end = game.observed.indexOf('|-end|p1a: Weezing|ability: Neutralizing Gas');
    assert(end > 0);
    assert.equal(game.observed[end + 1].startsWith('|-weather|'), one === slow);
    for (const set of game.sets.flat()) set.level ??= 100;
    Object.assign(game.sets[0][0], two);
    Object.assign(game.sets[1][0], one);
    const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 5 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
