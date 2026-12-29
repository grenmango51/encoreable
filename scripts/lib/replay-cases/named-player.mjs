import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9ou', [
    [{ name: 'A', species: 'Bayleef', ability: 'Overgrow', moves: ['Leech Seed', 'Synthesis'] }],
    [{ species: 'Donphan', ability: 'Sturdy', moves: ['Earthquake'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  const old = observed.map(l => l.startsWith('|move|') || l.includes('|[of] ') ? l.replace(/(\|(?:\[of\] )?)p1a: A$/, '$1p1a: Former') :
    l === '|-resisted|p1a: A' ? l + '|' : l);
  assert(old.includes('|move|p1a: A|Synthesis|p1a: Former'));
  assert.deepEqual(inTodaysLines(old), observed);
  assert.deepEqual(inTodaysLines(observed), observed);
  const unrelated = old.map(l => l.replace('|player|p1|A|', '|player|p1|B|'));
  assert.deepEqual(inTodaysLines(unrelated), unrelated);
  const other = [...old, '|switch|p1a: Former|Gliscor, M|100/100'];
  assert.deepEqual(inTodaysLines(other), other);
};
