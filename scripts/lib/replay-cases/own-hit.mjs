import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The target returns at 1%. Its own Attack and Defence must leave
  // it alive on the very same display while preserving the earlier hit.
  const play = (hp, atk, def = 252, seed = 1) => played('gen9ou', [
    [{ species: 'Whimsicott', gender: 'M', level: 1, ability: 'Prankster', moves: ['Endeavor'], ivs: { hp } },
      { species: 'Pachirisu', gender: 'M', ability: 'Volt Absorb', nature: 'Timid', moves: ['Quick Attack'], ivs: { atk }, evs: { spe: 252 } },
      { species: 'Shroodle', gender: 'F', level: 1, ability: 'Prankster', moves: ['Foul Play'] }],
    [{ species: 'Torkoal', gender: 'F', ability: 'Drought', nature: 'Bold', moves: ['Sunny Day'],
      evs: { hp: 252, def }, ivs: { atk: 0 } },
    { species: 'Pelipper', gender: 'F', ability: 'Drizzle', moves: ['Roost'] }],
  ], ['team 123', 'team 12'], [['move 1', 'move 1'], ['switch 2', 'move 1'], ['move 1', 'move 1'],
    ['switch 3', 'switch 2'], ['move 1', 'switch 2']], 0, '1,2,3,' + seed);
  const game = play(31, 31);
  assert.equal(game.observed.filter(l => l === '|-damage|p2a: Torkoal|1/100').length, 2);
  const sets = [game.sets[0], readOff(game)[1]];
  const { built, work } = await searchReplay({ ...game, sets, known: [true, false] }, null, { opening: 8, pause: true });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));

  // The target is known. The first attacker can also have set its
  // remaining HP, even though both preceding displays already fit.
  for (const [second, opening] of [[play(0, 27), 30], [play(0, 30, 224, 3), 22]]) {
    const own = readOff(second)[0];
    own[0] = second.sets[0][0];
    own[1].ivs = { atk: 31 };
    const again = await searchReplay({ ...second, sets: [own, second.sets[1]], known: [false, true] }, null,
      { opening, pause: true });
    assert(again.built.report.complete, JSON.stringify([again.built.report.diffs[0], again.work]));
  }
};
