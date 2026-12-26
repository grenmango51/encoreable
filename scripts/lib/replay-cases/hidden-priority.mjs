import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played }) => {
  const race = (move, foe, lead = { species: 'Octillery', ability: 'Suction Cups' }) => {
    const { observed } = played('gen3ou@@@+item:quickclaw', [
      [{ ...lead, moves: [move], item: 'Quick Claw', nature: 'Modest', evs: { spa: 252 } }],
      [{ ...foe, moves: ['Substitute'], evs: { atk: 4 } }],
    ], ['move 1', 'move 1'], [], 0, '5,2,3,4');
    assert(observed.some(l => /^\|(?:faint|cant)\|p2a/.test(l)));
    return formatWhenPlayed('gen3ou', [`|t:|${Date.parse('2026-06-01') / 1000}`,
      ...observed.filter(l => !l.startsWith('|t:|'))]).includes('+item:quickclaw');
  };
  // No move shown. For the first two, even the slowest legal choice
  // would have gone first. The last could have chosen Roar.
  const ninja = { species: 'Ninjask', ability: 'Speed Boost' };
  assert(race('Ice Beam', ninja));
  assert(race('Headbutt', ninja, { species: 'Dunsparce', ability: 'Serene Grace' }));
  assert(!race('Surf', { species: 'Aerodactyl', ability: 'Rock Head' }));
};
