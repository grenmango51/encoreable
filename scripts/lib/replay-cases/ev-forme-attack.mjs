import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The first hit already uses a different forme. Initial stats
  // still describe the starting set, and two investments that
  // explain the hit must both survive the projection back to it.
  for (const [species, ability, item, move, stat, nature, high, alternate] of [
    ['Scizor', 'Technician', 'Scizorite', 'Bullet Punch', 'atk', 'Adamant', 248, 224],
    ['Latias', 'Levitate', 'Latiasite', 'Dragon Pulse', 'spa', 'Modest', 252, 248],
  ]) {
    const play = (value, n = nature, seed = 4) => played('gen9nationaldex', [
      [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Slack Off'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
      [{ species, ability, item, moves: [move], evs: { hp: 4, [stat]: value }, nature: n }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1 mega']], 1, '1,2,3,' + seed);
    const game = play(high), other = play(alternate);
    assert(verifiedReplay(game.observed, other.observed).match);
    const r = await inferSpreads({ ...game, known: [true, false] });
    assert(r.complete && !r.warnings.length);
    assert(r.events.some(e => e.damage && e.turn === 1));
    const attacker = r.pokemon.find(p => p.id === 'p2:0');
    assert(attacker.initialStats?.[stat]);
    for (const { sets } of [game, other]) {
      const [s] = sets[1];
      assert(attacker.contains(s.evs, s.nature, s.ivs));
    }
    assert(!attacker.contains({ hp: 4, [stat]: 0 }, nature, { [stat]: 0 }));
    if (stat === 'spa') {
      // Both give Latias 319 on entry. Only the first can produce
      // this exact loss after evolving, even with a different roll.
      const tied = play(136, 'Modest', 3);
      const result = await inferSpreads({ ...tied, known: [true, false] });
      assert(result.complete && !result.warnings.length);
      const p = result.pokemon.find(p => p.id === 'p2:0');
      assert(p.contains({ hp: 4, spa: 136 }, 'Modest', { spa: 31 }));
      assert(!p.contains({ hp: 4, spa: 252 }, 'Serious', { spa: 31 }));
    }
  }
};
