import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  for (const tera of [false, true]) {
    const game = played('gen9doublesou', [
      [{ species: 'Drednaw', ability: 'Strong Jaw', moves: ['Jaw Lock'] },
        { species: 'Chansey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
      [{ species: 'Weezing', ability: 'Levitate', moves: ['Protect', 'Memento', 'Haze'] },
        { species: 'Dondozo', ability: 'Unaware', teraType: 'Steel', moves: ['Rest'] }],
    ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 3, move 1'],
      ['move 1 2, move 1', 'move 2 1, move 1'], ['move 1 2, move 1', tera ? 'pass, move 1 terastallize' : 'pass, move 1']], 0);
    const today = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
    const held = '|-activate|p2b: Dondozo|trapped';
    const at = today.indexOf(held), then = today.findIndex(l => l.startsWith('|-damage|p2b: Dondozo|'));
    assert(then > 0 && today[at - 1] === '|-activate|p1a: Drednaw|trapped');
    // While the first target was present the second used to be held
    // alone. The repeat hit then held the user alone.
    const old = today.toSpliced(at, 1).toSpliced(then + 1, 0, held);
    assert.deepEqual(inTodaysLines(today), today);
    assert.deepEqual(inTodaysLines(old), today);
    if (tera) continue;
    const changed = old.toSpliced(then + 2, 0, '|-terastallize|p2b: Dondozo|Ghost');
    assert.equal(inTodaysLines(changed).includes(held), false);
  }

  // The opposite sequence: only the user was held after hitting a
  // Ghost, then only its second target. Now the second hit holds both.
  for (const replace of [false, true]) {
    const second = played('gen9doublesou', [
      [{ species: 'Drednaw', ability: 'Strong Jaw', moves: ['Jaw Lock'], nature: 'Timid', ivs: { atk: 0 } },
        { species: 'Chansey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
      [{ species: 'Dusclops', ability: 'Pressure', item: 'Eviolite', moves: ['Calm Mind'] },
        { species: 'Cresselia', ability: 'Levitate', moves: ['Calm Mind', 'Ally Switch'] },
        { species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
    ], ['team 12', replace ? 'team 132' : 'team 123'], [['move 1 1, move 1', 'move 1, move 1'],
      ['move 1 2, move 1', replace ? 'move 1, switch 3' : 'move 1, move 1'],
      ['move 1 1, move 1', 'switch 3, move 2'], ['move 1 2, move 1', 'move 1, move 1']], 0);
    const both = second.observed.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
    const pair = both.filter(l => l.endsWith('|trapped'));
    assert.deepEqual(pair, ['|-activate|p1a: Drednaw|trapped', '|-activate|p2b: Cresselia|trapped']);
    // The first foe leaves. The old user can be trapped again, then
    // trap a third foe. Today the pair stays together across the swap.
    const alone = both.filter(l => l !== pair[0]).flatMap(l => {
      if (l.startsWith('|-damage|p2a: Dusclops|') || l.startsWith('|-damage|p2a: Cresselia|')) return [l, pair[0]];
      if (l.startsWith('|-damage|p2b: Blissey|')) return [l, '|-activate|p2b: Blissey|trapped'];
      return [l];
    });
    assert.equal(alone.filter(l => l.endsWith('|trapped')).length, 4);
    assert.deepEqual(inTodaysLines(both), both);
    assert.deepEqual(inTodaysLines(alone), both);
  }
}
