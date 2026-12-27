import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played }) => {
  // Before the ban, the slower holder can go first through the
  // end of the turn, then switch out second on the next turn.
  const game = (seed, announce = false) => played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Venusaur', gender: 'M', item: 'Leftovers', ability: 'Overgrow', moves: ['Leech Seed'] },
      announce ? { species: 'Salamence', gender: 'M', ability: 'Intimidate', moves: ['Dragon Claw'] } :
      { species: 'Tyranitar', gender: 'M', ability: 'Sand Stream', moves: ['Rock Slide'] }],
    [{ species: 'Magneton', item: 'Quick Claw', ability: 'Magnet Pull', moves: ['Thunderbolt'], evs: { spe: 4 } },
      { species: 'Skarmory', gender: 'F', ability: 'Keen Eye', moves: ['Spikes'] }],
  ], ['move 1', 'move 1'], [['switch 2', 'switch 2']], 0, seed).observed;
  const allowed = (lines, day = '2026-06-01') => formatWhenPlayed('gen3ou',
    [`|t:|${Date.parse(day) / 1000}`, ...lines.filter(line => !line.startsWith('|t:|'))]).includes('+item:quickclaw');
  const log = game('2,2,3,4');
  assert(!allowed(log.slice(0, log.indexOf('|turn|2'))));
  assert(allowed(log));
  assert(allowed(game('2,2,3,4', true)));
  assert(!allowed(log, '2026-06-20'));
  assert(!allowed(game('1,2,3,4')));
};
