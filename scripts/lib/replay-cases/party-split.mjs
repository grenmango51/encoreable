import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // At the first strike Rotom has 83%, up from 62%. Reading the
  // strike as a gain puts Tyranitar ahead of Blissey.
  const game = played('gen9ou', [
    [{ species: 'Fezandipiti', ability: 'Technician', moves: ['Play Rough', 'Beat Up'], evs: { atk: 252 } },
      { species: 'Tyranitar', ability: 'Sand Stream', moves: ['Protect'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
    [{ species: 'Rotom-Wash', ability: 'Levitate', moves: ['Pain Split', 'Rain Dance'] }],
  ], ['team 132', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,1');
  assert(game.observed.includes('|-sethp|p2a: Rotom|83/100|[from] move: Pain Split'));
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)), maxVariants: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(built.inputLog.includes('>p1 team 1, 3, 2'));
};
