import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // A second attack on the same target separates the flinch draw
  // from its announcement. Three damage rolls must still match.
  const game = played('gen9doublesou', [
    [{ species: 'Gastrodon', ability: 'Storm Drain', item: "King's Rock", moves: ['Surf'], evs: { hp: 252, spe: 252 } },
     { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Garganacl', ability: 'Purifying Salt', moves: ['Salt Cure'] },
     { species: 'Murkrow', ability: 'Prankster', moves: ['Substitute'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 2, move 1']], 0, '1,2,3,18');
  assert(game.observed.includes('|-start|p1b: Slowbro|Salt Cure'));
  assert(game.observed.includes('|cant|p1b: Slowbro|flinch'));
  const { report } = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)),
    maxVariants: 4, maxProbes: 16, maxBacktracks: 0, maxDieBacktracks: 0, stopAtMismatch: true, directed: 0.03 });
  assert(report.complete, JSON.stringify(report.diffs[0]));
};
