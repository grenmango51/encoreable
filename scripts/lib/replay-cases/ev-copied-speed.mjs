import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // Gallade protects. Only the order between Ditto and its partner
  // reveals Gallade's Speed. Speed Swap overwrites that copy.
  const play = (nature, spe, item, swap, seed) => played('gen9doublesou', [
    [{ species: 'Lucario', gender: 'M', ability: 'Inner Focus', moves: ['Calm Mind'], evs: { spe: 160 } },
      { species: 'Ditto', ability: 'Imposter', moves: ['Transform'], item }],
    [{ species: 'Gallade', ability: 'Sharpness', moves: ['Swords Dance', 'Protect', 'Helping Hand'], nature, evs: { hp: 4, spe } },
      { species: 'Rabsca', gender: 'M', ability: 'Synchronize', moves: ['Protect', 'Speed Swap'] }],
  ], ['team 12', 'team 12'], swap ?
    [['move 1, move 3 -1', 'move 2, move 2 2'], ['move 1, move 1', 'move 3 -2, move 1']] :
    [['move 1, move 1', 'move 2, move 1']], 1, '1,2,3,' + seed);
  for (const [item, swap] of [['', false], ['Choice Scarf', false], ['', true]]) {
    const game = play('Jolly', 252, item, swap, 6);
    const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
    const result = await inferEVs({ ...game, battleDate: '2026-11-02', known: [true, false] }, replay, {
      fielded: [], candidatesFor: (s, i, field) => [game.sets[s][i][field]],
    });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    const original = result.pokemon.find(p => p.id === 'p2:0');
    for (const [nature, spe] of [['Jolly', 252], ['Serious', 0], ['Serious', 240], ['Brave', 0]]) {
      // The seeds put the tied actions in opposite orders.
      const possible = [6, 7].some(seed => verifiedReplay(game.observed, play(nature, spe, item, swap, seed).observed).match);
      assert.equal(original.contains({ hp: 4, spe }, nature, { spe: 31 }), possible, [item, swap, nature, spe].join(' '));
    }
  }
};
