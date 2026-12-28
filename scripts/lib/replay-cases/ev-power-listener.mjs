import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // A type-specific item and an ability both affect the same event.
  // The other witness has a different item and an inactive ability.
  const play = (ability, item, atk) => played('gen9ou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Conkeldurr', ability, item, moves: ['Ice Punch'], evs: { atk }, nature: 'Adamant' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const read = async (game, other) => {
    assert(verifiedReplay(game.observed, other.observed).match);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed', ability: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    const attacker = r.pokemon.find(p => p.id === 'p2:0');
    const equipment = r.equipment.get(attacker.id);
    for (const { sets } of [game, other]) {
      const s = sets[1][0];
      assert(attacker.contains(s.evs, s.nature, s.ivs));
      assert(equipment.abilities.includes(s.ability));
      assert(equipment.items.includes(s.item));
    }
    assert(r.events.some(e => e.damage && e.turn === 1));
    assert(!attacker.contains({ hp: 4 }, 'Modest', { atk: 0 }));
    return equipment;
  };
  await read(play('Iron Fist', 'Never-Melt Ice', 252), play('Guts', 'Choice Band', 188));
  // With the stronger hit, no item or investment rescues the third ability.
  const high = await read(play('Iron Fist', 'Choice Band', 252), play('Sheer Force', 'Choice Band', 128));
  assert(!high.abilities.includes('Guts'));
};
