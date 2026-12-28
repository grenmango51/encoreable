import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played }) => {
  // A sleeping choice follows the slower holder. Only the copy's
  // final move shows that the sleeper had no lower priority option.
  const { observed } = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Spore', 'Spikes', 'Transform'], item: 'Quick Claw' }],
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Agility', 'Thunderbolt', 'Hidden Power', 'Rest'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1'], ['move 3', 'move 1'], ['move 2', 'move 3'], ['move 4', 'move 1']], 0, '1,2,3,3');
  const allows = lines => formatWhenPlayed('gen3ou', ['|t:|1746162000', ...lines.filter(l => !l.startsWith('|t:|'))]).includes('+item:quickclaw');
  assert(!allows(observed.slice(0, observed.indexOf('|turn|5'))));
  assert(allows(observed));
};
