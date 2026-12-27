import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9ou', [
    [{ species: 'Torkoal', ability: 'White Smoke', moves: ['Shell Smash'], item: 'Eject Pack' },
      { species: 'Meowscarada', ability: 'Protean', moves: ['Copycat'] }],
    [{ species: 'Weavile', ability: 'Pressure', moves: ['Swords Dance'] },
      { species: 'Corviknight', ability: 'Pressure', moves: ['Roost'] }],
  ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['switch 2', ''], ['move 1', 'switch 2']], 0);
  const now = observed.filter(line => !line.startsWith('|t:|'));
  const at = now.findIndex(line => line.includes('|typechange|Normal|'));
  assert(at > 0 && now[at - 1].endsWith('[from] move: Copycat'));
  const old = now.slice();
  old.splice(at - 1, 0, ...old.splice(at, 1));
  const then = '|t:|1708267708';
  assert.deepEqual(inTodaysLines([then, ...old]), [then, ...now]);
  assert.deepEqual(inTodaysLines([then, ...now]), [then, ...now]);
  assert.deepEqual(inTodaysLines(old), old);
  const changed = old.with(at, old[at].replace('Shell Smash', 'Agility'));
  assert.deepEqual(inTodaysLines([then, ...changed]), [then, ...changed]);
};
