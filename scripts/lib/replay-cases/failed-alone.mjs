import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

// The same failure can be printed for a move chosen directly or
// called by another move. The latter also names what called it.
export default async ({ played }) => {
  const { observed } = played('gen9nationaldex', [
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Ally Switch'] }],
    [{ species: 'Riolu', ability: 'Prankster', moves: ['Copycat'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const dated = observed.map(line => line.startsWith('|t:|') ? '|t:|1703980800' : line);
  const old = dated.map(line => line.startsWith('|-fail|') ? line.replace(/\|move: Ally Switch$/, '') : line);
  assert.equal(old.filter((line, i) => line !== dated[i]).length, 2);
  assert.deepEqual(inTodaysLines(old), inTodaysLines(dated));
  assert.deepEqual(inTodaysLines(observed), observed);
};
