import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Smeargle', ability: 'Own Tempo', nature: 'Jolly', evs: { spe: 252 }, moves: ['Jaw Lock', 'No Retreat'] }],
    [{ species: 'Bisharp', ability: 'Defiant', moves: ['Swords Dance'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ...Array.from({ length: 7 }, () => ['move 2', 'move 1'])], 0);
  const today = ['|t:|' + Date.parse('2026-05-14') / 1000, ...game.observed];
  const at = today.indexOf('|move|p1a: Smeargle|No Retreat||[still]');
  assert(at > 0);
  assert.equal(today[at + 6], '|-fail|p1a: Smeargle');
  const then = today.with(at, '|move|p1a: Smeargle|No Retreat|p1a: Smeargle').toSpliced(at + 6, 1);
  assert.deepEqual(inTodaysLines(today), today);
  assert.deepEqual(inTodaysLines(then), today);
  const undated = lines => lines.filter(line => !line.startsWith('|t:|'));
  assert.deepEqual(inTodaysLines(undated(then)), undated(today));
  const later = then.with(0, '|t:|' + Date.parse('2026-10-17') / 1000);
  assert.deepEqual(inTodaysLines(later), later);
};
