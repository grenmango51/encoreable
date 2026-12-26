import assert from 'node:assert/strict';

export default async ({ played, searchReplay, bench }) => {
  // Garchomp has to move after Talonflame but before Sneasler.
  // Unburden makes that impossible here and Pressure would have
  // announced itself. The third ability can keep both orders.
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Indeedee-F', ability: 'Psychic Surge', evs: { hp: 32 }, moves: ['Protect', 'Calm Mind'] },
      { species: 'Talonflame', ability: 'Flame Body', nature: 'Jolly', evs: { spe: 32 }, moves: ['Protect', 'Swords Dance'] }, ...bench],
    [{ species: 'Sneasler', ability: 'Poison Touch', nature: 'Brave', item: 'Psychic Seed', evs: { hp: 32 }, moves: ['Swords Dance', 'Protect'] },
      { species: 'Garchomp', ability: 'Rough Skin', nature: 'Brave', item: 'Choice Scarf', evs: { hp: 32 }, moves: ['Swords Dance'] }, ...bench],
  ], ['team 1234', 'team 1234'], [
    ['move 1, move 1', 'move 1, move 1'], ['move 2, move 2', 'move 2, move 1'],
  ], 1);
  const [user, ally] = game.sets[1];
  user.ability = 'Unburden';
  user.boxes = { ability: 'assumed' };
  delete ally.nature;
  ally.evs.spe = 32;
  const { built, work } = await searchReplay({ ...game, known: [true, false], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
