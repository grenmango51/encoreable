import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played, spare }) => {
  const { observed } = played('gen3ou', [
    [{ species: 'Breloom', ability: 'Effect Spore', moves: ['Spore'] }],
    [{ species: 'Snorlax', ability: 'Immunity', moves: ['Rest'] }, spare],
  ], ['move 1', 'move 1'], [['move 1', 'switch 2']], 0);
  const old = observed.filter(l => !l.startsWith('|-hint|Sleep Clause Mod '));
  assert.equal(old.length, observed.length - 1);
  assert.deepEqual(inTodaysLines(observed), observed);
  assert.deepEqual(inTodaysLines(old), observed);
  const accented = observed.map(l => l.replace("opponent's Pokemon", "opponent's Pokémon"));
  assert.deepEqual(inTodaysLines(accented), accented);
};
