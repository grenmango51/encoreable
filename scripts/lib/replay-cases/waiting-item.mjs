import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  // Forcing the suppressor out lets the entrant use its item first.
  // The other holder was already on the field and acts on Update.
  const { observed } = played('gen9doublesou', [
    [{ species: 'Ninetales', ability: 'Drought', moves: ['Roar'] },
     { species: 'Iron Crown', ability: 'Quark Drive', item: 'Booster Energy', moves: ['Protect'] }],
    [{ species: 'Weezing-Galar', ability: 'Neutralizing Gas', moves: ['Destiny Bond'] },
     { species: 'Mamoswine', ability: 'Thick Fat', moves: ['Amnesia'] },
     { species: 'Iron Treads', ability: 'Quark Drive', item: 'Booster Energy', moves: ['Iron Head'] }],
  ], ['team 12', 'team 123'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  assert.deepEqual(observed.filter(l => l.startsWith('|-enditem|')).map(l => l.split('|')[2]),
    ['p2a: Iron Treads', 'p1b: Iron Crown']);
  const old = observed.map(l => l.startsWith('|t:|') ? '|t:|1724062198' : l);
  assert.deepEqual(inTodaysLines(old), old);
};
