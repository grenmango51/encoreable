import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  const { observed } = played('gen9ou', [
    [{ species: 'Azumarill', ability: 'Huge Power', item: 'Mirror Herb', moves: ['Belly Drum'], evs: { spe: 252 } }],
    [{ species: 'Hariyama', ability: 'Guts', moves: ['Bulk Up'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const recent = observed.map(l => l.startsWith('|t:|') ? '|t:|1720000000' : l);
  const at = recent.indexOf('|-enditem|p1a: Azumarill|Mirror Herb');
  assert(at > 0 && recent[at + 1].endsWith('|atk|0'), recent.slice(-14).join('\n'));
  assert.deepEqual(inTodaysLines(recent), recent);
}
