import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  for (const move of ['Protect', 'Rain Dance']) {
    const { observed } = played('gen3ou', [
      [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Toxic', 'Wish', move] }],
      [{ species: 'Vaporeon', ability: 'Water Absorb', moves: ['Toxic', 'Wish', 'Protect'] }],
    ], ['move 1', 'move 1'], [['move 2', 'move 2'], ['move 3', 'move 3']], 0);
    const at = observed.findIndex(l => l.includes('|[wisher] '));
    assert(at > 0 && observed[at + 1].includes('|[wisher] '));
    const reversed = observed.toSpliced(at, 2, observed[at + 1], observed[at]);
    const old = lines => ['|t:|1703662927', ...lines];
    assert.deepEqual(inTodaysLines(observed), observed);
    assert.deepEqual(inTodaysLines(reversed), reversed);
    const alone = old(reversed.slice(0, at + 3));
    assert.deepEqual(inTodaysLines(alone), alone);
    assert.deepEqual(inTodaysLines(old(reversed)), old(observed));
  }

  // No later pair of residuals gives the recipients' order.
  const team = spe => [{ species: 'Jirachi', ability: 'Serene Grace',
    moves: ['Substitute', 'Wish', 'Protect'], evs: { hp: 252, spe } }];
  const game = played('gen3ou', [team(0), team(252)], ['move 1', 'move 1'],
    [['move 2', 'move 2'], ['move 3', 'move 3']], 0);
  const now = game.observed, at = now.findIndex(l => l.includes('|[wisher] '));
  assert(at > 0 && now[at + 1].includes('|[wisher] '));
  const reversed = now.toSpliced(at, 2, now[at + 1], now[at]);
  const observed = reversed.map(l => l.startsWith('|t:|') ? '|t:|1703662927' : l);
  assert(!verifiedReplay(reversed, now).match);
  assert(verifiedReplay(observed, now).match);
  assert(!verifiedReplay(observed, now.with(at, now[at].replace('100/', '99/'))).match);
  const result = await searchReplay({ ...game, observed, known: [true, true], maxTrials: 1 });
  assert(result.built.report.complete);
  assert.equal(result.built.report.reorderedSlots, 3);
};
