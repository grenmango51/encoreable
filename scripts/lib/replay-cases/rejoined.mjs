import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  const game = played('gen9doublesou', [
    [{ species: 'Drednaw', ability: 'Strong Jaw', moves: ['Jaw Lock'] },
      { species: 'Chansey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
    [{ species: 'Weezing', ability: 'Levitate', moves: ['Protect', 'Memento', 'Haze'] },
      { species: 'Dondozo', ability: 'Unaware', moves: ['Rest'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 3, move 1'],
    ['move 1 2, move 1', 'move 2 1, move 1'], ['move 1 2, move 1', 'pass, move 1']], 0);
  const today = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
  const held = '|-activate|p2b: Dondozo|trapped';
  const at = today.indexOf(held), then = today.findIndex(l => l.startsWith('|-damage|p2b: Dondozo|'));
  assert(then > 0 && today[at - 1] === '|-activate|p1a: Drednaw|trapped');
  // While the first target was present the second used to be held
  // alone. The repeat hit then held the user alone.
  const old = today.toSpliced(at, 1).toSpliced(then + 1, 0, held);
  assert.deepEqual(inTodaysLines(today), today);
  assert.deepEqual(inTodaysLines(old), today);
  const changed = old.toSpliced(then + 2, 0, '|-terastallize|p2b: Dondozo|Ghost');
  assert.equal(inTodaysLines(changed).includes(held), false);

  // The opposite sequence: only the user was held after hitting a
  // Ghost, then only its second target. Now the second hit holds both.
  // The other foe may enter only after the first hit.
  for (const replace of [false, true]) {
    const second = played('gen9doublesou', [
      [{ species: 'Drednaw', ability: 'Strong Jaw', moves: ['Jaw Lock'] },
        { species: 'Chansey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
      [{ species: 'Dusclops', ability: 'Pressure', item: 'Eviolite', moves: ['Calm Mind'] },
        { species: 'Dondozo', ability: 'Unaware', moves: ['Rest'] },
        { species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
    ], ['team 12', replace ? 'team 132' : 'team 123'], [['move 1 1, move 1', 'move 1, move 1'],
      ['move 1 2, move 1', replace ? 'move 1, switch 3' : 'move 1, move 1']], 0);
    const both = second.observed.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
    const firstHit = both.findIndex(l => l.startsWith('|-damage|p2a: Dusclops|'));
    const paired = both.indexOf(held) - 1;
    assert(firstHit > 0 && both[paired] === '|-activate|p1a: Drednaw|trapped');
    const alone = both.toSpliced(paired, 1).toSpliced(firstHit + 1, 0, both[paired]);
    assert.deepEqual(inTodaysLines(both), both);
    assert.deepEqual(inTodaysLines(alone), both);
  }
}
