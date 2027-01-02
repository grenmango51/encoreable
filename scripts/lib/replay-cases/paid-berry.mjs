import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  // Both parties eat. The target's confusion belongs with its
  // berry, but its check before moving still follows the payment.
  const { observed } = played('gen9doublesou', [
    [{ species: 'Zapdos', ability: 'Static', moves: ['Light Screen'] },
     { species: 'Weezing-Galar', ability: 'Neutralizing Gas', item: 'Figy Berry', moves: ['Haze'],
       nature: 'Modest', evs: { hp: 252, spd: 120 } }],
    [{ species: 'Klefki', ability: 'Prankster', item: 'Sitrus Berry', moves: ['Steel Beam'], evs: { hp: 4, spa: 252 } },
     { species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 2, move 1']], 0);
  const at = observed.findIndex(l => l.endsWith('|[from] steelbeam'));
  assert.equal(observed[at - 1], '|-start|p1b: Weezing|confusion');
  assert.equal(observed[at + 3], '|-activate|p1b: Weezing|confusion');
  const old = observed.slice();
  old.splice(at - 3, 0, ...old.splice(at, 3));
  assert.deepEqual(inTodaysLines(old), observed);
  assert.deepEqual(inTodaysLines(observed), observed);
  // What eating it does for its holder belongs with the berry too.
  const { observed: pouch } = played('gen9doublesou', [
    [{ species: 'Zapdos', ability: 'Static', moves: ['Light Screen'] }, { species: 'Greedent', ability: 'Cheek Pouch', item: 'Sitrus Berry', moves: ['Curse'] }],
    [{ species: 'Klefki', ability: 'Prankster', item: 'Choice Specs', moves: ['Steel Beam'], nature: 'Modest', evs: { spa: 252 } }, { species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 2, move 1']], 0);
  const paid = pouch.findIndex(l => l.endsWith('|[from] steelbeam'));
  assert(pouch[paid - 1].endsWith('|[from] ability: Cheek Pouch') && pouch[paid - 3].endsWith('|[eat]'), pouch.join('\n'));
  const first = pouch.toSpliced(paid, 1).toSpliced(paid - 3, 0, pouch[paid]);
  assert.deepEqual(inTodaysLines(first), pouch);
  assert.deepEqual(inTodaysLines(pouch), pouch);
};
