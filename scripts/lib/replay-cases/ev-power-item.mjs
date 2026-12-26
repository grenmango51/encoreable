import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';

export default async ({ played }) => {
  // The first holder really does use its type-specific power boost.
  // A full table for every other type exhausts the allowance before
  // the third attacker, whose hit identifies its item.
  const game = played('gen9ou', [
    [{ species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] }],
    [{ species: 'Donphan', ability: 'Sturdy', nature: 'Adamant', evs: { atk: 252 }, item: 'Silk Scarf', moves: ['Rapid Spin'] },
      { species: 'Great Tusk', ability: 'Protosynthesis', nature: 'Modest', moves: ['Rapid Spin'] },
      { species: 'Excadrill', ability: 'Mold Breaker', nature: 'Adamant', evs: { atk: 252 }, item: 'Choice Band', moves: ['Rapid Spin'] }],
  ], ['team 1', 'team 123'], ['move 1', 'switch 2', 'move 1', 'switch 3', 'move 1'].map(m => ['move 1', m]), 1);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  for (const [i, real] of game.sets[1].entries()) {
    const source = r.pokemon.find(p => p.id === 'p2:' + i);
    assert(source.contains(real.evs, real.nature, real.ivs));
    if (real.item) assert(r.equipment.get(source.id).items.includes(real.item));
  }
  assert(r.events.some(e => e.damage && e.turn === 5));
  assert.deepEqual(r.equipment.get('p2:2').items, ['Choice Band']);
};
