import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Politoed', ability: 'Water Absorb', moves: ['Rain Dance', 'Endeavor'], ivs: { hp: 26 } },
      { species: 'Sableye', ability: 'Prankster', moves: ['Pain Split', 'Calm Mind'], ivs: { hp: 29 } }],
    [{ species: 'Hydrapple', ability: 'Regenerator', moves: ['Protect', 'Growth'] },
      { species: 'Dusclops', ability: 'Frisk', moves: ['Night Shade', 'Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1 -1', 'move 1, move 1 1'], ['move 2 1, move 2', 'move 2, move 2']], 2);
  // Both earlier percentages still fit when the two HP IVs change
  // together. The later target's private HP distinguishes them.
  for (const set of game.sets[0]) Object.assign(set, { level: 100, ivs: {} });
  const first = await searchReplay({ ...game, known: [false, true], maxTrials: 1 });
  assert.equal(first.built.report.diffs[0].actual, '|-damage|p2a: Hydrapple|244/416');
  const result = await searchReplay({ ...game, known: [false, true], maxTrials: 46 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
