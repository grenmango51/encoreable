import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  for (const item of ['White Herb', 'Mirror Herb']) {
    const { observed } = played('gen9doublesou', [
      [{ species: 'Oranguru', ability: 'Symbiosis', moves: ['Protect'], item: 'Leftovers' },
        { species: 'Torterra', ability: 'Overgrow', moves: ['Shell Smash'], item }],
      [{ species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] },
        { species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
    const now = ['|t:|1708267708', ...observed.filter(line => !line.startsWith('|t:|'))];
    const used = now.indexOf(`|-enditem|p1b: Torterra|${item}`);
    const given = now.findIndex(line => line.includes('|ability: Symbiosis|'));
    assert(used > 0 && given > used + 1);
    const then = now.toSpliced(given, 1).toSpliced(used + 1, 0, now[given]);
    assert.deepEqual(inTodaysLines(then), now);
    assert.deepEqual(inTodaysLines(now), now);
  }
}
