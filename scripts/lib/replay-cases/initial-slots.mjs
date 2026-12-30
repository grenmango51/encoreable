import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { crossCheckLog } from '../replay-source.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default function ({ played, bench, spare }) {
  const formatid = 'gen9championsnationaldex';
  const lead = { species: 'Zamazenta', ability: 'Dauntless Shield', item: 'Rusted Shield',
    moves: ['Iron Head', 'Protect'], evs: { hp: 32 } };
  const teams = [[lead, spare, ...bench], [spare, ...bench, lead]];
  const { observed, sets } = played(formatid, teams, ['team 123456', 'team 123456'], [['move 1', 'move 1']], 1);
  assert(observed.some(l => l.includes('|Behemoth Bash|')));
  const check = changes => crossCheckLog(observed, 'p1', formatid,
    Teams.pack([{ ...sets[0][0], ...changes }, ...sets[0].slice(1)]));
  assert.deepEqual(check({}), []);
  assert(check({ item: '' }).some(p => p.includes('Behemoth Bash')));
  assert(check({ moves: ['Protect'] }).some(p => p.includes('Behemoth Bash')));
}
