import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Drednaw', ability: 'Shell Armor', moves: ['Jaw Lock'], nature: 'Timid', ivs: { atk: 0 } }],
    [{ species: 'Skeledirge', ability: 'Unaware', moves: ['Slack Off'], nature: 'Bold',
      evs: { hp: 252, def: 252 }, teraType: 'Grass' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1 terastallize']], 0);
  const today = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1727308800' : l);
  const first = today.findIndex(l => l.startsWith('|-damage|p2a: Skeledirge|'));
  const paired = today.indexOf('|-activate|p1a: Drednaw|trapped');
  assert(first > 0 && paired > today.indexOf('|-terastallize|p2a: Skeledirge|Grass'));
  assert.equal(today[paired + 1], '|-activate|p2a: Skeledirge|trapped');
  // The old first hit trapped the user only. The middle hit was silent.
  const old = today.toSpliced(paired, 1).toSpliced(first + 1, 0, today[paired]);
  assert.deepEqual(inTodaysLines(today), today);
  assert.deepEqual(inTodaysLines(old), today);
  const withoutChange = old.filter(l => !l.startsWith('|-terastallize|'));
  assert(!inTodaysLines(withoutChange).includes(today[paired]));
};
