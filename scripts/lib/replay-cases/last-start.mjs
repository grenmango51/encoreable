import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  const song = (at, reserve = []) => played('gen9doublesou', [
    [{ species: 'Regigigas', ability: 'Slow Start', moves: ['Confuse Ray'] },
      { species: 'Politoed', ability: 'Water Absorb', moves: ['Perish Song', 'Rain Dance'] }, ...reserve],
    [{ species: 'Slowbro', ability: 'Own Tempo', moves: ['Calm Mind'] },
      { species: 'Slowking', ability: 'Own Tempo', moves: ['Calm Mind'] }, ...reserve],
  ], Array(2).fill(reserve.length ? 'team 123' : 'team 12'), Array.from({ length: at + 3 }, (_, i) =>
    ['move 1 1, move ' + (i + 1 === at ? 1 : 2), 'move 1, move 1']), 0)
    .observed.map(l => l.startsWith('|t:|') ? '|t:|1754553600' : l);
  const end = '|-end|p1a: Regigigas|Slow Start', faint = '|faint|p1a: Regigigas';
  for (const today of [song(2), song(2, [{ species: 'Pikachu', ability: 'Static', moves: ['Thunderbolt'] }])]) {
    assert(today.includes(end) && today.includes(faint));
    const old = today.flatMap((l, i) => l === end ? ['|upkeep'] : l === faint ? [l, end + '|[silent]'] :
      i > today.indexOf(end) && l === '|upkeep' ? [] : [l]);
    assert.deepEqual(inTodaysLines(today), today);
    assert.deepEqual(inTodaysLines(old), today);
  }
  const earlier = song(1);
  assert.deepEqual(inTodaysLines(earlier), earlier);
}
