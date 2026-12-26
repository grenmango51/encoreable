import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';

export default async ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Earthquake', 'Flamethrower'],
      evs: { atk: 160, spa: 180, spe: 100 } }],
    [{ species: 'Umbreon', ability: 'Synchronize', item: 'Leftovers', moves: ['Moonlight', 'Mean Look'],
      nature: 'Bold', evs: { hp: 252, def: 128, spd: 128 } }],
  ], ['team 1', 'team 1'], [[1, 2], [2, 2], [2, 1], [1, 2], [2, 2], [1, 1]].map(pair => pair.map(i => 'move ' + i)), 1, '1,2,3,1');
  const result = await inferSpreads({ ...game, known: [true, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const kn = JSON.parse(JSON.stringify(result.knowledge.get('p2:0'))), set = game.sets[1][0];
  assert(acceptsEVs(kn, set.evs, set.nature, set.ivs || {}));
  // Individually the two hit histories leave 70 SpD and 45 Defence values.
  assert(kn.initialStats.def.count <= 39);
  assert(kn.initialStats.spd.count <= 30);
};
