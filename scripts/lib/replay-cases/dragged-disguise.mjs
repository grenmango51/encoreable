import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Both possible draws print Decidueye. The next turn reveals
  // who was dragged in, after the search has left the draw behind.
  const game = played('gen9ou', [
    [{ species: 'Hippowdon', ability: 'Sand Force', moves: ['Roar', 'Crunch'] }],
    [{ species: 'Hawlucha', ability: 'Unburden', moves: ['Swords Dance'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Decidueye', ability: 'Long Reach', moves: ['Leaf Blade'] }],
  ], ['team 1', 'team 123'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0, '2,2,3,4');
  assert(game.observed.some(l => l.startsWith('|drag|p2a: Decidueye|')));
  assert(game.observed.some(l => l.startsWith('|replace|p2a: Zoroark|')));
  const packedTeams = game.sets.map(t => Teams.pack(t));
  const { report } = await reconstruct({ ...game, packedTeams, maxVariants: 1, maxBacktracks: 0, maxDieBacktracks: 0 });
  assert(report.complete, JSON.stringify(report.diffs[0]));
};
