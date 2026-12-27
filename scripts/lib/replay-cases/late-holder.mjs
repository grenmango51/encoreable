import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played, readOff }) {
  for (const channel of [0, 1, 2]) {
    const game = played('gen9ou', [
      [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'], item: 'Mirror Herb' },
        { species: 'Cinccino', ability: 'Skill Link', moves: ['Tail Slap'] }],
      [{ species: 'Skeledirge', ability: 'Unaware', moves: ['Torch Song'] }],
    ], ['team 12', 'team 1'], [['move 1', 'move 1']], channel);
    const today = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1727179637' : l);
    const at = today.findIndex(line => line.startsWith('|replace|'));
    assert(at > 0 && today[at + 2].endsWith('|Mirror Herb'));
    const who = today[at].split('|')[2];
    const old = today.slice();
    old.splice(at, 0, ...old.splice(at + 2, 2).map(l => l.replace(who, 'p1a: Cinccino')));
    const observed = inTodaysLines(old);
    assert.deepEqual(observed, today);
    assert.deepEqual(inTodaysLines(today), today);
    const sets = readOff({ ...game, observed })[0];
    assert.equal(sets[0].item, 'Mirror Herb');
    assert.notEqual(sets[1].boxes.item, 'read');
  }
}
