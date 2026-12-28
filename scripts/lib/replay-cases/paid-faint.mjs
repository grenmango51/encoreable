import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const [user, target] of [
    [{ nature: 'Modest', evs: { hp: 4, spa: 252 } },
      { species: 'Moltres-Galar', ability: 'Berserk', nature: 'Naive', evs: { hp: 4 }, ivs: { spd: 0 } }],
    [{ nature: 'Adamant', evs: { hp: 4 } },
      { species: 'Klawf', ability: 'Anger Shell', nature: 'Calm', evs: { hp: 252, spd: 252 } }],
  ]) {
    const { observed } = played('gen9ou', [
      [{ species: 'Iron Treads', ability: 'Quark Drive', moves: ['Steel Beam'], ...user }],
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }, { ...target, moves: ['Protect'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2']], 0);
    const now = observed.filter(line => !line.startsWith('|t:|'));
    const at = now.findIndex(line => line.endsWith('|' + target.ability + '|boost'));
    const faint = now.indexOf('|faint|p1a: Iron Treads');
    assert(at > 0 && faint > at && now[at - 1].includes('|0 fnt|'));
    const old = now.slice();
    old.splice(at, 0, ...old.splice(faint, 2));
    const then = '|t:|1750000000';
    assert.deepEqual(inTodaysLines([then, ...old]), [then, ...now]);
    assert.deepEqual(inTodaysLines([then, ...now]), [then, ...now]);
    const onFaint = [then, ...old.map(line => line.replace(target.ability, 'Soul-Heart'))];
    assert.deepEqual(inTodaysLines(onFaint), onFaint);
    assert.deepEqual(inTodaysLines(old), old);
    assert.deepEqual(inTodaysLines(['|t:|1790000000', ...old]), ['|t:|1790000000', ...old]);
  }
};
