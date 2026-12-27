import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

// Some servers repeat the source of a volatile when it takes HP.
// A drain can still name its recipient on that line today.
export default async ({ played }) => {
  for (const [species, ability, move] of [['Gengar', 'Cursed Body', 'Curse'], ['Venusaur', 'Overgrow', 'Leech Seed']]) {
    const { observed } = played('gen9ou', [
      [{ species, ability, moves: [move] }],
      [{ species: 'Iron Treads', ability: 'Quark Drive', moves: ['Iron Defense'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
    const at = observed.findIndex(line => line.startsWith('|-damage|p2a: Iron Treads|') && line.includes(`|[from] ${move}`));
    assert.ok(at > 0);
    assert.deepEqual(inTodaysLines(observed), observed);
    const older = observed.slice();
    if (move === 'Curse') older[at] += '|[of] p1a: Gengar';
    else assert.ok(older[at].endsWith('|[of] p1a: Venusaur'));
    assert.deepEqual(inTodaysLines(older), observed);
  }
};
