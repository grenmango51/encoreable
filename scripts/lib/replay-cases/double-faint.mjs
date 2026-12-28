import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played, spare }) => {
  for (const move of ['Destiny Bond', 'Grudge']) {
    const { observed } = played('gen3ou', [
      [{ species: 'Smeargle', ability: 'Own Tempo', moves: [move], evs: { spe: 252 } }, spare],
      [{ species: 'Metagross', ability: 'Clear Body', moves: ['Explosion'] }, spare],
    ], ['move 1', 'move 1'], [], 0);
    assert.deepEqual(observed.slice(-2), ['|faint|p2a: Metagross', '|faint|p1a: Smeargle']);
    const old = move === 'Grudge' ? '|-activate|p2a: Metagross|move: Grudge|Explosion' : '|-activate|p1a: Smeargle|move: Destiny Bond';
    assert.deepEqual(inTodaysLines([...observed, old]), observed);
  }
};
