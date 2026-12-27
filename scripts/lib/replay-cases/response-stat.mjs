import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, searchReplay }) => {
  // At the same HP maximum, two adjacent Defence inputs can give
  // identical percentages for the hit and the later recovery. Only
  // one can also explain the exact HP loss or gain on the other side.
  for (const [species, ability, move, hp, def] of [
    ['Breloom', 'Technician', 'Drain Punch', 176, 180],
    ['Staraptor', 'Reckless', 'Brave Bird', 252, 140],
  ]) {
    const play = (hp, def, seed) => played('gen9ou', [
      [{ species, ability, moves: ['Substitute', move], item: 'Leftovers' }],
      [{ species: 'Dondozo', ability: 'Unaware', moves: ['Curse'], item: 'Leftovers', evs: { hp, def } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 1, seed);
    const game = play(252, 4), fits = play(hp, def, '4,2,3,4'), misses = play(hp, def + 4, '4,2,3,4');
    const withoutUserHP = g => battleLines(g.observed).filter(l => !/^\|-(damage|heal)\|p1a:/.test(l));
    assert.deepEqual(battleLines(game.observed), battleLines(fits.observed));
    assert.deepEqual(withoutUserHP(game), withoutUserHP(misses));
    assert.notDeepEqual(battleLines(game.observed), battleLines(misses.observed));
    const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
    const answer = await inferEVs({ ...game, known: [true, false] }, replay, {
      fielded: [], candidatesFor: (s, i, field) => [game.sets[s][i][field]],
    });
    assert(answer.complete);
    assert.deepEqual(answer.warnings, []);
    const rec = answer.pokemon.find(p => p.id === 'p2:0');
    for (const g of [game, fits, misses]) {
      const [set] = g.sets[1];
      assert.equal(rec.contains(set.evs, set.nature, set.ivs ?? {}), g !== misses, move);
    }
  }
};
