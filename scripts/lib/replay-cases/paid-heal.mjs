import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9nationaldex', [
    [{ species: 'Lucario', ability: 'Inner Focus', moves: ['Steel Beam'], evs: { spa: 252 } }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] },
      { species: 'Magnemite', ability: 'Sturdy', level: 1, item: 'Berry Juice', moves: ['Confuse Ray'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2']], 0);
  const at = observed.findIndex(l => l.endsWith('|0 fnt|[from] steelbeam'));
  assert.equal(observed[at - 2], '|-enditem|p2a: Magnemite|Berry Juice');
  assert.equal(observed[at + 1], '|faint|p1a: Lucario');
  const old = observed.slice();
  old.splice(at - 2, 0, ...old.splice(at, 2));
  assert.deepEqual(inTodaysLines(old), observed);
  assert.deepEqual(inTodaysLines(observed), observed);
};
