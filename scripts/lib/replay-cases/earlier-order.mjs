import assert from 'node:assert/strict';

export default async ({ played, searchReplay, bench }) => {
  // A Scarf puts the second turn's switches in order, but now
  // Typhlosion moves too early on turn one. Slowing it down must
  // preserve the hit it had already landed after Sneasler moved.
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Sneasler', ability: 'Unburden', nature: 'Jolly', evs: { spe: 22, hp: 32 }, moves: ['Swords Dance'] },
      { species: 'Talonflame', ability: 'Flame Body', nature: 'Jolly', evs: { spe: 9 }, moves: ['Protect'] }, ...bench],
    [{ species: 'Typhlosion', ability: 'Blaze', nature: 'Brave', item: 'Choice Scarf', evs: { spe: 9, spa: 32 }, moves: ['Flamethrower'] },
      { species: 'Garchomp', ability: 'Rough Skin', evs: { hp: 32 }, moves: ['Protect', 'Swords Dance'] }, ...bench],
  ], ['team 1234', 'team 1234'], [
    ['move 1, move 1', 'move 1 +1, move 1'], ['move 1, switch 3', 'switch 3, move 2'],
  ], 1);
  const hidden = game.sets[1][0];
  delete hidden.nature;
  hidden.item = '';
  hidden.boxes = { item: 'assumed' };
  const { built, work } = await searchReplay({ ...game, known: [true, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
