import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // At equal Speed Showdown puts the terrain before the item.
  // Just above the boundary the same lines permit both held items.
  const play = (spe, item) => played('gen9ou', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', item: 'Leftovers', moves: ['Substitute'],
      nature: 'Brave', evs: { hp: 4, spe }, ivs: { spe: 0 } }],
    [{ species: 'Kommo-o', ability: 'Bulletproof', item, moves: ['Substitute'],
      nature: 'Brave', evs: { hp: 4 }, ivs: { spe: 0 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  for (const spe of [0, 4]) {
    const game = play(spe, 'Iron Ball'), other = play(spe, '');
    assert.equal(verifiedReplay(game.observed, other.observed).match, spe > 0);
    const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
    const result = await inferEVs({ ...game, known: [true, false], battleDate: '2026-11-02' }, replay, {
      fielded: [], candidatesFor: (s, i, field) => s && field === 'item' ? ['', 'Iron Ball'] : [game.sets[s][i][field]],
    });
    assert(result.complete && !result.warnings.length);
    const { items } = result.equipment.get('p2:0');
    assert(items.includes('Iron Ball'));
    assert.equal(items.includes(''), spe > 0);
  }
};
