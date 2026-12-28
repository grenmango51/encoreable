import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs, evSets } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const match = (item, spe, hp, seed) => played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: { spa: 252, spe: 252 }, nature: 'Timid', moves: ['Flamethrower'] }],
    [{ species: 'Jolteon', ability: 'Volt Absorb', evs: { hp, spd: 252, spe }, item, moves: ['Shadow Ball'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
  const game = match('Assault Vest', 252, 0, 106), other = match('Choice Scarf', 0, 252, 112);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const kn = JSON.parse(JSON.stringify(result.knowledge.get('p2:0')));
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(acceptsEVs(kn, set.evs, set.nature, set.ivs || {}));
    assert(result.equipment.get('p2:0').items.includes(set.item));
  }
  // With the same defence both times, it is the low maximum
  // that cannot account for this loss under the item the order needs.
  const mixed = { hp: 0, spd: 252, spe: 0 };
  const apart = { ...kn, axes: kn.axes.filter(a => a.branch == null) };
  assert(acceptsEVs(apart, mixed, 'Serious', {}));
  assert(!acceptsEVs(kn, mixed, 'Serious', {}));
  assert(evSets(kn) < evSets(apart));
  // Speed alone can allow different items for the outgoing and
  // incoming hits. A low Special Attack needs its own boost, which
  // cannot share the item slot with the one that explains this loss.
  const spread = { spe: 156, spd: 156 };
  assert(acceptsEVs(apart, spread, 'Adamant', { spa: 0 }));
  assert(!acceptsEVs(kn, spread, 'Adamant', { spa: 0 }));
  assert(acceptsEVs(kn, spread, 'Adamant', { spa: 18 }));
};
