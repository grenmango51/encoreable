import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  // A Mega Evolution on the other team changed its switch details.
  // A server still omitting returning Tera types in January 2023.
  const mon = (species, ability, item) => ({ species, ability, item, moves: ['Protect'], teraType: 'Water' });
  const { observed } = played('gen9nationaldex@@@!terastalclause', [
    [mon('Slowbro', 'Regenerator'), mon('Garchomp', 'Rough Skin')],
    [mon('Scizor', 'Technician', 'Scizorite'), mon('Torkoal', 'White Smoke')],
  ], ['team 12', 'team 12'], [['move 1 terastallize', 'move 1 mega'], ['switch 2', 'switch 2'], ['switch 2', 'switch 2']], 0);
  const today = observed.map(l => l.startsWith('|t:|') ? '|t:|1673050000' : l);
  const at = today.findIndex(l => l.startsWith('|switch|p1a: Slowbro|') && l.includes(', tera:Water'));
  assert(at > 0 && today.some(l => l.startsWith('|switch|p2a: Scizor|Scizor-Mega')));
  const old = today.with(at, today[at].replace(', tera:Water', ''));
  assert.deepEqual(inTodaysLines(old), today);
  assert.deepEqual(inTodaysLines(today), today);
}
