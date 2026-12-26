import assert from '../soft-assert.mjs';

export default async ({ played, searchReplay, bench }) => {
  // The berry the trial guessed hides a second disagreement on the
  // same line: without it Lucario must still act before Blaziken.
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Timid', evs: { spe: 32 }, moves: ['Earth Power', 'Protect'] },
      { species: 'Blaziken', ability: 'Blaze', evs: { spe: 32 }, moves: ['Swords Dance'] }, ...bench],
    [{ species: 'Lucario', ability: 'Inner Focus', nature: 'Adamant', evs: { hp: 32, spe: 32 }, moves: ['Swords Dance', 'Protect'] },
      { species: 'Incineroar', ability: 'Blaze', evs: { hp: 32 }, moves: ['Swords Dance'] }, ...bench],
  ], ['team 1234', 'team 1234'], [['move 1 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 2, move 1']], 1);
  const [user] = game.sets[1];
  user.item = 'Sitrus Berry';
  user.boxes = { item: 'assumed' };
  const { built, work } = await searchReplay({ ...game, battleDate: '2026-12-19', known: [true, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
