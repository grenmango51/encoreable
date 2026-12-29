import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Metronome'] }],
    [{ species: 'Iron Valiant', ability: 'Quark Drive', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '405,4455,6885,12555');
  const dated = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1670050000' : l);
  const old = dated.slice();
  const i = old.indexOf('|-immune|p2a: Iron Valiant');
  assert(i > 0 && old[i - 1].includes('|Attract|'));
  old[i - 1] = old[i - 1].replace('p2a: Iron Valiant', '') + '|[still]';
  old[i] = '|-fail|p1a: Mew';
  assert.deepEqual(inTodaysLines(old), dated);
  assert.deepEqual(inTodaysLines(dated), dated);
  const different = old.map(l => l.startsWith('|switch|') ? l.replace('|Mew|', '|Clefairy, F|')
    .replace('|Iron Valiant|', '|Snorlax, M|') : l);
  assert.deepEqual(inTodaysLines(different), different);
  const recent = old.map(l => l.startsWith('|t:|') ? '|t:|1674000000' : l);
  assert.deepEqual(inTodaysLines(recent), recent);
  const { built } = await searchReplay({ ...game, observed: inTodaysLines(old), known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
