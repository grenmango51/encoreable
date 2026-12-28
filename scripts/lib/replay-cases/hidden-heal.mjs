import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played }) => {
  // The transfer fills the holder. The item already healed it on
  // entry, so the two choices on turn three suffice.
  const { observed } = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Crunch'] },
      { species: 'Celebi', ability: 'Natural Cure', moves: ['Leech Seed', 'Calm Mind'], item: 'Leftovers' }],
    [{ species: 'Magneton', ability: 'Magnet Pull', item: 'Quick Claw', moves: ['Metal Sound', 'Thunderbolt'] }],
  ], ['switch 2', 'move 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
  const allows = lines => formatWhenPlayed('gen3ou', ['|t:|1746162000', ...lines.filter(l => !l.startsWith('|t:|'))]).includes('+item:quickclaw');
  assert(observed.includes('|-heal|p1a: Celebi|100/100|[silent]'));
  assert(!allows(observed.slice(0, observed.indexOf('|turn|3'))));
  assert(allows(observed.slice(0, observed.findLastIndex(l => l.includes('item: Leftovers')))));

  // With the holder leading, the same clue only appears later.
  const { observed: later } = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Leech Seed', 'Calm Mind'], item: 'Leftovers' }],
    [{ species: 'Tyranitar', ability: 'Sand Stream', item: 'Quick Claw', moves: ['Leer', 'Thunderbolt'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2']], 0, '1,2,3,9');
  assert(!allows(later.slice(0, later.findIndex(l => l.includes('item: Leftovers')))));
  assert(allows(later));
};
