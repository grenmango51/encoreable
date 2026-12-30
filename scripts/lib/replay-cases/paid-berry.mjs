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
};
