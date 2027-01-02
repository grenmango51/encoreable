import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  for (const [species, ability] of [['Weavile', 'Pressure'], ['Tinkaton', 'Mold Breaker']]) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Runerigus', ability: 'Wandering Spirit', item: 'Leftovers', level: 5, moves: ['Earthquake'] }],
      [{ species, ability, moves: ['Knock Off'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
    const at = observed.indexOf(`|-ability|p1a: Runerigus|${ability}`);
    assert.equal(observed[at - 1], `|-activate|p2a: ${species}|Skill Swap|Wandering Spirit|${ability}|[of] p1a: Runerigus`);
    const earlier = observed.toSpliced(at - 1, 2, `|-activate|p1a: Runerigus|ability: Wandering Spirit|${ability}|Wandering Spirit|[of] p2a: ${species}`);
    assert.deepEqual(inTodaysLines(earlier), observed);
    assert.deepEqual(inTodaysLines(observed), observed);
  }
};
