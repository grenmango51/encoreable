import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

// A stat change reversed by Contrary still belongs with the item
// consumed on entry. Even a dated log can already be in today's order.
export default function ({ played }) {
  for (const [item, change] of [['Room Service', '-boost'], ['Psychic Seed', '-unboost']]) {
    const game = played('gen9ou', [
      [{ species: 'Slowking', ability: 'Regenerator', moves: ['Trick Room'] },
        { species: 'Serperior', ability: 'Contrary', item, moves: ['Leaf Storm'] }],
      [{ species: 'Indeedee', ability: 'Psychic Surge', moves: ['Calm Mind'] }],
    ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 1']], 0);
    const today = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1703775413' : l);
    const at = today.findIndex(l => l.startsWith('|-enditem|') && l.endsWith('|' + item));
    assert(at > 0 && today[at + 1].startsWith('|' + change + '|'));
    assert.deepEqual(inTodaysLines(today), today);
  }
}
