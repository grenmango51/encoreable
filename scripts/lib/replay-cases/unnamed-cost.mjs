import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played, spare }) => {
  for (const [species, ability, move] of [
    ['Blacephalon', 'Beast Boost', 'Mind Blown'],
    ['Magnezone', 'Sturdy', 'Steel Beam'],
    ['Talonflame', 'Gale Wings', 'Brave Bird'],
  ]) {
    const { observed } = played('gen9nationaldex', [
      [{ species, ability, moves: [move] }],
      [{ species: 'Abra', level: 1, ability: 'Synchronize', moves: ['Teleport'] }, spare],
    ], ['team 1', 'team 12'], [['move 1', 'move 1']], 0);
    const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|1784135400' : l);
    const at = lines.findIndex(l => l.startsWith(`|-damage|p1a: ${species}|`));
    assert(at > lines.indexOf('|faint|p2a: Abra') && lines.includes('|faint|p2a: Abra'));
    const old = lines.with(at, lines[at].replace(/\[from\] .+$/, '[from] Recoil'));
    assert.deepEqual(inTodaysLines(old), lines);
    assert.deepEqual(inTodaysLines(lines), lines);
    for (const stamp of [1784000000, 1784300000]) {
      const outside = old.map(l => l.startsWith('|t:|') ? '|t:|' + stamp : l);
      assert.deepEqual(inTodaysLines(outside), outside);
    }
  }
};
