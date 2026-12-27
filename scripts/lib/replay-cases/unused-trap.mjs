import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  for (const [species, ability, immune] of [['Sableye', 'Keen Eye', true], ['Slowbro', 'Regenerator', false]]) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Zygarde-10%', ability: 'Aura Break', moves: ['Thousand Waves'] }],
      [{ species, ability, moves: [immune ? 'Recover' : 'Slack Off'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0);
    const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|1750000000' : l);
    const old = lines.filter(l => !l.endsWith('|trapped'));
    assert.equal(old.length + 1, lines.length);
    assert.deepEqual(inTodaysLines(lines), lines);
    assert.deepEqual(inTodaysLines(old), immune ? lines : old);
  }
};
