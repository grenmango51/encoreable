import assert from 'node:assert/strict';
import { unmaskIllusion } from '../protocol.mjs';

export default function ({ played, readOff }) {
  // The disguise and the teammate it copies are both on the field. The
  // public replacement refers to the other slot after they trade places.
  const game = played('gen9doublesou', [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Bitter Malice'], item: 'Life Orb' },
      { species: 'Cresselia', ability: 'Levitate', moves: ['Ally Switch', 'Calm Mind'], item: 'Leftovers' }],
    [{ species: 'Dondozo', ability: 'Unaware', moves: ['Surf', 'Curse'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 2', 'move 2, move 1'], ['move 1 1, move 1', 'move 1, move 1']], 0);
  const { lines } = unmaskIllusion(game.observed);
  assert(game.observed.some(l => l.startsWith('|replace|p1b: Zoroark|')));
  assert(lines.some(l => l.startsWith('|switch|p1a: Zoroark|Zoroark-Hisui')));
  assert(lines.some(l => l.startsWith('|move|p1a: Zoroark|Bitter Malice|')));
  assert(lines.some(l => l.startsWith('|swap|p1b: Cresselia|0|')));
  assert(lines.some(l => l.startsWith('|move|p1b: Zoroark|Bitter Malice|')));
  const [[user, ally]] = readOff(game);
  assert.deepEqual(user.boxes.shownMoves, ['Bitter Malice']);
  assert.deepEqual(ally.boxes.shownMoves, ['Calm Mind', 'Ally Switch']);
  assert.deepEqual([user.item, ally.item], ['Life Orb', 'Leftovers']);
}
