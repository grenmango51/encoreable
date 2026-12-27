import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  for (const move of ['Protect', 'Rain Dance']) {
    const { observed } = played('gen3ou', [
      [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Toxic', 'Wish', move] }],
      [{ species: 'Vaporeon', ability: 'Water Absorb', moves: ['Toxic', 'Wish', 'Protect'] }],
    ], ['move 1', 'move 1'], [['move 2', 'move 2'], ['move 3', 'move 3']], 0);
    const at = observed.findIndex(l => l.includes('|[wisher] '));
    assert(at > 0 && observed[at + 1].includes('|[wisher] '));
    const reversed = observed.toSpliced(at, 2, observed[at + 1], observed[at]);
    const old = lines => ['|t:|1703662927', ...lines];
    assert.deepEqual(inTodaysLines(observed), observed);
    assert.deepEqual(inTodaysLines(reversed), reversed);
    const alone = old(reversed.slice(0, at + 3));
    assert.deepEqual(inTodaysLines(alone), alone);
    assert.deepEqual(inTodaysLines(old(reversed)), old(observed));
  }
};
