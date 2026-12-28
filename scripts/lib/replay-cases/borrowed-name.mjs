import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // The disguise is the only appearance of the teammate whose name and shininess it copies.
  const game = played('gen9nationaldex', [
    [{ species: 'Zoroark', ability: 'Illusion', moves: ['Protect'] },
      { name: 'Cloud', species: 'Landorus-Therian', ability: 'Intimidate', shiny: true, moves: ['Protect'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.some(l => l.startsWith('|switch|p1a: Cloud|Landorus-Therian, M, shiny|')));
  const sets = readOff(game);
  sets[1] = game.sets[1];
  const { built } = await searchReadings({ ...game, sets, known: [false, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
