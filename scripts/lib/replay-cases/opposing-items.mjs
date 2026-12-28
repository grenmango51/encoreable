import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay, spare, bench }) => {
  // The guessed Iron Ball explains why the holder moves second
  // under Tailwind. It needs a Vest to take the hit, so the other
  // side must change items to keep the order.
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Talonflame', ability: 'Gale Wings', evs: { spe: 32 }, moves: ['Tailwind'] },
      { species: 'Rillaboom', ability: 'Grassy Surge', item: 'Assault Vest', nature: 'Brave', evs: { hp: 32, atk: 1, spd: 32 }, moves: ['High Horsepower'] }, ...bench],
    [{ species: 'Regidrago', ability: "Dragon's Maw", item: 'Choice Scarf', nature: 'Hasty', evs: { spa: 0, spe: 32 }, moves: ['Dragon Energy'] }, spare, ...bench],
  ], ['team 1234', 'team 1234'], [['move 1, move 1 1', 'move 1, move 1']], 0);
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) {
    const { moves, ability, nature } = game.sets[s][i];
    Object.assign(set, { moves, ability, nature });
  }
  sets[0][1].item = 'Iron Ball';
  sets[1][0].item = '';
  const result = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 45, pause: true });
  assert(result.built.report.complete, JSON.stringify([result.built.report.diffs, result.work.rebuilds]));
};
