import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  // Nothing to copy on the first entrance. On the second the copy used
  // to come before entry damage, even when arriving via another move.
  for (const hazard of ['Stealth Rock', 'Spikes']) {
    const { observed } = played('gen9ou', [
      [{ species: 'Gardevoir', ability: 'Trace', moves: ['Calm Mind'] },
        { species: 'Moltres', ability: 'Pressure', moves: ['U-turn'] }],
      [{ species: 'Sandy Shocks', ability: 'Protosynthesis', moves: [hazard] },
        { species: 'Pelipper', ability: 'Drizzle', moves: ['Roost'] }],
    ], ['team 12', 'team 12'], [['switch 2', 'move 1'], ['move 1', 'switch 2'], ['switch 2', '']], 0);
    const lines = observed.map(line => line.startsWith('|t:|') ? '|t:|1740676396' : line);
    const at = lines.findIndex(line => line.includes('|[from] ability: Trace|'));
    assert(lines[at - 1].endsWith(`|[from] ${hazard}`));
    const older = lines.toSpliced(at - 1, 2, lines[at].replace('|Trace|', '|'), lines[at - 1]);
    assert.deepEqual(inTodaysLines(older), lines);
    assert.deepEqual(inTodaysLines(lines), lines);
  }
};
