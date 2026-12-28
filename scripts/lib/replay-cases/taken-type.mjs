import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen3ou', [
    [{ species: 'Hariyama', ability: 'Guts', moves: ['Knock Off'] }],
    [{ species: 'Kecleon', ability: 'Color Change', item: 'Leftovers', moves: ['Toxic'] }],
  ], ['move 1', 'move 1'], [], 0);
  const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1700000000' : l);
  const at = dated.findIndex(line => line.startsWith('|-enditem|'));
  const change = dated.findIndex(line => line.includes('|typechange|'));
  assert(at >= 0 && change > at, JSON.stringify(dated.slice(-12)));
  const old = dated.slice();
  old.splice(at, 0, ...old.splice(change, 1));
  assert.deepEqual(inTodaysLines(old), dated);
};
