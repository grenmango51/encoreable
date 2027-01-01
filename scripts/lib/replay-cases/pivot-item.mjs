import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9nationaldex', [
    [{ species: 'Salamence', ability: 'Moxie', item: 'Eject Pack', moves: ['Draco Meteor'] },
      { species: 'Scizor', ability: 'Technician', moves: ['Roost'] }],
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Pursuit'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1']], 0);
  const at = observed.indexOf('|-enditem|p1a: Salamence|Eject Pack');
  assert(at > 0 && observed[at + 1] === '|-activate|p1a: Salamence|move: Pursuit');
  // The item sent the user out. Its announcement must stay
  // before the attack that interrupted the switch.
  const old = observed.map(l => l.startsWith('|t:|') ? '|t:|1745000000' : l);
  assert.deepEqual(inTodaysLines(old), old);
};
