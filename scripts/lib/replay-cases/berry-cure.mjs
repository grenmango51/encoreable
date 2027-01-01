import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  // Before 7bb2fd186 the copy was announced as soon as the boost
  // appeared. Today the target finishes eating and recovering first.
  for (const item of ['Lum Berry', 'Persim Berry']) {
    const { observed } = played('gen9ou', [
      [{ species: 'Entei', item: 'Mirror Herb', ability: 'Pressure', moves: ['Swagger'] }],
      [{ species: 'Kingambit', item, ability: 'Defiant', moves: ['Swords Dance'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,7');
    const today = observed.map(l => l.startsWith('|t:|') ? '|t:|1720000000' : l);
    const copy = today.indexOf('|-enditem|p1a: Entei|Mirror Herb');
    assert(copy > 3 && today[copy - 1] === '|-end|p2a: Kingambit|confusion');
    const old = today.slice();
    old.splice(copy - 3, 0, ...old.splice(copy, 2));
    assert.deepEqual(inTodaysLines(old), today);
    assert.deepEqual(inTodaysLines(today), today);
    assert.deepEqual(inTodaysLines(observed), observed);
  }
}
