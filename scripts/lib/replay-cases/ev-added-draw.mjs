import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { sampler, verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The target's unannounced item can introduce a chance before
  // damage. At one draw it misses. At another the whole log agrees.
  const play = (item, seed) => played('gen9ou', [
    [{ species: 'Pelipper', ability: 'Drizzle', moves: ['Hurricane'],
      nature: 'Modest', evs: { spa: 252, spe: 252 } }],
    [{ species: 'Dondozo', ability: 'Water Veil', item, moves: ['Rest'],
      nature: 'Calm', evs: { hp: 252, spd: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, sampler(seed ^ 0x5eed).seed());
  const game = play('', 1), other = play('Utility Umbrella', 72);
  assert(verifiedReplay(game.observed, other.observed).match);
  assert(play('Utility Umbrella', 2).observed.some(l => l.startsWith('|-miss|')));
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  const target = r.pokemon.find(p => p.id === 'p2:0');
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(r.equipment.get(target.id).items.includes(set.item));
    assert(target.contains(set.evs, set.nature, set.ivs));
  }
  assert(!target.contains({}, 'Naughty', { spd: 0 }));
};
