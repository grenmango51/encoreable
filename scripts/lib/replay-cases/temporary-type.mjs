import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The target has different types when the same attack hits it twice.
  const game = played('gen9nationaldex', [
    [{ species: 'Regice', ability: 'Clear Body', moves: ['Ice Beam', 'Hidden Power Ground'] }],
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['Roost', 'Hone Claws'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 2'], ['move 2', 'move 1'], ['move 2', 'move 2']], 0);
  assert(game.observed.includes('|-supereffective|p2a: Corviknight'));
  assert(game.observed.includes('|-immune|p2a: Corviknight'));
  const [user] = readOff(game)[0];
  Object.assign(user, { nature: 'Serious', moves: ['Ice Beam', 'Hidden Power Fire'] });
  const result = await searchReplay({ ...game, sets: [[user], game.sets[1]], known: [false, true], maxTrials: 40 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
