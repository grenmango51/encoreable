import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // The lead leaves without breaking its disguise. When the teammate
  // enters, the exact HP shows this is a different Pokemon.
  const game = played('gen9ou', [
    [{ species: 'Zoroark-Hisui', gender: 'F', ability: 'Illusion', evs: { hp: 12 }, moves: ['Taunt'] },
      { species: 'Slowbro', gender: 'F', ability: 'Regenerator', moves: ['Calm Mind'] },
      { species: 'Great Tusk', ability: 'Protosynthesis', evs: { hp: 100 }, moves: ['Taunt'] }],
    [{ species: 'Blissey', gender: 'F', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 123', 'team 1'], [['switch 2', 'move 1'], ['switch 3', 'move 1']], -1);
  const entries = game.observed.filter(l => l.startsWith('|switch|p1a: Great Tusk|'));
  assert.equal(entries.length, 2);
  assert.notEqual(entries[0], entries[1]);
  const { built, work } = await searchReadings({ ...game, sets: readOff(game), known: [false, false], maxTrials: 2 });
  assert(built.report.complete);
  // The plain reading was not even tried.
  assert(work.rebuilds <= 2, String(work.rebuilds));
};
