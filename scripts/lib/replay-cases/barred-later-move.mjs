import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

// The one that is blown out had chosen something still slower, which the item it is guessed
// to hold keeps it from (Assault Vest, or a Choice item after another move).
export const battles = ['Assault Vest', 'Choice Specs'].map(item => ({
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Slowking-Galar', ability: 'Regenerator', moves: ['Future Sight', 'Trick Room'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
    [{ species: 'Skarmory', ability: 'Sturdy', moves: ['Whirlwind', 'Iron Defense'] }],
  ],
  lead: ['team 12', 'team 1'], choices: [['move 1', 'move 2'], ['move 2', 'move 1'], ['move 1', 'move 2']],
  guess: ([[king]]) => { Object.assign(king, { item, moves: ['Future Sight', ...king.boxes.standIns] }); },
  most: 120,
}));

export default () => {
  // Until 14 March 2024 an immunity came before what an Upper Hand asks of its target.
  const told = (day, entered) => [`|t:|${Date.UTC(2024, 2, day) / 1000}`, '|turn|3', ...(entered ? ['|switch|p1a: Gengar|Gengar, M|100/100'] : []),
    '|move|p2a: Lucario|Upper Hand|p1a: Gengar', '|-immune|p1a: Gengar'];
  assert.deepEqual(inTodaysLines(told(12, true)).slice(-2), ['|move|p2a: Lucario|Upper Hand||[still]', '|-fail|p2a: Lucario']);
  for (const [day, entered] of [[12, false], [20, true]]) assert.deepEqual(inTodaysLines(told(day, entered)).slice(-2), told(day, entered).slice(-2));
};
