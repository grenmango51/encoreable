import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Both losses have to agree under one attack spread. A later heal
  // on the second target can distinguish its possible maxima.
  for (const [format, seed, hp, other, item] of [
    ['gen9championsvgc2026regmd', 610, 26, 2, 'Leftovers'],
    ['gen9championsdoublesou', 615, 27, 23, ''],
    ['gen9doublesou', 615, 216, 184, ''],
  ]) {
    const ev = format === 'gen9doublesou', stat = n => ev ? n * 8 : n;
    const bench = ['Venusaur Overgrow', 'Charizard Blaze', 'Garchomp Rough Skin', 'Arbok Intimidate']
      .map(text => text.split(/ (.*)/)).map(([species, ability]) => ({ species, ability, evs: { hp: stat(20) }, moves: ['Protect'] }));
    const preview = format.includes('vgc') ? 'team 1234' : 'team 123456';
    const game = played(format, [
      [{ species: 'Primarina', ability: 'Liquid Voice', moves: ['Hyper Voice'], evs: { hp: stat(22), spa: stat(25) } },
        { species: 'Scizor', ability: 'Technician', moves: ['Protect'], evs: { hp: stat(25) } }, ...bench],
      [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Tailwind'], evs: { hp, spd: stat(6) } },
        { species: 'Gholdengo', ability: 'Good as Gold', item, moves: ['Nasty Plot'], evs: { hp: other, spd: stat(7) } }, ...bench],
    ], [preview, preview], [['move 1, move 1', 'move 1, move 1']], 0, '1,2,3,' + seed);
    assert.equal(game.observed.filter(line => line.startsWith('|-damage|p2')).length, 2);
    for (const set of game.sets.flat()) set.level = ev ? 100 : 50;
    const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 5 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
