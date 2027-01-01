import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  // The target named by the move and the one eating a Berry differ.
  const { observed } = played('gen9doublesou', [
    [{ species: 'Hippowdon', ability: 'Sand Force', moves: ['Bulldoze'] },
      { species: 'Politoed', ability: 'Damp', moves: ['Rain Dance'] }],
    [{ species: 'Raichu', ability: 'Static', moves: ['Nasty Plot'] },
      { species: 'Dedenne', ability: 'Cheek Pouch', item: 'Shuca Berry', moves: ['Wild Charge'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1 2']], 0, '1,2,3,2');
  const today = observed.map(l => l.startsWith('|t:|') ? '|t:|1703200000' : l);
  assert(today.some(l => l.endsWith('|p2a: Raichu|[spread] p1b,p2a,p2b')));
  const heal = today.findIndex(l => l.endsWith('|[from] ability: Cheek Pouch|[of] p1a: Hippowdon'));
  assert(heal > 0);
  const old = today.with(heal, today[heal].split('|[of]')[0]);
  assert.deepEqual(inTodaysLines(old), today);
  assert.deepEqual(inTodaysLines(today), today);
  const absent = old.map(l => l.replace('[spread] p1b,p2a,p2b', '[spread] p1b,p2a'));
  assert.deepEqual(inTodaysLines(absent), absent);
};
