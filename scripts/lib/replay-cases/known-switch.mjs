import assert from 'node:assert/strict';

export default async ({ played, searchReplay, bench, spare }) => {
  // The hidden lead acts after Charizard, but switches out before
  // the other Garchomp. Moving it to either extreme loses one order.
  const lead = spe => ({ species: 'Garchomp', ability: 'Rough Skin', evs: { spe }, moves: ['Protect', 'Swords Dance'] });
  const game = played('gen9championsvgc2026regmd', [
    [lead(9), { ...bench[1], evs: { spe: 15 }, moves: ['Sunny Day', 'Protect'] }, bench[0], ...bench.slice(2), spare],
    [lead(11), { species: 'Primarina', ability: 'Liquid Voice', evs: { hp: 32 }, moves: ['Protect', 'Calm Mind'] }, ...bench],
  ], ['team 1234', 'team 1234'], [
    ['move 1, move 1', 'move 2, move 2'], ['switch 3, move 2', 'switch 3, move 1'],
  ], 1);
  const { built, work } = await searchReplay({ ...game, known: [true, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
