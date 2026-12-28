import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const mon = { species: 'Jolteon', ability: 'Volt Absorb', moves: ['Shadow Ball'] };
  const match = (item, evs, nature, seed) => played('gen9ou', [
    [{ ...mon, nature: 'Timid', evs: { spa: 252, spe: 252 } }],
    [{ ...mon, item, evs, nature }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
  const fast = match('Assault Vest', { spd: 252, spe: 252 }, 'Timid', 2);
  const bulky = match('Choice Scarf', { hp: 252, spd: 252 }, 'Calm', 51);
  assert(verifiedReplay(fast.observed, bulky.observed).match);
  const hidden = fast.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const result = await inferSpreads({ ...fast, sets: [fast.sets[0], hidden], known: [true, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  // The damage and order each admit an empty item slot in isolation.
  // Only these two items fit both on a single affordable spread.
  const items = result.equipment.get('p2:0').items;
  assert.deepEqual(items.slice().sort(), ['Assault Vest', 'Choice Scarf']);
  for (const { sets } of [fast, bulky]) {
    const [set] = sets[1];
    assert(acceptsEVs(result.knowledge.get('p2:0'), set.evs, set.nature, set.ivs || {}));
  }
};
