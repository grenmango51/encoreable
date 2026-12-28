import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played }) => {
  // The transfer goes first on turn two and fills the holder. Its
  // next recovery shows which item would otherwise have acted first.
  const { observed } = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Crunch'] },
      { species: 'Celebi', ability: 'Natural Cure', moves: ['Leech Seed', 'Calm Mind'], item: 'Leftovers' }],
    [{ species: 'Magneton', ability: 'Magnet Pull', item: 'Quick Claw', moves: ['Metal Sound', 'Thunderbolt'] }],
  ], ['switch 2', 'move 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
  const allows = lines => formatWhenPlayed('gen3ou', ['|t:|1746162000', ...lines.filter(l => !l.startsWith('|t:|'))]).includes('+item:quickclaw');
  assert(observed.includes('|-heal|p1a: Celebi|100/100|[silent]'));
  assert(!allows(observed.slice(0, observed.indexOf('|turn|3'))));
  assert(allows(observed));
};
