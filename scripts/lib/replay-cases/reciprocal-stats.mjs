import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The same hit reads a different investment only between the two swaps.
  const game = played('gen9nationaldex', [
    [{ species: 'Tauros', ability: 'Intimidate', moves: ['Tackle'] }],
    [{ species: 'Shuckle', ability: 'Sturdy', moves: ['Power Trick'] }],
  ], ['team 1', 'team 1'], Array(3).fill(['move 1', 'move 1']), 0);
  const turns = splitTurns(battleLines(game.observed));
  const slots = game.sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
  const { hits } = await readHits({ built: game }, slots, turns, 0, { turn: 4, index: 0 });
  assert.deepEqual(hits.map(h => h.against.stat), ['def', 'atk', 'def']);
  assert(hits.every(h => h.against.slot === slots[1]));
};
