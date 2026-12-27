import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  const { observed } = played('gen9nationaldex', [
    [{ species: 'Talonflame', ability: 'Flame Body', moves: ['Flare Blitz'] }],
    [{ species: 'Ribombee', ability: 'Shield Dust', moves: ['Powder'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const old = '|-activate|p1a: Talonflame|move: Powder';
  const at = observed.indexOf(old + '|[move] Flare Blitz');
  assert.ok(at > 0);
  assert.deepEqual(inTodaysLines(observed), observed);
  const older = observed.slice();
  older[at] = old;
  assert.deepEqual(inTodaysLines(older), observed);
};
