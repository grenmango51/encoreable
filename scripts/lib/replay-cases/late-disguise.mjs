import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The first entrance is in the open. On the second, the disguise
  // shows that the lead switched with the last member on turn one.
  const game = played('gen9nationaldex', [
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect'] },
      { species: 'Zoroark', ability: 'Illusion', moves: ['Protect'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] },
      { species: 'Dragonite', ability: 'Multiscale', moves: ['Protect'] }],
    [{ species: 'Weezing', ability: 'Neutralizing Gas', moves: ['Protect'] },
      { species: 'Magikarp', ability: 'Swift Swim', moves: ['Tackle'] }],
  ], ['team 1342', 'team 12'], [['switch 4', 'move 1'], ['switch 2', 'switch 2'], ['switch 2', 'move 1']], 0);
  assert.deepEqual(game.observed.filter(l => l.startsWith('|switch|p1')).map(l => l.split('|')[2]),
    ['p1a: Garchomp', 'p1a: Zoroark', 'p1a: Slowbro', 'p1a: Garchomp']);
  assert(game.observed.some(l => l.startsWith('|replace|p1a: Zoroark|')));
  const { report } = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)), maxVariants: 1, maxBacktracks: 0 });
  assert(report.complete, JSON.stringify(report.diffs[0]));
};
