import assert from 'node:assert/strict';

export default function ({ played, readOff }) {
  // Both opponents started the same effect. Either could know the
  // refused move. Only one of the original sets actually has it.
  const game = played('gen9doublesou', [
    [{ species: 'Farigiraf', ability: 'Armor Tail', moves: ['Imprison', 'Trick Room'] },
      { species: 'Gardevoir', ability: 'Synchronize', moves: ['Imprison'] }],
    [{ species: 'Hatterene', ability: 'Magic Bounce', moves: ['Trick Room'] },
      { species: 'Clefable', ability: 'Magic Guard', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|cant|p2a: Hatterene|move: Imprison|Trick Room'));
  for (const set of readOff(game)[0]) {
    assert.deepEqual(set.boxes.shownMoves, ['Imprison']);
    assert.deepEqual(set.boxes.assumedMoves, ['Trick Room']);
  }
}
