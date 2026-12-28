import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played, readOff }) {
  const game = played('gen9doublesou', [
    [{ species: 'Slaking', ability: 'Truant', level: 5, moves: ['Bulk Up'] },
      { species: 'Muk-Alola', ability: 'Power of Alchemy', item: 'Ability Shield', moves: ['Curse'] }],
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Dragon Claw'] },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1']], 0);
  const { observed } = game;
  const at = observed.findIndex(l => l.endsWith('|Power of Alchemy'));
  assert(at > 0 && observed[at + 1].endsWith('|item: Ability Shield'), observed.slice(-16).join('\n'));
  const old = observed.with(at, '|-ability||Power of Alchemy');
  assert.deepEqual(inTodaysLines(old), observed);
  assert.deepEqual(inTodaysLines(observed), observed);
  const [[ally, holder]] = readOff(game);
  assert.equal(ally.ability, 'Truant');
  assert.equal(holder.ability, 'Power of Alchemy');
  assert.equal(holder.boxes.ability, 'read');
}
