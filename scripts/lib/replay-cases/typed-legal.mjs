import assert from 'node:assert/strict';

export default async ({ played, readOff }) => {
  // Both Fighting and Fire fit the line, but the validator requires
  // three perfect IVs. The type is a guess, even after it passes.
  const game = played('gen9nationaldex', [
    [{ species: 'Silvally-Flying', ability: 'RKS System', item: 'Flying Memory', moves: ['Hidden Power Fire'] }],
    [{ species: 'Ferrothorn', ability: 'Iron Barbs', moves: ['Spikes'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.some(l => l.includes('|-supereffective|p2a: Ferrothorn')));
  const [[user]] = readOff(game);
  assert.equal(user.moves[0], 'Hidden Power Fire');
  assert.deepEqual(user.boxes.shownMoves, ['Hidden Power']);
};
