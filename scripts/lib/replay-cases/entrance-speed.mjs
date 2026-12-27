import assert from 'node:assert/strict';

export default async ({ played, searchReplay, bench, spare }) => {
  // The announcement order is decided before Slow Start takes effect.
  // The first to announce can then act last on the same pair of leads.
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Gyarados', ability: 'Intimidate', evs: { spe: 26 }, moves: ['Dragon Dance'] }, spare, ...bench],
    [{ species: 'Regigigas', ability: 'Slow Start', evs: { spe: 32 }, moves: ['Substitute'] }, spare, ...bench],
  ], ['team 1234', 'team 1234'], [['move 1, move 1', 'move 1, move 1']], 0);
  game.sets[1][0].evs = { hp: 1 };
  const { built, work } = await searchReplay({ ...game, known: [true, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
