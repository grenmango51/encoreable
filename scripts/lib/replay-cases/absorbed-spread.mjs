import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  for (const channel of [0, 1, 2]) {
    const { observed } = played('gen9doublesou', [
      [{ species: 'Porygon2', ability: 'Analytic', moves: ['Defense Curl'] },
        { species: 'Mimikyu', ability: 'Disguise', moves: ['Swords Dance'] }],
      [{ species: 'Ursaluna-Bloodmoon', ability: "Mind's Eye", moves: ['Hyper Voice'] },
        { species: 'Slowpoke', ability: 'Oblivious', moves: ['Amnesia'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], channel);
    const at = observed.indexOf('|-activate|p1b: Mimikyu|ability: Disguise') - 1;
    assert.match(observed[at], /^\|-damage\|p1a: Porygon2\|/);
    const old = observed.map(l => l.startsWith('|t:|') ? '|t:|1717459200' : l);
    const crit = '|-crit|p1b: Mimikyu';
    const extra = old.toSpliced(at, 0, crit);
    assert.deepEqual(inTodaysLines(extra), old);
    assert.deepEqual(inTodaysLines(observed), observed);
    assert(inTodaysLines(extra.with(at, '|-crit|p1a: Porygon2')).includes('|-crit|p1a: Porygon2'));
    assert(inTodaysLines(extra.with(at + 1, '|upkeep')).includes(crit));
    assert(inTodaysLines(observed.toSpliced(at, 0, crit)).includes(crit));
  }
};
