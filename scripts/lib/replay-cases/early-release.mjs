import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played, spare }) => {
  for (const item of ['', 'Leftovers']) {
    const { observed } = played('gen3ou', [
      [{ species: 'Dragonite', ability: 'Inner Focus', moves: ['Wrap'] }, spare],
      [{ species: 'Regice', ability: 'Clear Body', moves: ['Ice Beam'], item }],
    ], ['move 1', 'move 1'], [['switch 2', '']], 0);
    const end = '|-end|p2a: Regice|Wrap|[partiallytrapped]|[silent]';
    assert(observed.includes(end) && observed.includes('|faint|p1a: Dragonite'));
    const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1700000000' : l);
    assert.deepEqual(inTodaysLines(dated), dated);
    assert.deepEqual(inTodaysLines(dated.filter(l => l !== end)), dated);
  }
};
