import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Flygon', name: 'Arrow', shiny: true, ability: 'Levitate', moves: ['Protect'] },
      { species: 'Weavile', ability: 'Pressure', moves: ['Protect'] }],
    [{ species: 'Lucario', ability: 'Inner Focus', moves: ['Close Combat', 'Crunch', 'Toxic'],
      evs: { atk: 252, spe: 252 }, nature: 'Adamant' }],
  ], ['team 123', 'team 1'], [['move 1', 'move 3'], ['switch 3', 'move 1'], ['switch 3', ''], ['move 1', 'move 2']], 0);
  // Only the second disguise breaks. The real Flygon never takes the field.
  assert(game.observed.some(l => l.startsWith('|switch|p1a: Arrow|Flygon, F, shiny|')));
  const sets = [readOff(game)[0], game.sets[1]];
  const { built, work } = await searchReadings({ ...game, sets, known: [false, true], maxTrials: 18 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 3, String(work.rebuilds));
};
