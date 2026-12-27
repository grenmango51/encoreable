import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs, evReach, evSeeds, evSets, evSummary, evValues, moveEV } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const match = (item, spa, spe, seed) => played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: { hp: 252, spe: 252 }, moves: ['Swords Dance'] }],
    [{ species: 'Floatzel', ability: 'Water Veil', item, nature: 'Modest', evs: { spa, spe }, moves: ['Surf'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
  const game = match('Mystic Water', 4, 252, 4);
  const other = match('Choice Scarf', 168, 0, 1);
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
  // Neither item explains the low Special Attack and low Speed together.
  assert(!acceptsEVs(kn, { spa: 4, spe: 0 }, 'Modest', {}));
  const apart = { ...kn, axes: kn.axes.filter(a => !a.given) };
  assert(acceptsEVs(apart, { spa: 4, spe: 0 }, 'Modest', {}));
  assert(evSets(kn) < evSets(apart));
  assert(evSummary(kn).spreads < evSummary(apart).spreads);
  const values = evValues(kn);
  const start = { hp: 0, atk: 0, def: 0, spa: 4, spd: 0, spe: 252 };
  assert(!evReach(kn, values, start).spe.includes(0));
  const { spread } = moveEV(kn, values, start, 'spe', 0);
  assert(spread.spa > start.spa);
  const seeds = evSeeds(kn, spread, 'Modest');
  assert(seeds.length && seeds.every(s => acceptsEVs(kn, spread, s.nature, s.ivs)));
};
