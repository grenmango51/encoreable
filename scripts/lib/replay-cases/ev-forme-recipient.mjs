import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // Only the second hit has a known HP display after the change.
  const play = atk => played('gen9nationaldex', [
    [{ species: 'Slowbro', item: 'Slowbronite', ability: 'Regenerator', moves: ['Slack Off'],
      evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Scizor', ability: 'Technician', moves: ['Bullet Punch'], evs: { hp: 4, atk }, nature: 'Adamant' }],
  ], ['team 1', 'team 1'], [['move 1 mega', 'move 1'], ['move 1', 'move 1']], 1);
  const game = play(252), other = play(236);
  assert(verifiedReplay(game.observed, other.observed).match);
  const r = await inferSpreads({ ...game, known: [true, false] });
  assert(r.complete && !r.warnings.length);
  assert.deepEqual(r.events.filter(e => e.damage).map(e => e.turn), [2]);
  const attacker = r.pokemon.find(p => p.id === 'p2:0');
  assert(attacker.initialStats?.atk);
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(attacker.contains(set.evs, set.nature, set.ivs));
  }
  assert(!attacker.contains({ hp: 4, atk: 120 }, 'Adamant'));
};
