import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Either user knows the lead's last move. Only the return of
  // the injured second user tells which one had already fainted.
  const game = played('gen9ou', [
    [{ species: 'Zoroark', ability: 'Illusion', moves: ['Memento', 'Swords Dance', 'Substitute'] },
      { species: 'Zorua-Hisui', ability: 'Illusion', moves: ['Memento'] },
      { species: 'Pikachu', ability: 'Static', moves: ['Protect'] },
      { species: 'Kingambit', ability: 'Supreme Overlord', moves: ['Swords Dance', 'Substitute'] }],
    [{ species: 'Slowking', ability: 'Regenerator', moves: ['Calm Mind', 'Surf'] }],
  ], ['team 2134', 'team 1'], [['move 1', 'move 1'], ['switch 2', ''], ['move 3', 'move 2'],
    ['switch 3', 'move 1'], ['switch 3', 'move 2']], 0);
  assert(game.observed.some(l => l.startsWith('|replace|p1a: Zoroark|')));
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)),
    guessed: ['p1'], fixedReadings: true, stopAtMismatch: true, maxProbes: 100 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
