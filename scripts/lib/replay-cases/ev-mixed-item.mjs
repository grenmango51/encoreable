import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';
import { acceptsEVs } from '../inference/evs.mjs';

export default async ({ played }) => {
  const match = (item, atk, spa, seed, ivs) => played('gen3ou', [
    [{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'], evs: { hp: 252, def: 252 } }],
    [{ species: 'Salamence', ability: 'Intimidate', moves: ['Dragon Claw', 'Earthquake'], item, evs: { atk, spa, spe: 4 }, ivs }],
  ], ['move 1', 'move 1'], [['move 1', 'move 2']], 1, '1,2,3,' + seed);
  const game = match('Dragon Fang', 144, 4, 4);
  const other = match('Soft Sand', 84, 56, 1, { atk: 0 });
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete);
  assert.deepEqual(r.warnings, []);
  const kn = r.knowledge.get('p2:0');
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(r.equipment.get('p2:0').items.includes(set.item));
    assert(acceptsEVs(kn, set.evs, set.nature, set.ivs || {}));
  }
  // Speed does not distinguish the two offensive items. The two
  // attacks still cannot each use a different one.
  const mixed = [{ atk: 0, spa: 32, spe: 4 }, 'Serious', { atk: 0, spa: 0 }];
  assert(acceptsEVs({ ...kn, axes: undefined }, ...mixed));
  assert(!acceptsEVs(kn, ...mixed));
};
