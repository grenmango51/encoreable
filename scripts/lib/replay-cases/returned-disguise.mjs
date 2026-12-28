import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The replacement came from the back. The fainted lead now occupies
  // that spot, and after being healed it can supply the disguise again.
  const game = played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', level: 1, moves: ['Swords Dance'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Protect'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] },
      { species: 'Pawmot', ability: 'Iron Fist', moves: ['Revival Blessing'] }],
    [{ species: 'Dragonite', ability: 'Multiscale', moves: ['Ice Spinner', 'Dragon Dance'] }],
  ], ['team 1234', 'team 1'], [['move 1', 'move 1'], ['switch 4', ''], ['move 1', 'move 2'],
    ['switch 4', ''], ['switch 2', 'move 1']], 0);
  assert(game.observed.some(l => l.startsWith('|-heal|p1: Garchomp|')));
  assert(game.observed.some(l => l.startsWith('|replace|p1a: Zoroark|')));
  const { report } = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)), maxVariants: 1, maxBacktracks: 0 });
  assert(report.complete, JSON.stringify(report.diffs[0]));
};
