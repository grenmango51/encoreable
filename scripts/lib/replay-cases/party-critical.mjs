import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The second hit is critical after a Defence boost. Treating all
  // three as having read the same Defence puts Tyranitar second.
  const game = played('gen9ou', [
    [{ species: 'Fezandipiti', ability: 'Toxic Chain', moves: ['Beat Up'], evs: { atk: 252 } },
      { species: 'Tyranitar', ability: 'Sand Stream', moves: ['Protect'] },
      { species: 'Talonflame', ability: 'Flame Body', moves: ['Protect'] }],
    [{ species: 'Lucario', ability: 'Inner Focus', moves: ['Iron Defense'], evs: { spe: 252 }, nature: 'Timid' }],
  ], ['team 132', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,48');
  assert(game.observed.includes('|-crit|p2a: Lucario'));
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)), maxVariants: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(built.inputLog.includes('>p1 team 1, 3, 2'));
};
