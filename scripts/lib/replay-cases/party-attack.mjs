import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The attacker's drop was announced before turn one. The critical
  // hit belongs to the weaker Pelipper even though it takes more HP.
  const game = played('gen9ou', [
    [{ species: 'Weavile', ability: 'Pressure', moves: ['Beat Up'], evs: { atk: 252 }, nature: 'Adamant' },
      { species: 'Pelipper', ability: 'Keen Eye', moves: ['Protect'] },
      { species: 'Ceruledge', ability: 'Flash Fire', moves: ['Protect'] },
      { species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect'] },
      { species: 'Salamence', ability: 'Intimidate', moves: ['Protect'] }],
    [{ species: 'Staraptor', ability: 'Intimidate', moves: ['Endure'], evs: { hp: 252, def: 4 }, nature: 'Bold' }],
  ], ['team 12345', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,20');
  assert(game.observed.includes('|-unboost|p1a: Weavile|atk|1'));
  assert(game.observed.includes('|-crit|p2a: Staraptor'));
  const first = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)), maxVariants: 1 });
  assert(first.report.complete, JSON.stringify(first.report.diffs[0]));
};
