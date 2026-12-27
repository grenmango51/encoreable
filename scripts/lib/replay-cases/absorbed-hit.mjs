import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  const { observed } = played('gen9ou', [
    [{ species: 'Flamigo', ability: 'Scrappy', moves: ['Close Combat'] }],
    [{ species: 'Mimikyu', ability: 'Disguise', moves: ['Swords Dance'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0);
  const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|1725034131' : l);
  const at = lines.indexOf('|-activate|p2a: Mimikyu|ability: Disguise');
  const resisted = '|-resisted|p2a: Mimikyu';
  assert(at > 0 && lines.indexOf(resisted) > at);
  assert.deepEqual(inTodaysLines(lines), lines);
  assert.deepEqual(inTodaysLines(lines.toSpliced(at, 0, resisted)), lines);
  assert.deepEqual(inTodaysLines(lines.toSpliced(at, 0, resisted, '|-crit|p2a: Mimikyu')), lines);
};
