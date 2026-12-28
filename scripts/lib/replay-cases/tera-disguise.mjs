import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  const game = played('gen9ou', [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Protect'], teraType: 'Normal' },
      { species: 'Snorlax', ability: 'Thick Fat', moves: ['Protect'] },
      { species: 'Smeargle', ability: 'Own Tempo', moves: ['Protect'] }],
    [{ species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Close Combat'] }],
  ], ['team 123', 'team 1'], [['move 1 terastallize', 'move 1'], ['switch 3', 'move 1'], ['switch 3', '']], 0);
  assert(game.observed.includes('|-terastallize|p1a: Smeargle|Normal'));
  assert(game.observed.some(l => l.startsWith('|switch|p1a: Snorlax|') && l.includes(', tera:Normal')));
  const { built, work } = await searchReadings({ ...game, sets: readOff(game), known: [false, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 8, String(work.rebuilds));
};
