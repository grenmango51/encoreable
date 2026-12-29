import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The second seed wins the critical draw with Scope Lens. The
  // simulator still prints the same non-critical hit in both games.
  const play = (item, atk, seed) => played('gen3ou', [
    [{ species: 'Cloyster', ability: 'Shell Armor', moves: ['Spikes'],
      nature: 'Impish', evs: { hp: 252, def: 252 } }],
    [{ species: 'Salamence', ability: 'Intimidate', moves: ['Earthquake'],
      nature: 'Adamant', item, evs: { atk, spe: 252 } }],
  ], ['move 1', 'move 1'], [], 1, '1,2,3,' + seed);
  const game = play('', 220, 4), other = play('Scope Lens', 216, 266);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  const attacker = r.pokemon.find(p => p.id === 'p2:0');
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(attacker.contains(set.evs, set.nature, set.ivs));
    assert(r.equipment.get(attacker.id).items.includes(set.item));
  }
  assert(!attacker.contains({ spe: 252 }, 'Adamant', { atk: 0 }));
};
