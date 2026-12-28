import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played }) => {
  const { observed } = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Gengar', gender: 'M', ability: 'Levitate', moves: ['Taunt'] },
      { species: 'Jolteon', gender: 'M', ability: 'Volt Absorb', item: 'Leftovers', moves: ['Thunderbolt'] }],
    [{ species: 'Snorlax', gender: 'M', ability: 'Thick Fat', item: 'Quick Claw', moves: ['Tackle'] }],
  ], ['move 1', 'move 1'], [['switch 2', 'move 1'], ['move 1', 'move 1']], 0);
  const old = observed.map(l => l.startsWith('|t:|') ? '|t:|1700000000' : l);
  const i = old.indexOf('|-end|p2a: Snorlax|move: Taunt|[silent]');
  assert(i > 0 && old[i + 1].startsWith('|-heal|p1a: Jolteon'));
  assert(!formatWhenPlayed('gen3ou', old.toSpliced(i, 1)).includes('+item:quickclaw'));
  assert(formatWhenPlayed('gen3ou', old).includes('+item:quickclaw'));
  assert(!formatWhenPlayed('gen3ou', observed.filter(l => !l.startsWith('|t:|'))).includes('+item:quickclaw'));
};
