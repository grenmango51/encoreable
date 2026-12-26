import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  const { observed } = played('gen9nationaldex', [
    [{ species: 'Scizor', ability: 'Technician', moves: ['Focus Energy', 'Swords Dance'] }],
    [{ species: 'Sableye', ability: 'Keen Eye', moves: ['Psych Up'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|1717000000' : l);
  const second = lines.findLastIndex(l => l.startsWith('|-copyboost|'));
  assert(lines[second - 1].endsWith('|[silent]'));
  const old = lines.toSpliced(second - 1, 1);
  assert.deepEqual(inTodaysLines(lines), lines);
  assert.deepEqual(inTodaysLines(old), lines);
  // A new stay does not carry the first copy forward.
  const entrance = lines.find(l => l.startsWith('|switch|p1a: '));
  const returned = old.toSpliced(second - 2, 0, entrance);
  assert.deepEqual(inTodaysLines(returned), returned);
};
