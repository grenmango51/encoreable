import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  const game = played('gen9ou', [
    [{ species: 'Zorua', ability: 'Illusion', moves: ['Foul Play', 'Protect'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Meowscarada', ability: 'Protean', moves: ['Brick Break'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
    [{ species: 'Dusclops', ability: 'Pressure', moves: ['Haze'] }],
  ], ['team 3214', 'team 1'], [['move 1', 'move 1'], ['switch 4', 'move 1'], ['switch 3', 'move 1'], ['move 1', 'move 1']], 0);
  const sets = readOff(game);
  sets[1] = game.sets[1];
  // A move shared by the apparent user and both disguisers.
  // Only the apparent user's first attack announced an ability.
  assert.equal(game.observed.filter(l => l.includes('[from] ability: Protean')).length, 1);
  const result = await searchReadings({ ...game, sets, known: [false, true], maxTrials: 8 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
  for (const set of result.sets[0]) assert(!set.boxes.shownMoves.includes('Foul Play'));
};
