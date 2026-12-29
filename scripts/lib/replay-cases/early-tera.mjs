import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9ou', [
    [{ species: 'Dragonite', ability: 'Multiscale', teraType: 'Water', moves: ['Dragon Dance'] },
      { species: 'Mew', ability: 'Synchronize', moves: ['Amnesia'] }],
    [{ species: 'Slowbro', ability: 'Own Tempo', moves: ['Amnesia'] }],
  ], ['team 12', 'team 1'], [['move 1 terastallize', 'move 1'], ['switch 2', 'move 1'], ['switch 2', 'move 1']], 0);
  const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1673202000' : l);
  const old = dated.map(l => l.replace(', tera:Water', ''));
  assert.notDeepEqual(old, dated);
  assert.deepEqual(inTodaysLines(old), dated);
  assert.deepEqual(inTodaysLines(dated), dated);
  const uncertain = old.map(l => l.replace('|poke|p1|Mew|', '|poke|p1|Zoroark, M|'));
  assert.deepEqual(inTodaysLines(uncertain), uncertain);
};
