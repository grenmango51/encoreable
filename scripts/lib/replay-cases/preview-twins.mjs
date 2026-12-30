import assert from 'node:assert/strict';
import { illusionSheetsFromLog } from '../replay-source.mjs';

export default async ({ played, readOff }) => {
  // The second teammate leads. Both readers must still associate
  // its name with the second preview slot.
  const game = played('gen9nationaldex@@@!speciesclause', [
    [{ name: 'First', species: 'Shroomish', ability: 'Poison Heal', gender: 'M', moves: ['Spore'] },
      { name: 'Second', species: 'Shroomish', ability: 'Poison Heal', gender: 'F', moves: ['Substitute'] },
      { species: 'Zoroark', ability: 'Illusion', moves: ['U-turn'] }],
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'] }],
  ], ['team 213', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 1']], 0);
  const names = team => team.map(m => m.name);
  const expected = names(game.sets[0]);
  assert.deepEqual(names(readOff(game)[0]), expected);
  assert.deepEqual(names(illusionSheetsFromLog(game.observed, game.formatid).p1.members), expected);
};
