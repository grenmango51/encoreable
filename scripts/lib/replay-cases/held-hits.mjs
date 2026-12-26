import assert from '../soft-assert.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, readOff }) => {
  const match = (item, spa, seed) => played('gen3ou', [
    [{ species: 'Starmie', ability: 'Natural Cure', item, nature: 'Modest', moves: ['Surf', 'Psychic'], evs: { spa } }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Defense Curl'], evs: { hp: 252, spd: 252 } }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 2, '1,2,3,' + seed);
  // Both items can account for either loss separately. Only one
  // can account for both at a single Special Attack. An empty slot also fits.
  const game = match('', 100, 29);
  const boosted = match('Mystic Water', 84, 50);
  assert(verifiedReplay(game.observed, boosted.observed).match);
  const result = await inferSpreads({ ...game, sets: [readOff(game)[0], game.sets[1]], known: [false, true] });
  assert(result.complete && !result.warnings.length);
  const p = result.pokemon.find(p => p.id === 'p1:0');
  const { items } = result.equipment.get(p.id);
  for (const other of [game, boosted]) {
    const set = other.sets[0][0];
    assert(items.includes(set.item || ''));
    assert(p.contains(set.evs, set.nature, set.ivs));
  }
  assert(!items.includes('Twisted Spoon'));
};
