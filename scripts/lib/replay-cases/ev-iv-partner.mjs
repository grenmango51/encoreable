import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { evSeeds } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const play = ivs => played('gen9ou', [
    [{ species: 'Haxorus', ability: 'Rivalry', moves: ['Dragon Claw'], nature: 'Adamant', evs: { atk: 252, spe: 252 } }],
    [{ species: 'Ting-Lu', ability: 'Vessel of Ruin', moves: ['Rest'], nature: 'Bold', evs: { hp: 252, def: 252 }, ivs }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const game = play({}), other = play({ atk: 30, spa: 0, spd: 11 });
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, battleDate: '2026-03-08', sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  const target = r.pokemon.find(p => p.id === 'p2:0');
  const kn = r.knowledge.get(target.id);
  assert.equal(kn.link.stat, 'def');
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(target.contains(set.evs, set.nature, set.ivs));
  }
  const [set] = other.sets[1];
  assert(!target.contains(set.evs, set.nature, { ...set.ivs, spe: 30 }));
  const seeds = evSeeds(kn, set.evs, set.nature, set.ivs);
  assert(seeds.length && seeds.every(s => target.contains(set.evs, s.nature, s.ivs)));
};
