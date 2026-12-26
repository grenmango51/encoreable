import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen3ou', [
    [{ species: 'Flygon', ability: 'Levitate', moves: ['Sunny Day', 'Earthquake'] }],
    [{ species: 'Glalie', level: 42, ability: 'Inner Focus', moves: ['Spikes'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 0);
  assert(observed.includes('|win|A') && observed.includes('|-sidestart|p1: A|Spikes'));
  const literal = observed.map(l => l.replace(/(player\|p1\||win\||p1: )A(?=\||$)/, (_, head) => head + 'A$$B'));
  assert.deepEqual(inTodaysLines(literal), literal);
  const names = ['|player|p1|newplayer|', '|player|p1|', '|player|p1|New Player|'];
  const renamed = observed.flatMap(line => line === '|turn|1' ? [line, ...names] : line);
  assert.deepEqual(inTodaysLines(renamed.map(l => l === '|win|A' ? '|win|newplayer' : l.replace('p1: A|', 'p1: newplayer|'))), renamed);
  const ambiguous = renamed.map(l => l.startsWith('|player|p2|') ? '|player|p2|New-Player|' :
    l === '|win|A' ? '|win|newplayer' : l);
  assert.deepEqual(inTodaysLines(ambiguous), ambiguous);
};
