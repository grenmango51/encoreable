import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { sampler, verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The target's alternative ability makes Showdown skip a draw.
  // The same damage then comes from a different position in the dice.
  const play = (ability, seed) => played('gen9ou', [
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['Drill Peck'],
      nature: 'Adamant', evs: { atk: 252, spe: 252 } }],
    [{ species: 'Golurk', ability, moves: ['Iron Defense'],
      nature: 'Bold', evs: { hp: 252, def: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, sampler(seed ^ 0x5eed).seed());
  const game = play('Iron Fist', 1), other = play('No Guard', 7);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { ability: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  const target = r.pokemon.find(p => p.id === 'p2:0');
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(r.equipment.get(target.id).abilities.includes(set.ability));
    assert(target.contains(set.evs, set.nature, set.ivs));
  }
  assert(!target.contains({}, 'Mild', { def: 0 }));
};
