import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // Both abilities get through preparation identically. Only the
  // calculation itself distinguishes them. The slower target allows
  // the same damage under another ability and nature.
  for (const spe of [0, 248]) {
    const play = (ability, nature, atk, iv, seed) => played('gen9ou', [
      [{ species: 'Gallade', ability: 'Sharpness', moves: ['Swords Dance'], evs: { hp: 252, spe }, nature: 'Jolly' }],
      [{ species: 'Gallade', ability, nature, moves: ['Sacred Sword'], evs: { atk, spe: 252 }, ivs: { atk: iv } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
    const game = play('Sharpness', 'Jolly', 0, 11, 4), other = play('Steadfast', 'Adamant', 252, 31, 38);
    assert.equal(verifiedReplay(game.observed, other.observed).match, !spe);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { ability: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    assert(r.events.some(e => e.damage && e.turn === 1));
    const attacker = r.pokemon.find(p => p.id === 'p2:0');
    const { abilities } = r.equipment.get(attacker.id);
    for (const { sets } of spe ? [game] : [game, other]) {
      const [set] = sets[1];
      assert(abilities.includes(set.ability));
      assert(attacker.contains(set.evs, set.nature, set.ivs));
    }
    if (spe) assert.deepEqual(abilities, ['Sharpness']);
  }
};
