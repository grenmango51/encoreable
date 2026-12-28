import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Raikou', ability: 'Pressure', nature: 'Modest', moves: ['Hidden Power Ice'],
      evs: { spe: 252 }, ivs: { atk: 30, def: 30, spa: 3 } }],
    [{ species: 'Dragonite', ability: 'Inner Focus', nature: 'Lax', moves: ['Dragon Dance'],
      evs: { hp: 120, atk: 252 }, ivs: { spd: 20 } }],
  ], ['move 1', 'move 1'], [], 0);
  const [user] = readOff(game)[0];
  Object.assign(user, { nature: 'Modest', moves: ['Hidden Power Dragon'] });
  const result = await searchReplay({ ...game, sets: [[user], game.sets[1]], known: [false, true], maxTrials: 3 });
  assert(result.built.report.complete);
};
