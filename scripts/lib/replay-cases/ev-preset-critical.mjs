import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // Here Showdown supplies the critical result on the move itself.
  // Both a direct ratio modifier and one installed on eating an item
  // are compatible with the same first strike.
  for (const [species, ability, move] of [
    ['Throh', 'Guts', 'Storm Throw'],
    ['Urshifu-Rapid-Strike', 'Unseen Fist', 'Surging Strikes'],
  ]) {
    const play = (item, atk) => played('gen9nationaldex', [
      [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
      [{ species, ability, moves: [move], item, evs: { hp: 4, atk }, nature: 'Adamant' }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
    const game = play('', 252);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    assert(game.observed.some(l => l.startsWith('|-crit|')));
    assert(r.events.some(e => e.damage));
    const attacker = r.pokemon.find(p => p.id === 'p2:0');
    for (const other of [game, play('Scope Lens', 248), play('Lansat Berry', 248)]) {
      assert(verifiedReplay(game.observed, other.observed).match);
      const [set] = other.sets[1];
      assert(attacker.contains(set.evs, set.nature, set.ivs));
      assert(r.equipment.get(attacker.id).items.includes(set.item || ''));
    }
    assert(!attacker.contains({ atk: 4 }, 'Modest', { atk: 0 }));
  }
};
