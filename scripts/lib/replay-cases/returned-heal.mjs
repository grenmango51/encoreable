import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const [species, ability, move] of [['Cresselia', 'Levitate', 'Lunar Dance'], ['Jirachi', 'Serene Grace', 'Healing Wish']]) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Gardevoir', ability: 'Trace', moves: ['Calm Mind'] }, { species, ability, moves: [move] }],
      [{ species: 'Sandy Shocks', ability: 'Protosynthesis', moves: ['Power Gem', 'Reflect'] },
        { species: 'Pelipper', ability: 'Drizzle', moves: ['Roost'] }],
    ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['switch 2', 'move 2'], ['move 1', 'switch 2'], ['switch 2', '']], 0);
    const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|1748800000' : l);
    const at = lines.findIndex(l => l.includes('|[from] ability: Trace|'));
    assert(lines[at - 1]?.endsWith(`|[from] move: ${move}`), lines.slice(-14).join('\n'));
    const older = lines.toSpliced(at - 1, 2, lines[at].replace('|Trace|', '|'), lines[at - 1]);
    assert.deepEqual(inTodaysLines(older), lines);
    assert.deepEqual(inTodaysLines(lines), lines);
  }
};
