import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  // Both partners pass an item as soon as the berry is gone.
  const donor = { species: 'Oranguru', ability: 'Symbiosis', moves: ['Protect'], item: 'Leftovers' };
  const { observed } = played('gen9doublesou', [
    [donor, { species: 'Dragapult', ability: 'Clear Body', item: 'Sitrus Berry', moves: ['Dragon Dance'] }],
    [{ species: 'Klefki', ability: 'Prankster', item: 'Sitrus Berry', moves: ['Steel Beam'], evs: { hp: 4, spa: 252 } }, donor],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 2, move 1']], 0);
  const at = observed.findIndex(l => l.endsWith('|[from] steelbeam'));
  assert(observed[at - 1].endsWith('|[of] p1b: Dragapult'));
  assert(observed[at + 3].endsWith('|[of] p2a: Klefki'));
  for (const before of [1, 4]) {
    const old = observed.slice();
    old.splice(at - 3, 0, ...old.splice(at, before));
    assert.deepEqual(inTodaysLines(old), observed);
  }
  assert.deepEqual(inTodaysLines(observed), observed);
};
