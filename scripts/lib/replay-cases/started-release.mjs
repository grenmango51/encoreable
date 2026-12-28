import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played, spare }) => {
  for (const action of ['switch 2', 'move 1']) {
    const { observed } = played('gen3ou', [
      [{ species: 'Dragonite', ability: 'Inner Focus', moves: ['Wrap'] }, spare],
      [{ species: 'Regice', ability: 'Clear Body', moves: ['Amnesia', 'Substitute'] }],
    ], ['move 1', 'move 1'], [[action, 'move 2']], 0);
    const end = '|-end|p2a: Regice|Wrap|[partiallytrapped]|[silent]';
    assert.equal(observed[observed.indexOf('|-start|p2a: Regice|Substitute') + 1], end);
    for (const time of [1700000000, 1762622757]) {
      const dated = observed.map(l => l.startsWith('|t:|') ? `|t:|${time}` : l);
      assert.deepEqual(inTodaysLines(dated), dated);
      assert.deepEqual(inTodaysLines(dated.filter(l => l !== end)), dated);
    }
  }
};
