import assert from 'node:assert/strict';

export default async ({ played, readOff, parting }) => {
  const game = played('gen3ou', [
    [{ species: 'Salamence', ability: 'Intimidate', moves: ['Brick Break'], nature: 'Serious', evs: { spe: 252 } }],
    [{ species: 'Rattata', ability: 'Guts', moves: ['Endure'], nature: 'Bold', evs: { def: 252, hp: 252 } }],
  ], ['move 1', 'move 1'], [], 0);
  const sets = readOff(game);
  for (const [i, team] of sets.entries()) Object.assign(team[0], game.sets[i][0], { nature: 'Serious', evs: { spe: 252, hp: 252 } });
  const diff = await parting({ ...game, sets, known: [false, false] });
  assert.equal(diff.actual, '|-activate|p2a: Rattata|move: Endure');
  assert.equal(diff.hit?.actual, '|-damage|p2a: Rattata|0 fnt');
};
