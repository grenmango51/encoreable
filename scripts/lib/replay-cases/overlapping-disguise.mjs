import assert from 'node:assert/strict';

export default function ({ played, readOff }) {
  // Both appear as Toxapex. The one in the second slot shows a move
  // only it can use. The first one's identity stays hidden.
  const game = played('gen9doublesou', [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Protect'], item: 'Air Balloon' },
      { species: 'Toxapex', ability: 'Regenerator', moves: ['Baneful Bunker'] }],
    [{ species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|move|p1a: Toxapex|Protect|p1a: Toxapex'));
  const [[user, ally]] = readOff(game);
  assert.deepEqual(ally.boxes.shownMoves, ['Baneful Bunker']);
  assert(user.moves.includes('Protect'));
  assert.notEqual(ally.boxes.item, 'read');
}
