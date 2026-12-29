import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // Here the type guard is on a stored stat modifier. The same
  // displayed loss can come from an inert item at maximum investment
  // or from the active item with less investment.
  for (const [species, ability, move, stat, nature, inert, active] of [
    ['Aerodactyl', 'Rock Head', 'Rock Slide', 'atk', 'Adamant', 'Black Belt', 'Hard Stone'],
    ['Alakazam', 'Synchronize', 'Psychic', 'spa', 'Modest', 'Charcoal', 'Twisted Spoon'],
  ]) {
    const play = (item, value) => played('gen3ou', [
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
      [{ species, ability, moves: [move], item, evs: { spe: 252, [stat]: value }, nature }],
    ], ['move 1', 'move 1'], [], 1);
    const game = play(inert, 252), other = play(active, 140);
    assert(verifiedReplay(game.observed, other.observed).match);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    assert(r.events.some(e => e.damage));
    assert(r.census.counts['EV inactive stat listeners'] > 0);
    const attacker = r.pokemon.find(p => p.id === 'p2:0');
    for (const { sets } of [game, other]) {
      const [set] = sets[1];
      assert(attacker.contains(set.evs, set.nature, set.ivs));
      assert(r.equipment.get(attacker.id).items.includes(set.item));
    }
  }
};
