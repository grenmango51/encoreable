import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const team = spe => [
    { species: 'Tyranitar', ability: 'Sand Stream', moves: ['Protect'] },
    { species: 'Umbreon', ability: 'Synchronize', moves: ['Toxic', 'Wish', 'Protect'], item: 'Leftovers', evs: { hp: 252, spe } },
  ];
  const { observed } = played('gen3ou', [team(252), team(0)], ['switch 2', 'switch 2'],
    [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 3', 'move 3']], 0);
  const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1700000000' : l);
  const at = dated.findIndex(line => line.includes('[wisher]'));
  assert(at > 0 && dated[at + 1].includes('[wisher]'));
  const old = dated.slice();
  old.splice(at, 2, dated[at + 1], dated[at]);
  assert.deepEqual(inTodaysLines(old), dated);
  assert.deepEqual(inTodaysLines(observed), observed);
};
