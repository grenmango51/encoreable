import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The simulator also calls the attacker's ability. In one battle
  // the move has a callback of its own, in the other the field does.
  for (const [species, ability, move, defender, defense, reply, otherAbility] of [
    ['Scizor', 'Technician', 'Knock Off', 'Gholdengo', 'Good as Gold', 'Recover', 'Swarm'],
    ['Samurott-Hisui', 'Sharpness', 'Razor Shell', 'Rillaboom', 'Grassy Surge', 'Swords Dance', 'Sharpness'],
  ]) {
    const play = (ability, atk) => played('gen9nationaldex', [
      [{ species: defender, ability: defense, moves: [reply], item: 'Leftovers', evs: { hp: 252, def: 252 }, nature: 'Bold' }],
      [{ species, ability, moves: [move], item: 'Choice Band', evs: { hp: 4, atk }, nature: 'Adamant' }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
    const game = play(ability, 252), other = play(otherAbility, 248);
    assert(verifiedReplay(game.observed, other.observed).match);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed', ability: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    assert(r.events.some(e => e.damage));
    const attacker = r.pokemon.find(p => p.id === 'p2:0');
    const gear = r.equipment.get(attacker.id);
    assert.deepEqual(gear.items, ['Choice Band']);
    for (const { sets } of [game, other]) {
      const [set] = sets[1];
      assert(attacker.contains(set.evs, set.nature, set.ivs));
      assert(gear.abilities.includes(set.ability));
    }
  }
};
