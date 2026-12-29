import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, searchReplay }) => {
  // Both spreads are hidden. The same displayed hit at the highest
  // Defence still costs the attacker a different amount of recoil.
  const play = (atk, n, hp = 252) => played('gen3ou', [
    [{ species: 'Dodrio', gender: 'F', ability: 'Early Bird', moves: ['Double-Edge'],
      nature: 'Timid', evs: { hp, spe: 4 }, ivs: { atk } }],
    [{ species: 'Snorlax', gender: 'M', ability: 'Immunity', moves: ['Amnesia'],
      nature: 'Impish', evs: { hp: 252, def: 252, spe: 4 } }],
  ], ['move 1', 'move 1'], [], 0, '1,2,3,' + n);
  // A lower HP maximum and a higher Attack also fit separately.
  // Together they leave the attacker at 88% instead of 89%.
  for (const [game, other, misses] of [
    [play(0, 3), play(8, 8), play(9, 3)],
    [play(0, 35, 192), play(20, 8), play(20, 8, 192)],
  ]) {
    const withoutRecoil = g => battleLines(g.observed).filter(l => !l.includes('[from] Recoil'));
    assert.deepEqual(battleLines(game.observed), battleLines(other.observed));
    assert.deepEqual(withoutRecoil(game), withoutRecoil(misses));
    assert.notDeepEqual(battleLines(game.observed), battleLines(misses.observed));
    const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
    const result = await inferEVs({ ...game, known: [false, false] }, replay, {
      fielded: [], candidatesFor: (s, i, field) => [game.sets[s][i][field]],
    });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    for (const g of [game, other, misses]) for (const [s, [set]] of g.sets.entries()) {
      const mon = result.pokemon.find(p => p.id === 'p' + (s + 1) + ':0');
      assert.equal(mon.contains(set.evs, set.nature, set.ivs || {}), s === 1 || g !== misses);
    }
  }
};
