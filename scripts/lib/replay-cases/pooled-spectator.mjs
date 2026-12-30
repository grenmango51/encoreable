import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { containsSpread } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, readOff }) => {
  // A delay item changes the guessed order before the hit can be
  // read. Ask about it on the hit, leaving both spreads open.
  const play = (item, hp, def, seed) => played('gen9championsnationaldex', [
    [{ species: 'Sharpedo', ability: 'Rough Skin', item, nature: 'Adamant',
      evs: { hp, def, atk: 32, spe: 34 - hp - def }, moves: ['Agility'] }],
    [{ species: 'Corviknight', ability: 'Pressure', item: 'Air Balloon', nature: 'Impish',
      evs: { hp: 32, def: 32, spd: 2 }, moves: ['Brave Bird'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,' + seed);
  const game = play('Chesto Berry', 2, 0, 4);
  const result = await inferSpreads({ ...game, sets: readOff(game), known: [false, false],
    budgetScale: 0.21, battleDate: '2026-12-20' });
  assert(result.complete);
  const target = result.pokemon.find(p => p.id === 'p1:0');
  assert(target.spreads < target.from);
  for (const other of [game, play('Shed Shell', 4, 6, 6), play('Muscle Band', 4, 6, 6)]) {
    assert.deepEqual(battleLines(other.observed), battleLines(game.observed));
    for (const [s, [set]] of other.sets.entries()) {
      const p = result.pokemon.find(p => p.id === `p${s + 1}:0`);
      assert(p.contains(set.evs, set.nature));
      assert(result.equipment.get(p.id).classes.some(c => c.items.includes(set.item) &&
        c.abilities.includes(set.ability) && containsSpread(c.knowledge, set.evs, set.nature)));
    }
  }
};
