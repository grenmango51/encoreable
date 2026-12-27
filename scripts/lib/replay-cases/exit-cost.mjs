import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  const { observed } = played('gen9ou', [
    [{ species: 'Iron Treads', ability: 'Quark Drive', moves: ['Steel Beam'] }],
    [{ species: 'Weezing-Galar', ability: 'Neutralizing Gas', moves: ['Haze'], level: 5 },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1']], 0);
  const at = observed.indexOf('|faint|p2a: Weezing');
  assert.ok(at > 0);
  assert.equal(observed[at + 1], '|-end|p2a: Weezing|ability: Neutralizing Gas');
  assert.match(observed[at + 2], /\[from\] steelbeam$/);
  assert.deepEqual(inTodaysLines(observed), observed);

  const older = observed.slice();
  older.splice(at, 0, ...older.splice(at + 2, 1));
  assert.deepEqual(inTodaysLines(older), observed);
};
