import assert from '../soft-assert.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The accuracy draw can miss. Showdown checks the user's HP as the
  // missed move returns. The landed hit still constrains Attack.
  const play = item => played('gen3ou', [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'], nature: 'Bold', evs: { hp: 252, def: 252 } }],
    [{ species: 'Aerodactyl', ability: 'Rock Head', moves: ['Rock Slide'], item,
      nature: 'Adamant', evs: { atk: 252, spe: 252 } }],
  ], ['move 1', 'move 1'], [], 1);
  const game = play('');
  assert(verifiedReplay(game.observed, play('Lum Berry').observed).match);
  const lead = game.sets[1][0];
  const result = await inferSpreads({ ...game, known: [true, false],
    sets: [game.sets[0], [{ ...lead, boxes: { item: 'assumed' } }]] });
  assert(result.complete && !result.warnings.length);
  const mon = result.pokemon.find(p => p.id === 'p2:0');
  assert(mon.contains(lead.evs, lead.nature, lead.ivs));
  assert(!mon.contains({ spe: 252 }, 'Modest', { atk: 0 }));
};
