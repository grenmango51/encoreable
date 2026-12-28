import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, readOff }) => {
  // Both spreads give the same Speed on entry. Only the first gets
  // ahead after evolving. Another investment can give the same order.
  const play = (nature, spe, back = false) => played('gen9nationaldex', [
    [{ species: 'Latios', ability: 'Levitate', evs: { spe: 252 }, nature: 'Timid', moves: ['Calm Mind', 'Protect'] }],
    [{ species: 'Lopunny', ability: 'Limber', item: 'Lopunnite', moves: ['Splash'], nature, evs: { spe } },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
  ], ['team 1', 'team 12'], [
    ['move 1', 'move 1'], [back ? 'move 2' : 'move 1', 'move 1 mega'],
    ...(back ? [['move 1', 'switch 2'], ['move 1', 'switch 2']] : []),
    ['move 1', 'move 1'],
  ], 1);
  const fast = play('Jolly', 56), also = play('Jolly', 60), slow = play('Serious', 160);
  assert(verifiedReplay(fast.observed, also.observed).match);
  assert(!verifiedReplay(fast.observed, slow.observed).match);
  // With the known side protecting on the change, only the order
  // after coming back in can separate the two spreads.
  const back = play('Jolly', 56, true);
  for (const game of [fast, slow, back]) {
    const sets = [game.sets[0], readOff(game)[1]];
    const result = await inferSpreads({ ...game, sets, known: [true, false] });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    const kn = result.knowledge.get('p2:0');
    for (const candidate of [fast, also, slow]) {
      const [set] = candidate.sets[1];
      assert.equal(acceptsEVs(kn, set.evs, set.nature, { spe: 31 }), (game === slow) === (candidate === slow));
    }
  }
};
