import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9ou', [
    [{ species: 'Clodsire', ability: 'Water Absorb', moves: ['Toxic'] }],
    [{ species: 'Gholdengo', ability: 'Good as Gold', moves: ['Nasty Plot'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const now = '|-immune|p2a: Gholdengo|[from] ability: Good as Gold';
  const then = '|-ability|p2a: Gholdengo|Good as Gold';
  assert(observed.includes(now));
  const older = observed.map(l => l.startsWith('|t:|') ? '|t:|1669493744' : l);
  assert.deepEqual(inTodaysLines(older.map(l => l === now ? then : l)), older);
  assert.deepEqual(inTodaysLines(observed), observed);
};
