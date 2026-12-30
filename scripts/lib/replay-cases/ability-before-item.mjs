import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const then = '|t:|1731000000';
  for (const item of ['Red Card', 'Kee Berry', 'Adrenaline Orb', 'Eject Button']) {
    const holder = item === 'Adrenaline Orb' ? { species: 'Sudowoodo', ability: 'Rattled' } :
      { species: 'Moltres-Galar', ability: 'Berserk' };
    const game = played('gen9ou', [
      [{ species: 'Gyarados', ability: 'Intimidate', moves: ['Stone Edge'], evs: { atk: 128 } },
       { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
      [{ ...holder, item, moves: ['Rest'] }, { species: 'Dondozo', ability: 'Unaware', moves: ['Protect'] }],
    ], ['team 12', 'team 12'], [['move 1', 'move 1']], 0);
    const now = game.observed.filter(l => !l.startsWith('|t:|'));
    const at = now.findIndex(l => l.endsWith('|' + holder.ability + '|boost'));
    const use = now.findIndex(l => l.startsWith('|-enditem|') && l.includes('|' + item));
    assert(use > 0 && at > 0);
    assert.deepEqual(inTodaysLines([then, ...now]), [then, ...now]);
    if (item === 'Eject Button') {
      assert.equal(use, at - 1);
      continue;
    }
    assert.equal(use, at + 2);
    const old = now.slice();
    old.splice(at, 0, ...old.splice(use, item === 'Red Card' ? 1 : 2));
    assert.deepEqual(inTodaysLines([then, ...old]), [then, ...now]);
    assert.deepEqual(inTodaysLines(old), old);
  }
};
