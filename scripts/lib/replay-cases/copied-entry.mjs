import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const pair = [{ species: 'Gardevoir', ability: 'Trace', moves: ['Protect'] },
    { species: 'Arcanine', ability: 'Intimidate', moves: ['Protect'] }];
  for (const [one, two] of [pair, [...pair].reverse()]) {
    const { observed } = played('gen3ou', [
      [{ species: 'Forretress', ability: 'Sturdy', moves: ['Spikes', 'Explosion'] }, one],
      [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Spikes'] }, two],
    ], ['move 1', 'move 1'], [['move 2', 'move 1'], ['switch 2', 'switch 2']], 0);
    const at = observed.findIndex(l => l.includes('|[from] ability: Trace|')) - 6;
    const [a, spikesA, b, spikesB, start, drop, copy] = observed.slice(at, at + 7);
    assert([a, b].every(line => line.startsWith('|switch|')) && drop.startsWith('|-unboost|'));
    const [first, last] = copy.split('|')[2] === b.split('|')[2] ? [spikesB, spikesA] : [spikesA, spikesB];
    const old = observed.toSpliced(at, 7, a, b, first, copy.replace('|Trace|[from]', '|[from]'), last, start, drop);
    assert.deepEqual(inTodaysLines(old), observed);
    assert.deepEqual(inTodaysLines(observed), observed);
  }
};
