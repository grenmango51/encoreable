import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs, evSets } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // A prepared hit can fit the public percentage at two different
  // maxima. The item needed at one maximum changes the earlier order.
  const play = (item, spe, hp, seed) => played('gen9ou', [
    [{ species: 'Infernape', ability: 'Blaze', moves: ['Grass Knot'], nature: 'Timid', evs: { spa: 252, spe: 252 } }],
    [{ species: 'Jolteon', ability: 'Volt Absorb', item, moves: ['Shadow Ball'], evs: { spe, hp, spd: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
  const game = play('Assault Vest', 252, 0, 106);
  const other = play('Choice Scarf', 0, 252, 7);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  const kn = JSON.parse(JSON.stringify(r.knowledge.get('p2:0')));
  for (const { sets } of [game, other]) {
    const s = sets[1][0];
    assert(acceptsEVs(kn, s.evs, s.nature, s.ivs));
    assert(r.equipment.get('p2:0').items.includes(s.item));
  }
  const mixed = { hp: 0, spd: 252, spe: 0 };
  assert(!acceptsEVs(kn, mixed, 'Serious', {}));
  const apart = { ...kn, axes: kn.axes.filter(a => a.branch == null) };
  assert(acceptsEVs(apart, mixed, 'Serious', {}));
  assert(evSets(kn) < evSets(apart));
};
