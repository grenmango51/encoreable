import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, searchReplay }) => {
  const read = async game => {
    const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
    const result = await inferEVs({ ...game, known: [false, false] }, replay, {
      fielded: [], candidatesFor: (s, i, field) => [game.sets[s][i][field]],
    });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    return result;
  };
  // All four spreads knock out the target. Low Attack fits the
  // recoil only with a smaller HP maximum on the attacker.
  const knockout = (atk, hp, other) => played('gen3ou', [
    [{ species: 'Dodrio', gender: 'F', ability: 'Early Bird', moves: ['Double-Edge'],
      nature: 'Adamant', evs: { atk, spe: 4 }, ivs: { hp } }],
    [{ species: 'Breloom', gender: 'M', ability: 'Effect Spore', moves: ['Rest'],
      nature: 'Mild', evs: { hp: other, spa: 252 }, ivs: { def: 0 } }],
  ], ['move 1', 'move 1'], [], 0, '1,2,3,1');
  const full = knockout(252, 31, 252), clipped = await read(full);
  for (const game of [full, knockout(192, 23, 208), knockout(96, 0, 100)]) {
    assert.deepEqual(battleLines(game.observed), battleLines(full.observed));
    for (const [s, [set]] of game.sets.entries()) {
      const mon = clipped.pokemon.find(p => p.id === 'p' + (s + 1) + ':0');
      assert(mon.contains(set.evs, set.nature, set.ivs || {}));
    }
  }
  const mixed = knockout(96, 31, 100), [attacker] = mixed.sets[0];
  assert(mixed.observed.includes('|-damage|p2a: Breloom|0 fnt'));
  assert(mixed.observed.includes('|-damage|p1a: Dodrio|64/100|[from] Recoil'));
  assert(!clipped.pokemon.find(p => p.id === 'p1:0').contains(attacker.evs, attacker.nature, attacker.ivs || {}));
};
