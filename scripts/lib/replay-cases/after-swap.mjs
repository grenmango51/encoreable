import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9doublesou', [
    [{ species: 'Gothitelle', ability: 'Competitive', moves: ['Skill Swap'] },
     { species: 'Chansey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
    [{ species: 'Incineroar', ability: 'Intimidate', moves: ['Bulk Up'] },
     { species: 'Torkoal', ability: 'Shell Armor', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  const at = observed.findIndex(l => l.includes('|Skill Swap|Intimidate|Competitive|'));
  assert(at > 0 && observed[at + 1].includes('|Intimidate|') &&
    observed[at + 3].includes('|Competitive|'), observed.slice(at, at + 7).join('\n'));
  const old = observed.with(at, observed[at].replace('|Skill Swap|', '|move: Skill Swap|'));
  assert.deepEqual(inTodaysLines(old), observed);
  assert.deepEqual(inTodaysLines(observed), observed);
};
