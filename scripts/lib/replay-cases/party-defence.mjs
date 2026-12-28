import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The third hit takes more than the second, even though its party
  // member is weaker. With just one order the old guess stalls.
  const game = played('gen9ou', [
    [{ species: 'Maushold', ability: 'Friend Guard', moves: ['Beat Up'] },
      { species: 'Muk-Alola', ability: 'Poison Touch', moves: ['Protect'] },
      { species: 'Mudsdale', ability: 'Stamina', moves: ['Protect'] }],
    [{ species: 'Ceruledge', ability: 'Weak Armor', moves: ['Swords Dance'] }],
  ], ['team 132', 'team 1'], [['move 1', 'move 1']], 0);
  assert.equal(game.observed.filter(l => l === '|-unboost|p2a: Ceruledge|def|1').length, 3);
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)), maxVariants: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(built.inputLog.includes('>p1 team 1, 3, 2'));
};
