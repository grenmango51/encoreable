import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  // The older log completed the slower entrant's item before showing
  // the other entrant's hazard damage.
  const game = played('gen9doublesou', [
    [{ species: 'Slowking', ability: 'Regenerator', moves: ['Trick Room', 'Surf'] },
      { species: 'Vulpix', ability: 'Flash Fire', moves: ['Tail Whip'], level: 5 },
      { species: 'Tornadus', ability: 'Prankster', moves: ['Rain Dance'] }],
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Stealth Rock', 'Protect'] },
      { species: 'Charmander', ability: 'Blaze', moves: ['Growl'], level: 5 },
      { species: 'Armarouge', ability: 'Flash Fire', item: 'Room Service', moves: ['Protect'] }],
  ], ['team 123', 'team 123'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 2, move 1'],
    ['pass, switch 3', 'pass, switch 3']], 0);
  const today = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
  const at = today.findIndex(l => l.endsWith('|[from] Stealth Rock'));
  assert(at > 0 && today[at + 1].endsWith('|Room Service') && today[at + 2].startsWith('|-unboost|'));
  const old = today.toSpliced(at, 3, today[at + 1], today[at + 2], today[at]);
  assert.deepEqual(inTodaysLines(today), today);
  assert.deepEqual(inTodaysLines(old), today);
}
