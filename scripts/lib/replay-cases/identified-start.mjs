import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9doublesou', [
    [{ species: 'Dusclops', ability: 'Frisk', item: 'Eviolite', moves: ['Skill Swap'] },
      { species: 'Amoonguss', ability: 'Regenerator', item: 'Leftovers', moves: ['Growth'] }],
    [{ species: 'Torracat', ability: 'Intimidate', moves: ['Nasty Plot'] },
      { species: 'Orthworm', ability: 'Earth Eater', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  const at = observed.findIndex(l => l.includes('|Skill Swap|Intimidate|Frisk|'));
  const old = observed.with(at, observed[at].replace('|Skill Swap|', '|move: Skill Swap|'));
  for (const k of [at + 1, at + 2]) {
    assert(old[k].startsWith('|-item|'));
    old[k] += '|[identify]';
  }
  assert(old[at + 3].endsWith('|Intimidate|boost') && old[at + 5].startsWith('|-unboost|'));
  old.splice(at + 1, 0, ...old.splice(at + 3, 3));
  assert.deepEqual(inTodaysLines(old), observed);
  assert.deepEqual(inTodaysLines(observed), observed);
};
