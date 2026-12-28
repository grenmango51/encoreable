import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played }) => {
  const { observed } = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Smeargle', level: 40, gender: 'M', ability: 'Own Tempo', item: 'Quick Claw', moves: ['Memento'] },
      { species: 'Magneton', ability: 'Magnet Pull', moves: ['Thunderbolt'] }],
    [{ species: 'Starmie', ability: 'Natural Cure', moves: ['Ice Beam'] }],
  ], ['move 1', 'move 1'], [['switch 2', '']], 0, '2,2,3,4');
  assert(observed.includes('|faint|p1a: Smeargle'));
  assert(!observed.some(line => line.startsWith('|move|p2a:')));
  const dated = ['|t:|1735689600', ...observed.filter(line => !line.startsWith('|t:|'))];
  assert.match(formatWhenPlayed('gen3ou', dated), /\+item:quickclaw/);
};
