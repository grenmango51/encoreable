import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Salamence', ability: 'Intimidate', moves: ['Brick Break'], nature: 'Serious', evs: { spe: 252 } }],
    [{ species: 'Rattata', ability: 'Guts', moves: ['Endure'], nature: 'Bold', evs: { def: 252, hp: 252 } }],
  ], ['move 1', 'move 1'], [], 0);
  const sets = readOff(game);
  for (const [i, team] of sets.entries()) Object.assign(team[0], game.sets[i][0], { nature: 'Serious', evs: { spe: 252, hp: 252 } });
  const result = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 1 });
  const [diff] = result.built.report.diffs;
  assert.equal(diff.actual, '|-activate|p2a: Rattata|move: Endure');
  assert.equal(diff.hit?.actual, '|-damage|p2a: Rattata|0 fnt');
};
