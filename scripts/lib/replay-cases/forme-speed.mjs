import assert from '../soft-assert.mjs';

export default async ({ played, searchReplay, bench }) => {
  // Before evolving Lucario must outrun Gyarados. After evolving
  // it must still come after Whimsicott. The lower Speed nature
  // and a neutral one can give the same Speed only before evolving.
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Whimsicott', ability: 'Infiltrator', nature: 'Timid', evs: { spe: 17 }, moves: ['Sunny Day'] },
      { species: 'Gyarados', ability: 'Intimidate', evs: { spe: 9 }, moves: ['Rain Dance'] }, ...bench],
    [{ species: 'Lucario', ability: 'Inner Focus', item: 'Lucarionite Z', nature: 'Quiet', evs: { spe: 15 }, moves: ['Swords Dance'] },
      { species: 'Garchomp', ability: 'Rough Skin', evs: { hp: 32 }, moves: ['Protect', 'Endure'] }, ...bench],
  ], ['team 1234', 'team 1234'], [
    ['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 1 mega, move 2'],
  ], 1);
  delete game.sets[1][0].nature;
  game.sets[1][0].evs = { spe: 32 };
  const { built, work } = await searchReplay({ ...game, known: [true, false], maxTrials: 9 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
