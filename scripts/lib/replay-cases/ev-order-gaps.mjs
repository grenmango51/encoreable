import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const play = (first, second) => played('gen9ou', [
    [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Calm Mind'], nature: 'Serious', evs: { hp: 4, spe: first } }],
    [{ species: 'Ampharos', ability: 'Static', moves: ['Agility', 'Cotton Guard'], nature: 'Serious', evs: { hp: 4, spe: second } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 2']], 0, '1,2,3,1');
  const game = play(0, 8), other = play(8, 12);
  assert(verifiedReplay(game.observed, other.observed).match);
  const r = await inferSpreads({ ...game, known: [false, false] });
  assert(r.complete && !r.warnings.length);
  for (const { sets } of [game, other]) {
    for (const [s, [set]] of sets.entries()) {
      const target = r.pokemon.find(p => p.id === `p${s + 1}:0`);
      assert(target.contains(set.evs, set.nature, set.ivs || {}));
    }
  }
  // With the other IVs and nature fixed, the investment between
  // these two has no partner for both orders after the boost.
  const [first] = game.sets[0];
  const target = r.pokemon.find(p => p.id === 'p1:0');
  assert(!target.contains({ ...first.evs, spe: 4 }, first.nature, first.ivs || {}));
};
