import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  const { observed } = played('gen9ou', [
    [{ species: 'Mimikyu', ability: 'Disguise', item: 'Mental Herb', moves: ['Trick Room'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Psychic Noise'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const lines = observed.map(line => line.startsWith('|t:|') ? '|t:|1718752633' : line);
  const at = lines.findIndex(line => line.startsWith('|detailschange|'));
  assert(lines[at + 2]?.endsWith('|Mental Herb'));
  const old = lines.toSpliced(at, 4, ...lines.slice(at + 2, at + 4), ...lines.slice(at, at + 2));
  assert.deepEqual(inTodaysLines(old), lines);
  assert.deepEqual(inTodaysLines(lines), lines);
};
