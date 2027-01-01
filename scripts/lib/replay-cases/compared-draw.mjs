import assert from 'node:assert/strict';
export default async ({ played, searchReplay }) => {
  // A lower Special Attack still fits the physical hit, but the
  // second hit needs the draw on the very same comparison.
  const game = played('gen9ou', [
    [{ species: 'Slowbro-Galar', ability: 'Regenerator', moves: ['Shell Side Arm'], nature: 'Serious', evs: { hp: 252 } }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Life Dew'], nature: 'Serious', evs: { hp: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0, '1,2,3,7');
  assert.deepEqual(game.observed.filter(l => l.includes('[anim]')).map(l => l.split(' ').at(-1)), ['Physical', 'Special']);
  const user = game.sets[0][0];
  Object.assign(user, { level: 100, ivs: { spa: 0 } });
  const result = await searchReplay({ ...game, known: [false, true], maxTrials: 4 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
