import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Both intervals began on the same turn. Their residual order can
  // hide a correct duration until the tie is also drawn the other way.
  const set = { species: 'Toxapex', ability: 'Regenerator', moves: ['Infestation', 'Haze', 'Recover'] };
  for (const seed of [1, 3]) {
    const game = played('gen9ou', [[set], [set]], ['team 1', 'team 1'], [
      ['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 2'],
      ['move 3', 'move 2'], ['move 3', 'move 1'], ['move 1', 'move 2'],
    ], 0, '1,2,3,' + seed);
    const { built: { report } } = await searchReplay({ ...game, known: [false, false], maxTrials: 16 });
    assert(report.complete, JSON.stringify(report.diffs[0]));
  }
};
