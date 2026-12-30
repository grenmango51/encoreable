import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  // On the two turns where the old warning was premature, the
  // simulator still hits. Keep today's warning on the next turn.
  const warning = '|-hint|In Gen 8+, Future attacks will never resolve when used on the 255th turn or later.';
  for (const turn of [253, 254, 255]) {
    const { observed } = played('gen9ou', [
      [{ species: 'Slowking', ability: 'Regenerator', moves: ['Future Sight'] },
        { species: 'Slowbro', ability: 'Regenerator', moves: ['Future Sight'] }],
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Defense Curl'] },
        { species: 'Chansey', ability: 'Natural Cure', moves: ['Defense Curl'] }],
    ], ['team 12', 'team 12'], [...Array(turn - 1).fill(['switch 2', 'switch 2']),
      ['move 1', 'move 1'], ['switch 2', 'move 1'], ['switch 2', 'move 1']], 0);
    const start = observed.findIndex(l => l.startsWith('|-start|') && l.endsWith('|move: Future Sight'));
    assert(start > 0);
    assert.equal(observed.includes(warning), turn === 255);
    assert.equal(observed.some(l => l.startsWith('|-end|') && l.endsWith('|move: Future Sight')), turn < 255);
    const older = observed.toSpliced(start, 0, ...turn < 255 ? [warning] : []);
    assert.deepEqual(inTodaysLines(older), observed);
  }
};
