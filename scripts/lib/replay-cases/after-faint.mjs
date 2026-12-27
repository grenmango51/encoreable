import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9doublesou', [
    [{ species: 'Bronzong', ability: 'Levitate', moves: ['Steel Beam'], evs: { spa: 252 } },
      { species: 'Amoonguss', ability: 'Regenerator', moves: ['Growth'] }],
    [{ species: 'Weezing-Galar', level: 25, ability: 'Neutralizing Gas', moves: ['Haze'] },
      { species: 'Orthworm', ability: 'Earth Eater', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  const at = observed.indexOf('|faint|p2a: Weezing');
  assert.equal(observed[at + 1], '|-end|p2a: Weezing|ability: Neutralizing Gas');
  assert(observed[at + 2].endsWith('|[from] steelbeam'));
  const earlier = observed.toSpliced(at + 2, 1).toSpliced(at, 0, observed[at + 2]);
  assert.deepEqual(inTodaysLines(earlier), observed);
  assert.deepEqual(inTodaysLines(observed), observed);
};
