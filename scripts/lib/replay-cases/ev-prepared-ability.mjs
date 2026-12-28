import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const play = (ability, atk) => played('gen9ou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Conkeldurr', ability, moves: ['Ice Punch'], evs: { atk }, nature: 'Adamant' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  // Two different preparations can reach the same high loss. At a
  // lower loss, the ability in the inert class must also survive.
  const read = async (game, other) => {
    assert(verifiedReplay(game.observed, other.observed).match);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { ability: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    const attacker = r.pokemon.find(p => p.id === 'p2:0');
    const { abilities } = r.equipment.get(attacker.id);
    for (const { sets } of [game, other]) {
      const s = sets[1][0];
      assert(attacker.contains(s.evs, s.nature, s.ivs));
      assert(abilities.includes(s.ability));
    }
    return abilities;
  };
  const high = await read(play('Iron Fist', 252), play('Sheer Force', 128));
  assert(!high.includes('Guts'));
  await read(play('Iron Fist', 4), play('Guts', 252));
};
