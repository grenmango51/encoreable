import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  for (const [species, ability, move] of [['Clefairy', 'Friend Guard', 'Heal Pulse'], ['Amoonguss', 'Regenerator', 'Pollen Puff']]) {
    const { observed } = played('gen9doublesou', [
      [{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }, { species, ability, moves: [move] }],
      [{ species: 'Latios', ability: 'Levitate', moves: ['Psychic Noise'] }, { species: 'Pikachu', ability: 'Static', moves: ['Protect'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1 -1', 'move 1 1, move 1']], 0);
    const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|1741640000' : l);
    assert.deepEqual(inTodaysLines(lines), lines);
    const action = `|move|p1b: ${species}|${move}|`, refusal = `|cant|p1b: ${species}|move: Heal Block|${move}`;
    if (lines.includes(refusal)) continue;
    const at = lines.indexOf(action + 'p1a: Snorlax');
    assert(at > 0 && lines[at + 1] === '|-fail|p1a: Snorlax|heal');
    const old = lines.slice();
    old.splice(at, 1, action + '|[still]', refusal);
    assert.deepEqual(inTodaysLines(old), lines);
  }
}
