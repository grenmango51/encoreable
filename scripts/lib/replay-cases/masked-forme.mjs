import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // Only the disguise shows which forme the wildcard in preview stands for.
  const game = played('gen9ou', [
    [{ species: 'Slowking', ability: 'Oblivious', moves: ['Calm Mind'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Dudunsparce-Three-Segment', name: 'Three', shiny: true, gender: 'F', ability: 'Serene Grace', moves: ['Protect'] }],
    [{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Body Slam'] }],
  ], ['team 123', 'team 1'], [['switch 2', 'move 1']], 0);
  assert(game.observed.includes('|poke|p1|Dudunsparce-*, F|'));
  assert(game.observed.includes('|switch|p1a: Three|Dudunsparce-Three-Segment, F, shiny|100/100'));
  assert(game.observed.includes('|-immune|p1a: Three'));
  const sets = [readOff(game)[0], game.sets[1]];
  const { built } = await searchReadings({ ...game, sets, known: [false, true], maxTrials: 2 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
