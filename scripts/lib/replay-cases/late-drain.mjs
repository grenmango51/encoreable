import assert from 'node:assert/strict';

export default async ({ played, searchReplay, bench }) => {
  // A guessed item can fit the drain on a different pair of maxima.
  // The target's own later heals expose the mistake.
  for (const [format, seed, hp, spd, other, opening] of [
    ['gen9doublesou', 24275, 11, 7, 5, 10],
    ['gen9championsvgc2026regmd', 24276, 18, 10, 10, 6],
  ]) {
    const ev = format === 'gen9doublesou', stat = n => ev ? n * 8 : n;
    const reserve = [...bench.slice(0, 2), { species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect'] }]
      .map(set => ({ ...set, evs: { hp: stat(20) } }));
    const preview = ev ? 'team 123456' : 'team 1234';
    const game = played(format, [
      [{ species: 'Garganacl', gender: 'M', nature: 'Adamant', ability: 'Purifying Salt', item: 'Leftovers',
        moves: ['Salt Cure', 'Iron Defense', 'Protect'], evs: { hp: stat(hp), spd: stat(spd), atk: stat(10) } },
      { species: 'Rillaboom', gender: 'M', ability: 'Grassy Surge', moves: ['Protect', 'Fake Out'], evs: { atk: stat(30) } },
      { species: 'Sinistcha', ability: 'Hospitality', moves: ['Protect'], evs: { hp: stat(30) } }, ...reserve],
      [{ species: 'Serperior', gender: 'F', nature: 'Jolly', ability: 'Contrary',
        moves: ['Sunny Day', 'Giga Drain', 'Protect'], evs: { hp: stat(other), spa: stat(4) } },
      { species: 'Scizor', gender: 'M', ability: 'Technician', moves: ['Protect'], evs: { hp: stat(25) } },
      { species: 'Torkoal', gender: 'F', ability: 'Drought', moves: ['Protect'], evs: { hp: stat(30) } }, ...reserve],
    ], [preview, preview], [['move 1 1, move 2 1', 'move 1, move 1'], ['move 2, move 1', 'move 2 1, move 1'],
      ['move 3, switch 3', 'move 3, move 1']], 0, '1,2,3,' + seed);
    for (const set of game.sets.flat()) set.level = ev ? 100 : 50;
    game.sets[0][0].evs = { hp: stat(1), spd: stat(10), atk: stat(10) };
    Object.assign(game.sets[1][0], { item: 'Big Root', evs: { hp: stat(22), spa: stat(4) }, boxes: { item: 'assumed' } });
    const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening, pause: true });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
