import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const move of ['Thunder Wave', 'Future Sight', 'Leech Seed']) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Celebi', ability: 'Natural Cure', moves: [move === 'Leech Seed' ? 'Calm Mind' : 'Leech Seed', move] }],
      [{ species: 'Iron Crown', ability: 'Quark Drive', moves: ['Calm Mind', 'Psychic Noise'],
        nature: 'Timid', evs: { spe: 252 } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
    const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|1741860000' : l);
    const at = lines.indexOf(`|move|p1a: Celebi|${move}|p2a: Iron Crown`);
    const cost = lines.findLastIndex(l => l.endsWith('|[from] Leech Seed|[of] p1a: Celebi'));
    assert(at > 0 && cost > at);
    const older = lines.toSpliced(cost + 1, 0, '|cant|p2a: Iron Crown|move: Heal Block|Leech Seed');
    older[at] = `|move|p1a: Celebi|${move}||[still]`;
    assert.deepEqual(inTodaysLines(older), lines);
    assert.deepEqual(inTodaysLines(lines), lines);
    const other = older.with(cost + 1, '|cant|p2a: Iron Crown|move: Heal Block|Recover');
    assert.deepEqual(inTodaysLines(other), other);
    for (const ambiguous of [older.with(at + 1, '|-fail|p1a: Celebi'),
      older.with(older.indexOf('|gametype|singles'), '|gametype|doubles'),
      older.map(l => l.startsWith('|t:|') ? '|t:|1750000000' : l)]) {
      assert.deepEqual(inTodaysLines(ambiguous), ambiguous);
    }
  }
};
