import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  for (const receiver of [0, 1]) for (const other of ['', 'Leftovers']) {
    const teams = [0, 1].map(s => [{ species: 'Gardevoir', ability: 'Synchronize',
      moves: ['Charm', 'Trick', 'Calm Mind'], item: s === receiver ? other : 'White Herb' }]);
    const game = played('gen9ou', teams, ['team 1', 'team 1'],
      [receiver ? ['move 1', 'move 3'] : ['move 3', 'move 1'], ['move 2', 'move 3']], 0);
    const lines = game.observed.map(line => line.startsWith('|t:|') ? '|t:|1700000000' : line);
    const use = lines.findIndex(line => line.endsWith('|White Herb') && line.startsWith('|-enditem|'));
    assert(lines[use + 1].startsWith('|-clearnegativeboost|'));
    assert.deepEqual(inTodaysLines(lines), lines);
    // Before onStart, both halves of the exchange were announced first.
    const older = [...lines], used = older.splice(use, 2);
    older.splice(older.findLastIndex(line => line.endsWith('|[from] move: Trick')) + 1, 0, ...used);
    assert.deepEqual(inTodaysLines(older), lines);
  }
};
