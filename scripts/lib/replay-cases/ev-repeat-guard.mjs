import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const rest = { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] };
  const full = { hp: 252, def: 252 };
  const play = (item, evs = full, seed) => played('gen9ou', [
    [{ species: 'Dragapult', ability: 'Infiltrator', nature: 'Adamant',
      evs: { atk: 252, spe: 252 }, moves: ['Dragon Darts'] }, rest],
    [{ species: 'Rotom-Wash', ability: 'Levitate', item, nature: 'Bold',
      evs, moves: ['Rain Dance'] }, rest],
  ], ['team 12', 'team 12'], [['move 1', 'move 1']], 0, seed);
  const items = ['', 'Ring Target', 'Safety Goggles'];
  const game = play('');
  // A different pair of rolls gives the same two public HP lines.
  const lower = { hp: 228, def: 240 };
  for (const item of items) {
    const other = play(item, lower, '16,8656,3,4688');
    assert(verifiedReplay(game.observed, other.observed).match);
  }
  const playback = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  const result = await inferEVs({ ...game, known: [true, false] }, playback, {
    fielded: [],
    candidatesFor: (s, i, field) => s && !i && field === 'item' ? items.slice() : [game.sets[s][i][field] || ''],
  });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const wall = result.pokemon.find(p => p.id === 'p2:0');
  assert.deepEqual(result.equipment.get(wall.id).items, items);
  assert(wall.contains(full, 'Bold', { hp: 31, def: 31 }));
  assert(wall.contains(lower, 'Bold', { hp: 31, def: 31 }));
  // Each hit can separately fit this spread at one of the HP
  // values behind the middle display, but they cannot share one.
  assert(!wall.contains({ hp: 248, def: 224 }, 'Bold', { hp: 31, def: 31 }));
  assert(!wall.contains({ hp: 224, def: 240 }, 'Bold', { hp: 31, def: 31 }));
};
