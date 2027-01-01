import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // Both disguisers can choose this move. The target's immunity
  // on the next action distinguishes them.
  const game = played('gen9nationaldex', [
    [{ species: 'Zorua', ability: 'Illusion', moves: ['Shadow Ball'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Shadow Ball'] },
      { species: 'Ogerpon-Wellspring', ability: 'Water Absorb', item: 'Wellspring Mask', moves: ['Ivy Cudgel'] }],
    [{ species: 'Garganacl', ability: 'Purifying Salt', moves: ['Body Slam'] }],
  ], ['team 213', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.includes('|-immune|p1a: Ogerpon'));
  const sets = readOff(game);
  sets[1] = game.sets[1];
  const result = await searchReadings({ ...game, sets, known: [false, true], maxTrials: 8 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
  for (const set of result.sets[0]) assert(!set.boxes.shownMoves.includes('Shadow Ball'));
};
