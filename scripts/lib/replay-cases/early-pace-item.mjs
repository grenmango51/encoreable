import assert from 'node:assert/strict';

export default async ({ played, spare, bench, readOff, searchReplay }) => {
  // Moving before the scarfed partner would leave too little room for
  // the defence that lets Indeedee take Rillaboom's hit.
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Indeedee-F', ability: 'Psychic Surge', nature: 'Timid', evs: { hp: 32, def: 32, spe: 2 }, moves: ['Calm Mind'] }, spare, ...bench],
    [{ species: 'Annihilape', ability: 'Defiant', nature: 'Brave', evs: { atk: 32 }, moves: ['Bulk Up'] },
      { species: 'Rillaboom', ability: 'Overgrow', nature: 'Quiet', evs: { hp: 32 }, moves: ['Protect', 'Wood Hammer'] }, ...bench],
  ], ['team 1234', 'team 1234'], [['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 1, move 2 1']], 0);
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) {
    const { ability, nature, moves } = game.sets[s][i];
    Object.assign(set, { ability, nature, moves });
  }
  sets[1][0].item = 'Choice Scarf';
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 40, pause: true });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
