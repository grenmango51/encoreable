import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { sampler, verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // At the draw used by the rebuild, the hidden item turns a hit into
  // a miss. A different draw with that very item reproduces the hit.
  const play = (item, seed) => played('gen9doublesou', [
    [{ species: 'Gallade', ability: 'Sharpness', moves: ['Sacred Sword'], nature: 'Adamant', evs: { atk: 252 } },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Protect'] }],
    [{ species: 'Dondozo', ability: 'Unaware', item, moves: ['Rain Dance'], nature: 'Bold', evs: { hp: 252, def: 252 } },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 1, sampler(seed ^ 0x5eed).seed());
  const game = play('', 25), other = play('Bright Powder', 20);
  assert(play('Bright Powder', 25).observed.some(line => line.startsWith('|-miss|')));
  assert(verifiedReplay(game.observed, other.observed).match);
  const [lead, partner] = game.sets[1];
  const hidden = [{ ...lead, boxes: { item: 'assumed' } }, partner];
  const r = await inferSpreads({ ...game, sampleSeed: 25, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  const defender = r.pokemon.find(p => p.id === 'p2:0');
  assert(defender.contains(lead.evs, lead.nature, lead.ivs));
  assert(r.equipment.get(defender.id).items.includes(other.sets[1][0].item));
  assert(!defender.contains({}, 'Mild', { def: 0 }));
};
