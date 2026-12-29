import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  // A second attempt at trapping the last foe fails for the same
  // reason in both versions, even after the trapper's ally switches.
  const slow = species => ({ species, ability: 'Regenerator', moves: ['Amnesia'] });
  const { observed } = played('gen9doublesou', [
    [{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Block'] }, slow('Slowbro'), slow('Slowking')],
    [slow('Slowpoke'), { species: 'Tatsugiri', ability: 'Storm Drain', moves: ['Memento'] }],
  ], ['team 123', 'team 12'], [['move 1 1, move 1', 'move 1, move 1 2'], ['move 1 1, switch 3', 'move 1, pass']], 0);
  assert(observed.includes('|-activate|p2a: Slowpoke|trapped'));
  assert(observed.includes('|move|p1a: Snorlax|Block||[still]'));
  const old = observed.map(l => l.startsWith('|t:|') ? '|t:|1720000000' : l);
  assert.deepEqual(inTodaysLines(old), old);
  assert.deepEqual(inTodaysLines(observed), observed);
};
