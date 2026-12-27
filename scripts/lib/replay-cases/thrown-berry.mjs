import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  const { observed } = played('gen9ou', [
    [{ species: 'Politoed', ability: 'Damp', item: 'Aguav Berry', moves: ['Fling'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', item: 'Weakness Policy', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const today = observed.map(l => l.startsWith('|t:|') ? '|t:|1713200000' : l);
  const at = today.findIndex(l => l.includes('|[from] item: Aguav Berry|[of] p1a: Politoed'));
  assert(at > 0 && today[at + 1].endsWith('|Weakness Policy'), today.slice(-12).join('\n'));
  const old = today.with(at, today[at].split('|[of]')[0]);
  assert.deepEqual(inTodaysLines(old), today);
  assert.deepEqual(inTodaysLines(today), today);
}
