// What Showdown printed in another order until it changed the moves: Tidy Up raised its user's stats before it cleared
// anything, and a move that ends the terrain did so before what answers the hit.
import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played }) => {
  const read = lines => battleLines(inTodaysLines(lines)), at = date => `|t:|${Date.parse(date) / 1000}`;
  const swept = played('gen9ou', [
    [{ species: 'Maushold', ability: 'Technician', moves: ['Substitute', 'Tidy Up', 'Protect'] }],
    [{ species: 'Glimmora', ability: 'Corrosion', moves: ['Spikes', 'Stealth Rock', 'Mortal Spin'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 3', 'move 2'], ['move 2', 'move 1']], 0);
  const today = battleLines(swept.observed), move = today.findIndex(line => line.includes('|Tidy Up|')), end = today.findIndex(line => line.endsWith('|move: Tidy Up'));
  const done = today.slice(move + 1, end);
  assert.deepEqual(done.map(line => line.split('|')[1]), ['-end', '-sideend', '-sideend']);
  const old = [...today.slice(0, move + 1), ...today.slice(end + 1, end + 3), ...done.slice(1).map(line => `${line}|[from] move: Tidy Up|[of] p1a: Maushold`), done[0], today[end], ...today.slice(end + 3)];
  assert.deepEqual(read([at('2022-12-10'), ...old]), today);
  assert.deepEqual(read([at('2022-12-10'), ...today]), today);

  const spun = played('gen9ou', [
    [{ species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Ice Spinner'] }],
    [{ species: 'Rillaboom', ability: 'Grassy Surge', item: 'Rocky Helmet', moves: ['Swords Dance'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const now = battleLines(spun.observed), helmet = now.findIndex(line => line.includes('Rocky Helmet')), before = now.slice();
  assert(now[helmet + 1].startsWith('|-fieldend|'));
  before.splice(helmet, 0, ...before.splice(helmet + 1, 1));
  assert.deepEqual(read([at('2023-06-24'), ...before]), now);
  assert.deepEqual(read([at('2023-09-01'), ...before]), before);
  assert.deepEqual(read([at('2023-06-24'), ...now]), now);
};
