import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const [item, move] of [['', 'Flare Blitz'], ['Firium Z', 'Inferno Overdrive']]) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Talonflame', ability: 'Flame Body', item, moves: ['Flare Blitz'] }],
      [{ species: 'Ribombee', ability: 'Shield Dust', moves: ['Powder'] }],
    ], ['team 1', 'team 1'], [[item ? 'move 1 zmove' : 'move 1', 'move 1']], 0);
    const old = '|-activate|p1a: Talonflame|move: Powder';
    const at = observed.indexOf(old + '|[move] ' + move);
    assert.ok(at > 0);
    assert.deepEqual(inTodaysLines(observed), observed);
    assert.deepEqual(inTodaysLines(observed.with(at, old)), observed);
  }
};
