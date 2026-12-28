import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // A hidden resistance Berry asks whether the target is still
  // standing. That check alone need not discard every damage row.
  const match = (item, spd, seed) => played('gen9ou', [
    [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Thunderbolt'], evs: { spa: 252, spe: 252 } }],
    [{ species: 'Vaporeon', ability: 'Water Absorb', moves: ['Haze'], item, nature: 'Calm', evs: { hp: 252, spd } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
  const game = match('', 252, 4), other = match('Focus Sash', 244, 1);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(set => ({ ...set, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete);
  assert.deepEqual(r.warnings, []);
  const kn = r.knowledge.get('p2:0');
  for (const battle of [game, other]) {
    const [set] = battle.sets[1];
    assert(r.equipment.get('p2:0').items.includes(set.item || ''));
    assert(acceptsEVs(kn, set.evs, set.nature, set.ivs || {}));
  }
  assert(!acceptsEVs(kn, { hp: 252, spd: 128 }, 'Calm', {}));
};
