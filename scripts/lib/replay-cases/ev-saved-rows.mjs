import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The earlier attacks rule out enough stat rows that we can finish
  // the repeated attack too. A second item still gives the same log.
  const play = item => played('gen9nationaldex', [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'],
      nature: 'Calm', evs: { hp: 252, spd: 252 } }],
    [{ species: 'Nidoking', ability: 'Poison Point', item, nature: 'Modest',
      evs: { spa: 220, spe: 252 }, moves: ['Earth Power', 'Ice Beam', 'Flamethrower'] }],
  ], ['team 1', 'team 1'], [1, 2, 3, 1].map(n => ['move 1', 'move ' + n]), 1, '1,2,3,4');
  const game = play('');
  assert(verifiedReplay(game.observed, play('Expert Belt').observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed', ability: 'assumed' } }));
  const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(result.complete && !result.warnings.length);
  const attacker = result.pokemon.find(p => p.id === 'p2:0');
  const { items, abilities } = result.equipment.get(attacker.id);
  const actual = game.sets[1][0];
  assert(attacker.contains(actual.evs, actual.nature, actual.ivs));
  assert(abilities.includes(actual.ability) && items.includes(actual.item) && items.includes('Expert Belt'));
  assert(!attacker.contains({ spa: 136, spe: 252 }, 'Modest', { spa: 31 }));
  assert(!items.includes('Earth Plate') && !items.includes('Soft Sand'));
  assert(result.events.some(e => e.damage && e.turn === 4));
};
