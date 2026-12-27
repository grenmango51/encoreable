import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The target has deliberately trained one defence and lowered the
  // other. Changing either in isolation still gives the wrong animation.
  const game = played('gen9ou', [
    [{ species: 'Slowbro-Galar', ability: 'Regenerator', moves: ['Shell Side Arm'], nature: 'Modest', evs: { spa: 252 } }],
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Rain Dance'], nature: 'Serious', evs: { hp: 252, spd: 252 }, ivs: { def: 0 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  assert(game.observed.some(l => l.endsWith('|[anim] Shell Side Arm Physical')));
  const sets = [game.sets[0], readOff(game)[1]];
  Object.assign(sets[1][0], { ability: 'Synchronize', item: '', nature: 'Serious',
    moves: game.sets[1][0].moves, evs: { ...game.sets[1][0].evs, spd: 0, def: 252 }, ivs: { spd: 0 } });
  const result = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 16 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
