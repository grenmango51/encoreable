import assert from 'node:assert/strict';

export default async ({ played, bench, readOff, searchReplay }) => {
  // Moving Volcarona ahead of Tyranitar can also mean slowing
  // Rillaboom down. Its item matters to the hit after the change of order.
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', item: 'Miracle Seed', nature: 'Brave', evs: { hp: 32, atk: 32 }, moves: ['Fake Out', 'Wood Hammer'] },
      { species: 'Latios', ability: 'Levitate', nature: 'Timid', evs: { spe: 32 }, moves: ['Tailwind'] },
      { species: 'Tyranitar', ability: 'Sand Stream', nature: 'Brave', evs: { hp: 32 }, moves: ['Rock Slide'] }, ...bench.slice(0, 3)],
    [{ species: 'Annihilape', ability: 'Defiant', nature: 'Adamant', evs: { atk: 32, spe: 32 }, moves: ['Shadow Claw', 'Storm Throw'] },
      { species: 'Volcarona', ability: 'Flame Body', item: 'Choice Scarf', nature: 'Timid', evs: { hp: 12, spe: 32 }, moves: ['String Shot'] }, ...bench],
  ], ['team 1234', 'team 1234'], [
    ['move 1 2, move 1', 'move 1 2, move 1'], ['switch 3', ''], ['move 2 1, move 1', 'move 2 2, move 1'],
  ], 0, '1,2,3,4');
  assert(game.observed.includes('|faint|p1b: Tyranitar'));
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) Object.assign(set, game.sets[s][i]);
  sets[1][1].item = '';
  Object.assign(sets[0][2], { nature: 'Jolly', evs: { spe: 32 } });
  const result = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 30, pause: true });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs));
};
