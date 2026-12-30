import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';

export default async ({ played, readOff, searchReplay, spare, bench }) => {
  // The guessed item and ability fit the earlier Aqua Jet. Changing
  // the ability to fit the later hits calls for both losing the item
  // and refitting the attacker's investment.
  const game = played('gen9championsbssregmd', [
    [{ species: 'Basculegion', ability: 'Adaptability', nature: 'Adamant', evs: { atk: 14 }, moves: ['Aqua Jet', 'Crunch', 'Last Respects'] }, spare, ...bench],
    [{ species: 'Corviknight', ability: 'Pressure', nature: 'Impish', evs: { hp: 30, def: 28 }, moves: ['Agility', 'Roost'] }, spare, ...bench],
  ], ['team 123', 'team 123'], [
    ['move 1', 'move 1'], ['move 2', 'move 1'], ['move 3', 'move 1'], ['move 3', 'move 2'], ['move 1', 'move 1'],
  ], 2, '9,2,3,4');
  const [hidden] = readOff(game);
  Object.assign(hidden[0], { moves: game.sets[0][0].moves, nature: 'Adamant', item: 'Mystic Water', ability: 'Swift Swim' });
  clearCensus();
  const result = await searchReplay({ ...game, sets: [hidden, game.sets[1]], known: [false, true], budgetScale: 0.01 });
  assert(result.built.report.complete, JSON.stringify([result.built.report.diffs, result.work.rebuilds]));
  // The orders reach some of the same unsuccessful edits. Each
  // still needs to follow up its own way to reach the final team.
  assert(takeCensus().counts['repeated edits reused'] > 0);
};
