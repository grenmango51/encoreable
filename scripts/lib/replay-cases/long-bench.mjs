import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, bench }) => {
  const members = [...bench.slice(0, 4), ...[
    ['Espeon', 'Synchronize'], ['Glaceon', 'Ice Body'], ['Leafeon', 'Leaf Guard'], ['Sylveon', 'Cute Charm'],
    ['Vaporeon', 'Water Absorb'], ['Jolteon', 'Volt Absorb'], ['Flareon', 'Flash Fire'], ['Umbreon', 'Synchronize'],
  ].map(([species, ability]) => ({ species, ability, moves: ['Protect'] }))];
  const game = played('gen9nationaldex@@@maxteamsize=12', [members, members.slice(0, 1)],
    ['team 12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11', 'team 1'], [['move 1', 'move 1']], 0);
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)) });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert.equal(built.report.open[0].reduce((n, x) => n * x.length, 1), 39916800);
};
