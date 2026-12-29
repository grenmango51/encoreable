import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs, evSets } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // A prepared attack on an exact target and the order on that turn
  // can each be explained by either of two very different items.
  const play = (item, spa, spe, hits = 1) => played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: { hp: 252, spe: 252 }, moves: ['Swords Dance'] }],
    [{ species: 'Infernape', ability: 'Blaze', nature: 'Modest', item, evs: { spa, spe }, moves: ['Grass Knot'] }],
  ], ['team 1', 'team 1'], Array(hits).fill(['move 1', 'move 1']), 1);
  const game = play('Miracle Seed', 4, 252);
  const other = play('Choice Scarf', 208, 0);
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
  // Combining the low investments requires both items at once.
  const mixed = { spa: 4, spe: 0 };
  assert(!acceptsEVs(kn, mixed, 'Modest', {}));
  const apart = { ...kn, axes: kn.axes.filter(a => !a.by) };
  assert(acceptsEVs(apart, mixed, 'Modest', {}));
  assert(evSets(kn) < evSets(apart));

  // A second hit can skip stat inputs previously excluded under a
  // named item. The other item still has its own surviving inputs.
  const twice = play('Miracle Seed', 4, 252, 2), scarf = play('Choice Scarf', 200, 0, 2);
  assert(verifiedReplay(twice.observed, scarf.observed).match);
  const repeat = await inferSpreads({ ...twice, sets: [twice.sets[0], hidden], known: [true, false] });
  assert(repeat.complete && !repeat.warnings.length);
  assert(repeat.census.counts['EV stat rows already excluded by equipment'] > 0);
  for (const { sets } of [twice, scarf]) {
    const [set] = sets[1];
    assert(acceptsEVs(repeat.knowledge.get('p2:0'), set.evs, set.nature, set.ivs));
    assert(repeat.equipment.get('p2:0').items.includes(set.item));
  }
};
