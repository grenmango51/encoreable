import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // Both defences, the attack and the order split the items into
  // more than eight products. Equivalent products merge into two.
  const play = spe => played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: { hp: 252, spe: 252 }, moves: ['Flamethrower', 'Dragon Claw'] }],
    [{ species: 'Kingambit', ability: 'Defiant', evs: { hp: 4, spe, spd: 252 }, moves: ['Iron Head', 'Kowtow Cleave'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 1);
  const game = play(252), other = play(248);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  const kn = r.knowledge.get('p2:0');
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(acceptsEVs(kn, set.evs, set.nature, set.ivs));
  }
  const mixed = [{ hp: 4, spe: 68, spd: 60, atk: 28, spa: 28, def: 12 }, 'Bold',
    { atk: 10, spa: 11, hp: 14, def: 20, spd: 28, spe: 29 }];
  assert(acceptsEVs({ ...kn, axes: kn.axes.filter(a => a.branch == null) }, ...mixed));
  assert(!acceptsEVs(kn, ...mixed));
};
