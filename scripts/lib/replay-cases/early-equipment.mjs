import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // Magic Guard also fits the switch. Replacing it with Unaware
  // exposes hazard damage unless the holder has Boots. Showdown checks
  // those on entry, before Unaware acts on the following attack.
  const game = played('gen9ou', [
    [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'], evs: { hp: 252, def: 252 } },
    { species: 'Clefable', ability: 'Unaware', item: 'Heavy-Duty Boots', nature: 'Calm', moves: ['Wish', 'Flamethrower'] }],
    [{ species: 'Bronzong', ability: 'Levitate', nature: 'Sassy', moves: ['Calm Mind', 'Psychic', 'Stealth Rock'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 3'], ['switch 2', 'move 1'], ['move 2', 'move 1']], 0, '1,2,3,160');
  const result = await inferSpreads({ ...game, sets: readOff(game), battleDate: '2026-12-07', known: [false, false] });
  assert(result.complete && !result.warnings.length);
  const { items, abilities } = result.equipment.get('p1:1');
  assert(items.includes('Heavy-Duty Boots'));
  assert(abilities.includes('Unaware'));
};
