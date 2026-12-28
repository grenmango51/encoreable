import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  const mon = (species, ability) => ({ species, ability, moves: ['Protect'], teraType: 'Water' });
  const { observed } = played('gen9doublesou', [
    [mon('Slowbro', 'Regenerator'), mon('Garchomp', 'Rough Skin'), mon('Amoonguss', 'Regenerator')],
    [mon('Blissey', 'Natural Cure'), mon('Torkoal', 'White Smoke')],
  ], ['team 123', 'team 12'], [['move 1 terastallize, move 1', 'move 1, move 1'],
    ['switch 3, move 1', 'move 1, move 1'], ['move 1, switch 3', 'move 1, move 1']], 0);
  const today = observed.map(l => l.startsWith('|t:|') ? '|t:|1672340000' : l);
  const at = today.findIndex(l => l.startsWith('|switch|p1b: Slowbro|') && l.includes(', tera:Water'));
  assert(at > 0);
  const old = today.with(at, today[at].replace(', tera:Water', ''));
  assert.deepEqual(inTodaysLines(old), today);
  assert.deepEqual(inTodaysLines(today), today);
  const disguised = old.with(old.findIndex(l => l.startsWith('|poke|p1|Amoonguss')), '|poke|p1|Zoroark, M|');
  assert.deepEqual(inTodaysLines(disguised), disguised);
}
