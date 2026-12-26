import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  const { observed } = played('gen3ou', [
    [{ species: 'Gengar', ability: 'Levitate', level: 50, evs: { hp: 1 }, moves: ['Destiny Bond'] },
     { species: 'Skarmory', ability: 'Keen Eye', moves: ['Spikes'] }],
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Protect', 'Pursuit'] },
     { species: 'Celebi', ability: 'Natural Cure', moves: ['Recover'] }],
  ], ['move 1', 'move 1'], [['switch 2', 'move 2']], 0);
  const i = observed.findIndex(l => l.endsWith('|move: Destiny Bond') && l.startsWith('|-activate|'));
  assert(i >= 0);
  const [effect, target, attacker, hint] = observed.slice(i, i + 4);
  assert(target.startsWith('|faint|') && attacker.startsWith('|faint|') && hint.startsWith('|-hint|'));
  assert.deepEqual(inTodaysLines(observed), observed);
  assert.deepEqual(inTodaysLines(observed.toSpliced(i, 4, hint, target, effect, attacker)), observed);
};
