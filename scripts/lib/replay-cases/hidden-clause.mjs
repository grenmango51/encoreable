import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played }) => {
  // Both abilities are silent on entry. Only the later stat drop
  // distinguishes the ability today's validator would reject.
  const log = move => played('gen3ou@@@!accuracytrapclause', [
    [{ species: 'Trapinch', ability: 'Arena Trap', moves: [move] }],
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Agility'] },
      { species: 'Salamence', ability: 'Intimidate', moves: ['Dragon Dance'] }],
  ], ['move 1', 'switch 2'], [], 0).observed;
  const allows = (lines, date) => formatWhenPlayed('gen3ou',
    [`|t:|${Date.parse(date) / 1000}`, ...lines.filter(l => !l.startsWith('|t:|'))]).includes('!accuracytrapclause');
  const earlier = log('Sand Attack');
  assert(earlier.includes('|-unboost|p1a: Trapinch|atk|1'));
  assert(allows(earlier, '2025-08-10'));
  assert(!allows(earlier, '2025-08-12'));
  assert(!allows(log('Substitute'), '2025-08-10'));
};
