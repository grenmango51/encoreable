import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Hidden Power Ice'], nature: 'Timid',
      evs: { hp: 4, spa: 120, spd: 36, spe: 252 }, ivs: { hp: 31, atk: 3, def: 31, spa: 31, spd: 29, spe: 28 } }],
    [{ species: 'Venusaur', ability: 'Overgrow', nature: 'Lax', moves: ['Curse'],
      evs: { hp: 60, atk: 4, def: 192, spd: 32, spe: 4 } }],
  ], ['move 1', 'move 1'], [['move 1', 'move 1']], 0);
  const [user] = readOff(game)[0];
  Object.assign(user, { nature: 'Timid', moves: ['Hidden Power Flying'],
    evs: { hp: 4, atk: 0, def: 0, spa: 124, spd: 32, spe: 252 },
    ivs: { hp: 31, atk: 2, def: 31, spa: 30, spd: 30, spe: 30 } });
  const result = await searchReplay({ ...game, sets: [[user], game.sets[1]], known: [false, true], maxTrials: 12 });
  assert(result.built.report.complete);
};
