import assert from 'node:assert/strict';
import { replaySource } from '../replay-source.mjs';

export default async ({ played }) => {
  const play = format => played(format, [
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Dragon Dance'] }],
    [{ species: 'Dragonite', ability: 'Multiscale', moves: ['Dragon Dance'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0).observed.filter(l =>
    !l.startsWith('|t:|') && !l.startsWith('|raw|'));
  const rounded = 'gen9ou@@@hproundeddownmod';
  const then = play(rounded), today = play('gen9ou');
  const during = Date.UTC(2026, 3, 28) / 1000, later = Date.UTC(2026, 4, 6) / 1000;
  const read = (lines, uploadtime, id = 'gen9ou-1') => replaySource({ id, log: lines.join('\n'), uploadtime });
  // An upload is not a date of play. A replay without clocks must
  // still show the old rounding, and stays undated for usage.
  assert(then.includes('|-damage|p2a: Dragonite|93/100|[from] Sandstorm'));
  const replay = read(then, during);
  assert.equal(replay.formatid, rounded);
  assert.equal(replay.battleDate, null);
  assert.equal(read(today, during).formatid, 'gen9ou');
  assert.equal(read(then, later).formatid, 'gen9ou');
  assert.equal(read(then).formatid, 'gen9ou');
  assert.equal(read(then, during, 'other-gen9ou-1').formatid, 'gen9ou');
  assert.equal(read(['|t:|' + later, ...then], during).formatid, 'gen9ou');
};
