import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Weezing', ability: 'Neutralizing Gas', moves: ['Protect'] },
      { species: 'Magikarp', ability: 'Swift Swim', moves: ['Tackle'] }],
    [{ species: 'Zoroark', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] },
      { species: 'Dragonite', ability: 'Multiscale', moves: ['Protect'] },
      { species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect'] }],
  ], ['team 12', 'team 1243'], [['switch 2', 'switch 2'], ['move 1', 'switch 4'], ['move 1', 'switch 2']], 0);
  const enters = game.observed.filter(l => l.startsWith('|switch|p2'));
  assert.deepEqual(enters.map(l => l.split('|')[2]), ['p2a: Zoroark', 'p2a: Slowbro', 'p2a: Dragonite', 'p2a: Slowbro']);
  assert(game.observed.findIndex(l => l.includes('|Neutralizing Gas')) > game.observed.indexOf(enters[0]));
  assert(game.observed.some(l => l.startsWith('|replace|p2a: Zoroark|')));
  const { report } = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)), maxVariants: 1, maxBacktracks: 0 });
  assert(report.complete, JSON.stringify(report.diffs[0]));
};
