import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  const game = played('gen9ou', [
    [{ species: 'Slowking', ability: 'Oblivious', moves: ['Calm Mind'], evs: { hp: 196, spd: 4 } },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Kyurem', name: 'Winter', shiny: true, ability: 'Pressure', moves: ['Protect'] }],
    [{ species: 'Sableye', ability: 'Prankster', moves: ['Night Shade', 'Calm Mind'], evs: { spa: 252 } }],
  ], ['team 123', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 2']], 0);
  assert(game.observed.includes('|-damage|p1a: Slowking|74/100'));
  // This is the only time the teammate's appearance is shown.
  assert(game.observed.includes('|switch|p1a: Winter|Kyurem, shiny|100/100'));
  const sets = [readOff(game)[0], game.sets[1]];
  const { built, work } = await searchReadings({ ...game, sets, known: [false, true], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  // The missing announcement on entry changes the reading after
  // Slowking's HP has been fitted. That search need only run once.
  assert(work.rebuilds <= 14, String(work.rebuilds));
};
