import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { evSeeds, evSliders } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const play = ivs => played('gen9ou', [
    [{ species: 'Goodra', ability: 'Sap Sipper', moves: ['Dragon Claw', 'Dragon Pulse'], nature: 'Quiet',
      evs: { atk: 252, spa: 252 } }],
    [{ species: 'Zamazenta', ability: 'Dauntless Shield', moves: ['Rest'], nature: 'Bold',
      evs: { hp: 252, def: 252 }, ivs }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 1);
  const game = play({}), other = play({ hp: 31, atk: 29, def: 31, spa: 29, spd: 29, spe: 29 });
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, battleDate: '2026-03-08', sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  const target = r.pokemon.find(p => p.id === 'p2:0');
  const kn = r.knowledge.get(target.id);
  for (const stat of ['def', 'spd']) assert(kn.axes.some(a => a.stat === stat));
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(target.contains(set.evs, set.nature, set.ivs));
  }
  const [set] = other.sets[1];
  assert(!target.contains(set.evs, set.nature, { ...set.ivs, atk: 30 }));
  const seeds = evSeeds(kn, set.evs, set.nature, set.ivs);
  assert(seeds.length && seeds.every(s => target.contains(set.evs, s.nature, s.ivs)));
  const panel = evSliders(kn);
  const reach = panel.reach(set.evs);
  for (const [s, values] of Object.entries(panel.values)) {
    assert.equal(values.length, target.stats[s].count);
    assert(reach[s].includes(set.evs[s]));
  }
};
