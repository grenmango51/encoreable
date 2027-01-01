import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Corviknight', ability: 'Pressure', item: 'Iron Ball', moves: ['Hone Claws'] }],
    [{ species: 'Espeon', ability: 'Synchronize', moves: ['Psychic Terrain', 'Quick Attack'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0);
  assert(game.observed.includes('|-activate|p1a: Corviknight|move: Psychic Terrain'));
  const sets = readOff(game);
  sets[0][0].item = '';
  const result = await searchReplay({ ...game, sets: [sets[0], game.sets[1]], known: [false, true], maxTrials: 5 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
