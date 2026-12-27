import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  // The replacement copies its partner's boosts before another
  // combatant announces a move it will use later in the turn.
  const game = played('gen9doublesou', [
    [{ species: 'Breloom', ability: 'Poison Heal', moves: ['Protect', 'Focus Punch'] },
      { species: 'Brute Bonnet', ability: 'Protosynthesis', moves: ['Rage Powder'] }],
    [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Tailwind'] },
      { species: 'Klawf', ability: 'Anger Shell', moves: ['Swords Dance', 'Protect'] },
      { species: 'Flamigo', ability: 'Costar', moves: ['Protect'] }],
  ], ['team 12', 'team 123'], [['move 1, move 1', 'move 1, move 1'], ['move 2 2, move 1', 'switch 3, move 2']], 0);
  const old = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
  const i = old.findIndex(l => l.startsWith('|-copyboost|'));
  assert(i > 0 && old[i + 1].startsWith('|-singleturn|'));
  assert.deepEqual(inTodaysLines(old), old);
}
