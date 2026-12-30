import assert from 'node:assert/strict';
import { playInput } from '../replay-grade.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // Both earlier percentages still fit when the two HP IVs change
  // together. The later target's private HP distinguishes them.
  const play = (hp, other, channel, seed) => played('gen9doublesou', [
    [{ species: 'Politoed', ability: 'Water Absorb', moves: ['Rain Dance', 'Endeavor'], ivs: { hp } },
      { species: 'Sableye', ability: 'Prankster', moves: ['Pain Split', 'Calm Mind'], ivs: { hp: other } }],
    [{ species: 'Hydrapple', ability: 'Regenerator', moves: ['Protect', 'Growth'] },
      { species: 'Dusclops', ability: 'Frisk', moves: ['Night Shade', 'Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1 -1', 'move 1, move 1 1'], ['move 2 1, move 2', 'move 2, move 2']], channel, seed);
  const known = [false, true], game = play(26, 29, 2);
  for (const set of game.sets[0]) Object.assign(set, { level: 100, ivs: {} });
  const first = await searchReplay({ ...game, known, maxTrials: 1 });
  assert.equal(first.built.report.diffs[0].actual, '|-damage|p2a: Hydrapple|244/416');
  const result = await searchReplay({ ...game, known, maxTrials: 46 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));

  // The first disagreement can be on the shared display itself,
  // or on the fixed hit that follows. The same two maxima must fit both.
  for (const [channel, hp, other, seed] of [[2, 27, 16, 1002], [2, 5, 14, 1000], [0, 5, 20, 1064]]) {
    const next = play(hp, other, channel, '1,2,3,' + seed);
    for (const set of next.sets[0]) Object.assign(set, { level: 100, ivs: {} });
    if (!channel) for (const set of next.sets[1]) set.level = 100;
    const { built } = await searchReplay({ ...next, known: [false, channel === 2], maxTrials: 46 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    const { channels, errors } = await playInput(built.inputLog);
    assert.deepEqual(errors, []);
    assert(verifiedReplay(next.observed, channels[channel], true, channels[-1]).match);
  }
};
