import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The target heals back to full. Only the exact HP immediately
  // after the hit distinguishes these attacks from weaker ones.
  const play = (item, spa) => played('gen9ou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], evs: { hp: 252, spd: 252 }, nature: 'Calm' }],
    [{ species: 'Infernape', ability: 'Blaze', item, moves: ['Grass Knot'], evs: { hp: 252, spa }, nature: 'Modest' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const game = play('Miracle Seed', 252);
  const other = play('Choice Specs', 24);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  const attacker = r.pokemon.find(p => p.id === 'p2:0');
  for (const { sets } of [game, other]) {
    const s = sets[1][0];
    assert(attacker.contains(s.evs, s.nature, s.ivs));
    assert(r.equipment.get(attacker.id).items.includes(s.item));
  }
  assert(!attacker.contains({ hp: 252 }, 'Adamant', { spa: 0 }));
};
