import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The guessed item puts the screen setter second. Restoring the
  // duration alone makes it act first on the opening turn.
  const game = played('gen9ou', [
    [{ species: 'Clefable', ability: 'Magic Guard', nature: 'Modest', item: 'Light Clay',
      moves: ['Reflect', 'Calm Mind'], evs: { hp: 252, spa: 252 } }],
    [{ species: 'Gardevoir', ability: 'Synchronize', moves: ['Calm Mind'], evs: { hp: 252, def: 252 } }],
  ], ['team 1', 'team 1'], [1, 2, 2, 2, 2].map(n => ['move ' + n, 'move 1']), 0, '1,2,3,7');
  Object.assign(game.sets[0][0], { nature: 'Timid', item: 'Iron Ball',
    evs: { spa: 252, spe: 252 }, boxes: readOff(game)[0][0].boxes });
  const { built, sets } = await searchReplay({ ...game, known: [false, true], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert.equal(sets[0][0].item, 'Light Clay');
};
