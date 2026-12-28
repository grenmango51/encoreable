import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // Nine appearances under the same name before the real one
  // enters. Trying one disguise at a time exhausts the readings.
  const game = played('gen9ou', [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] },
      { species: 'Kyurem', ability: 'Pressure', moves: ['Protect'] }],
    [{ species: 'Lucario', ability: 'Inner Focus', moves: ['Swords Dance'] }],
  ], ['team 123', 'team 1'], [...Array.from({ length: 17 }, () => ['switch 2', 'move 1']), ['switch 3', 'move 1']], 0);
  assert.equal(game.observed.filter(l => l.startsWith('|switch|p1a: Kyurem|')).length, 10);
  assert.equal(game.observed.filter(l => l === '|-ability|p1a: Kyurem|Pressure').length, 1);
  const sets = [readOff(game)[0], game.sets[1]];
  const { built } = await searchReadings({ ...game, sets, known: [false, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
