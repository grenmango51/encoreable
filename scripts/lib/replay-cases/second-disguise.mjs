import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Both appear first as Garchomp, then as Scizor. Only the third
  // disguise is never broken, and the user leaves without moving.
  const game = played('gen9nationaldex', [
    [{ species: 'Zorua', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Scizor', ability: 'Technician', moves: ['Protect'] },
      { species: 'Garchomp', ability: 'Rough Skin', level: 1, moves: ['Protect'] }],
    [{ species: 'Swinub', ability: 'Oblivious', moves: ['Ice Shard'] }],
  ], ['team 1234', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 1'], ['switch 4', 'move 1'],
    ['switch 4', ''], ['switch 2', 'move 1']], 0);
  assert.deepEqual(game.observed.filter(l => l.startsWith('|switch|p1')).map(l => l.split('|')[2]),
    ['p1a: Garchomp', 'p1a: Garchomp', 'p1a: Garchomp', 'p1a: Scizor', 'p1a: Scizor']);
  assert.equal(game.observed.filter(l => l.startsWith('|replace|p1')).length, 3);
  const { report } = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)), maxVariants: 1, maxBacktracks: 0 });
  assert(report.complete, JSON.stringify(report.diffs[0]));
};
