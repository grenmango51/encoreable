import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  const song = at => played('gen9doublesou', [
    [{ species: 'Regigigas', ability: 'Slow Start', moves: ['Confuse Ray'] },
      { species: 'Politoed', ability: 'Water Absorb', moves: ['Perish Song', 'Rain Dance'] }],
    [{ species: 'Slowbro', ability: 'Own Tempo', moves: ['Calm Mind'] },
      { species: 'Slowking', ability: 'Own Tempo', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], Array.from({ length: at + 3 }, (_, i) =>
    ['move 1 1, move ' + (i + 1 === at ? 1 : 2), 'move 1, move 1']), 0)
    .observed.map(l => l.startsWith('|t:|') ? '|t:|1754553600' : l);
  const today = song(2);
  const end = '|-end|p1a: Regigigas|Slow Start', faint = '|faint|p1a: Regigigas';
  assert(today.includes(end) && today.includes(faint));
  const old = today.flatMap(l => l === end ? [] : l === faint ? [l, end + '|[silent]'] : [l]);
  assert.deepEqual(inTodaysLines(today), today);
  const earlier = song(1);
  assert.deepEqual(inTodaysLines(earlier), earlier);
  assert.deepEqual(inTodaysLines(old), today);
}
