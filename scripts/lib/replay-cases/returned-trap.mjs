import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { battleLines } from '../protocol.mjs';

export default function ({ played }) {
  for (const reflected of [true, false]) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Gengar', ability: 'Cursed Body', moves: [reflected ? 'Mean Look' : 'Haze'] }],
      [reflected ? { species: 'Espeon', ability: 'Magic Bounce', moves: ['Calm Mind'] } :
        { species: 'Umbreon', ability: 'Synchronize', moves: ['Mean Look'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
    const today = ['|t:|1787202200', ...battleLines(observed)];
    const user = reflected ? 'p2a: Espeon' : 'p2a: Umbreon';
    const i = today.findIndex(line => line.startsWith(`|move|${user}|Mean Look|`) && line.includes('[from]') === reflected);
    assert(i > 0);
    assert.equal(today[i + 1], '|-immune|p1a: Gengar');
    const old = today.toSpliced(i, 2, today[i].replace('|p1a: Gengar', '|') + '|[still]', `|-fail|${user}`);
    assert.deepEqual(inTodaysLines(old), today);
    if (reflected) assert.deepEqual(inTodaysLines(old.map(line => line.replace('[from] ', '[from]'))), today);
    assert.deepEqual(inTodaysLines(today), today);
  }
}
