import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // Both disguisers can choose the move. The first is too strong
  // even though the replay never names either one.
  const game = played('gen9ou', [
    [{ species: 'Zoroark', ability: 'Illusion', moves: ['Nasty Plot', 'U-turn'] },
      { species: 'Zorua-Hisui', nature: 'Timid', ivs: { atk: 0 }, ability: 'Illusion', moves: ['U-turn'] },
      { species: 'Bronzong', ability: 'Levitate', moves: ['Stealth Rock'] }],
    [{ species: 'Donphan', nature: 'Impish', evs: { hp: 252, def: 252 }, ability: 'Sturdy', moves: ['Stealth Rock'] }],
  ], ['team 213', 'team 1'], [['move 1', 'move 1'], ['switch 3', '']], 0, '1,2,3,7');
  const sets = readOff(game);
  sets[1] = game.sets[1];
  Object.assign(sets[0][1], { nature: 'Timid', ivs: { atk: 0 } });
  const result = await searchReadings({ ...game, sets, known: [false, true], maxTrials: 3 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
  for (const set of result.sets[0].slice(0, 2)) assert(!set.boxes.shownMoves.includes('U-turn'));
};
