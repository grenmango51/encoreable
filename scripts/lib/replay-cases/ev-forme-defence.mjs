import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The target has changed its Defence but retains its possible
  // maxima. The second hit starts from its new public HP bar.
  const play = def => played('gen9nationaldex', [
    [{ species: 'Scizor', ability: 'Technician', moves: ['Bullet Punch'], evs: { hp: 4, atk: 252 }, nature: 'Adamant' }],
    [{ species: 'Slowbro', item: 'Slowbronite', ability: 'Regenerator', moves: ['Slack Off'],
      evs: { hp: 252, def }, nature: 'Bold' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1 mega'], ['move 1', 'move 1']], 1);
  const game = play(252), other = play(224);
  assert(verifiedReplay(game.observed, other.observed).match);
  const r = await inferSpreads({ ...game, known: [true, false] });
  assert(r.complete && !r.warnings.length);
  assert.deepEqual(r.events.filter(e => e.damage).map(e => e.turn), [2]);
  const target = r.pokemon.find(p => p.id === 'p2:0');
  assert(target.initialStats?.def);
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(target.contains(set.evs, set.nature, set.ivs));
  }
  assert(!target.contains({ hp: 252, def: 40 }, 'Bold'));
};
