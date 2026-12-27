import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  const format = 'gen9doublesou';
  const game = played(format, [
    [{ species: 'Palafin', ability: 'Zero to Hero', moves: ['Surf'] },
      { species: 'Mew', ability: 'Synchronize', moves: ['Calm Mind'] },
      { species: 'Bisharp', ability: 'Defiant', moves: ['Swords Dance'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
      { species: 'Umbreon', ability: 'Synchronize', moves: ['Curse'] }],
  ], ['team 123', 'team 12'], [['switch 3, move 1', 'move 1, move 1'], ['move 1, switch 3', 'move 1, move 1'],
    ['move 1, switch 3', 'move 1, move 1'], ['switch 3, move 1', 'move 1, move 1']], 0);
  const dated = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1673720635' : l);
  const old = dated.filter(l => !l.endsWith('|ability: Zero to Hero'));
  assert.equal(old.length, dated.length - 1);
  assert.deepEqual(inTodaysLines(game.observed), game.observed);
  assert.deepEqual(inTodaysLines(dated), dated);
  assert.deepEqual(inTodaysLines(old), dated);
};
