import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The damage fits either ability. Against the faster target,
  // the nature needed by the weaker hit no longer fits the order.
  for (const spe of [0, 248]) {
    const play = (ability, nature, atk, seed) => played('gen9ou', [
      [{ species: 'Conkeldurr', ability: 'Guts', moves: ['Focus Energy'], evs: { hp: 252, spe }, nature: 'Jolly' }],
      [{ species: 'Conkeldurr', ability, nature, moves: ['Ice Punch'], evs: { atk, spe: 252 } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
    const game = play('Iron Fist', 'Jolly', 220, 4), other = play('Iron Fist', 'Jolly', 224, 4);
    const slower = play('Guts', 'Adamant', 252, 64);
    assert(verifiedReplay(game.observed, other.observed).match);
    assert.equal(verifiedReplay(game.observed, slower.observed).match, !spe);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { ability: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    const attacker = r.pokemon.find(p => p.id === 'p2:0');
    const { abilities } = r.equipment.get(attacker.id);
    for (const { sets } of spe ? [game, other] : [game, other, slower]) {
      const [set] = sets[1];
      assert(abilities.includes(set.ability));
      assert(attacker.contains(set.evs, set.nature, set.ivs));
    }
    assert.equal(abilities.includes('Guts'), !spe);
  }
};
