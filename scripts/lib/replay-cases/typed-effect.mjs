import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Venusaur', ability: 'Overgrow', nature: 'Timid', moves: ['Giga Drain', 'Hidden Power Ice'],
      evs: { hp: 252, def: 6, spe: 252 }, ivs: { atk: 30, def: 30 } }],
    [{ species: 'Salamence', ability: 'Intimidate', nature: 'Hardy', moves: ['Wish'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 0);
  const [user] = readOff(game)[0];
  Object.assign(user, { nature: 'Timid', moves: ['Giga Drain', 'Hidden Power Dragon'],
    evs: { hp: 252, atk: 0, def: 6, spa: 0, spd: 0, spe: 252 }, ivs: { atk: 30 } });
  const result = await searchReplay({ ...game, sets: [[user], game.sets[1]], known: [false, true], maxTrials: 3 });
  assert(result.built.report.complete);
};
