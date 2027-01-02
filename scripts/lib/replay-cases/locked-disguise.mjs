import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // The simulator rejects the disguise user's second choice under
  // a guessed lock. Only the displayed name belongs to its teammate.
  const game = played('gen9ou', [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Flamethrower', 'Shadow Ball'] },
      { species: 'Cinccino', ability: 'Cute Charm', moves: ['Tidy Up'] }],
    [{ species: 'Amoonguss', ability: 'Regenerator', moves: ['Synthesis'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2']], 0);
  assert(game.observed.includes('|move|p1a: Cinccino|Shadow Ball|p2a: Blissey'));
  const sets = [readOff(game)[0], game.sets[1]];
  sets[0][0].item = 'Choice Scarf';
  const { built } = await searchReadings({ ...game, sets, known: [false, true], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
