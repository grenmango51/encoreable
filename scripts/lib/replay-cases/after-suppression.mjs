import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const mon = (species, ability, item = '') => ({ species, ability, item, moves: ['Protect'] });
  const gas = mon('Weezing', 'Neutralizing Gas');
  const stamp = '|t:|1731000000';
  const lines = game => [stamp, ...game.observed.filter(l => !l.startsWith('|t:|'))];
  for (const [partner, foe, replacement] of [
    [mon('Gyarados', 'Intimidate'), mon('Chi-Yu', 'Beads of Ruin', 'Eject Pack'), mon('Tyranitar', 'Sand Stream')],
    [mon('Corviknight', 'Mirror Armor'), mon('Wyrdeer', 'Intimidate', 'Eject Pack'), mon('Pawmot', 'Volt Absorb')],
  ]) {
    const now = lines(played('gen9doublesou', [
      [gas, partner, replacement], [foe, mon('Raging Bolt', 'Protosynthesis'), mon('Dondozo', 'Unaware')],
    ], ['team 123', 'team 123'], [['switch 3, move 1', 'move 1, move 1'], ['', 'switch 3, pass']], 0));
    const at = now.findIndex(l => l.endsWith('|Eject Pack'));
    const drop = now.findIndex(l => l.startsWith('|-unboost|p2a: '));
    assert(at > drop && drop > 0);
    const old = now.slice();
    old.splice(drop + 1, 0, ...old.splice(at, 1));
    const weather = old.findIndex(l => l.startsWith('|-weather|'));
    if (weather >= 0) old.splice(old.findIndex(l => l.startsWith('|switch|p2a: Dondozo')), 0, ...old.splice(weather, 1));
    assert.deepEqual(inTodaysLines(old), now);
    assert.deepEqual(inTodaysLines(now), now);
  }

  // The other switch can have brought in an item before the gas ended.
  const now = lines(played('gen9doublesou', [
    [gas, mon('Dragapult', 'Infiltrator'), mon('Talonflame', 'Flame Body'), mon('Walking Wake', 'Protosynthesis', 'Booster Energy')],
    [mon('Chansey', 'Natural Cure'), mon('Raging Bolt', 'Protosynthesis')],
  ], ['team 1234', 'team 12'], [['switch 3, switch 4', 'move 1, move 1']], 0));
  const at = now.findIndex(l => l.endsWith('|Booster Energy'));
  assert(now[at - 2].endsWith('|ability: Neutralizing Gas'));
  const old = now.slice();
  old.splice(at - 2, 0, ...old.splice(at, 3));
  assert.deepEqual(inTodaysLines(old), now);
  assert.deepEqual(inTodaysLines(now), now);

  // Before 7bb2fd186 both items could wait for the same Update.
  // Today the partner uses its item before the entrant starts its own.
  const together = played('gen9doublesou', [
    [gas, mon('Iron Bundle', 'Quark Drive', 'Booster Energy'),
      { ...mon('Roaring Moon', 'Protosynthesis', 'Booster Energy'), evs: { spe: 252 } }],
    [mon('Slowpoke', 'Own Tempo'), mon('Lapras', 'Water Absorb')],
  ], ['team 123', 'team 12'], [['switch 3, move 1', 'move 1, move 1']], 0);
  const recent = lines(together), first = recent.indexOf('|-enditem|p1b: Iron Bundle|Booster Energy');
  assert(first > 0 && recent[first + 3] === '|-enditem|p1a: Roaring Moon|Booster Energy');
  const former = recent.slice();
  former.splice(first, 0, ...former.splice(first + 3, 3));
  assert.deepEqual(inTodaysLines(former), recent);
  assert.deepEqual(inTodaysLines(recent), recent);
  assert.deepEqual(inTodaysLines(together.observed), together.observed);
};
