import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';

export default async ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: { spe: 4 }, ivs: { atk: 0, spa: 0 }, moves: ['Earthquake', 'Earth Power'] }],
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Haze'], nature: 'Bold', evs: { hp: 252, def: 160, spd: 96 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 1);
  const result = await inferSpreads({ ...game, known: [true, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const kn = result.knowledge.get('p2:0'), set = game.sets[1][0];
  const ivs = Object.fromEntries(Object.keys(set.evs).map(stat => [stat, 31]));
  assert(acceptsEVs(kn, set.evs, set.nature, ivs));
  // With these other spreads each display (54%, then 20%) is
  // reachable separately, but none of the 256 pairs of rolls
  // reaches both. The planted spread has four such pairs.
  for (const def of [116, 120, 124]) {
    assert(!acceptsEVs(kn, { ...set.evs, hp: 228, def }, set.nature, ivs));
  }
};
