import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';

// A move that hits two targets says something of the attacker's stat in an
// EV format too, through the reader the Stat Point formats use.
export default async ({ played }) => {
  const rest = [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }, { species: 'Umbreon', ability: 'Synchronize', moves: ['Protect'] }];
  const nature = 'Adamant', evs = { atk: 252, spe: 252 };
  const game = played('gen9doublesou', [
    [{ species: 'Torkoal', ability: 'Drought', moves: ['Iron Defense'] },
      { species: 'Glimmora', ability: 'Toxic Debris', moves: ['Iron Defense'] }, ...rest],
    [{ species: 'Lucario', ability: 'Justified', item: 'Leftovers', nature, evs, moves: ['Rock Slide'] },
      { species: 'Indeedee', ability: 'Inner Focus', moves: ['Protect'] }, ...rest],
  ], ['team 1234', 'team 1234'], [['move 1, move 1', 'move 1, move 1']], 1);
  const [ours, [lead, ...others]] = game.sets;
  // An item nobody has seen on its partner makes the engine keep a copy of the field, which reads everything on it.
  others[0] = { ...others[0], boxes: { item: 'assumed' } };
  const result = await inferSpreads({ ...game, sets: [ours, [{ ...lead, nature: '', evs: {}, ivs: undefined }, ...others]], known: [true, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const mon = result.pokemon.find(p => p.id === 'p2:0');
  assert(mon.contains(evs, nature));
  assert(!mon.contains({ spe: 252 }, 'Modest', { atk: 0 }));
  assert(mon.spreads < mon.from);
};
