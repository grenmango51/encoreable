import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { battleLines } from '../protocol.mjs';

// What a Pokemon still holds heals at the end of the turn, after the cost of a move. Only an item
// used up on the hit itself was once printed on the other side of it.
export default ({ played }) => {
  const { observed } = played('gen9nationaldex', [
    [{ species: 'Blacephalon', ability: 'Beast Boost', moves: ['Mind Blown'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] },
      { species: 'Toxapex', ability: 'Regenerator', item: 'Black Sludge', moves: ['Haze'], evs: { hp: 252, spd: 252 } }],
  ], ['team 1', 'team 12'], [['move 1', 'switch 2']], 0);
  const lines = battleLines(observed), cost = lines.findIndex(line => line.endsWith('[from] mindblown'));
  assert(lines[cost + 1].endsWith('[from] item: Black Sludge'), lines.join('\n'));
  assert.deepEqual(inTodaysLines(lines), lines);
};
