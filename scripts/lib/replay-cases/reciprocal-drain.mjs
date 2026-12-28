import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Mienshao', ability: 'Inner Focus', moves: ['Substitute', 'Drain Punch'], evs: { atk: 252, def: 180 }, ivs: { hp: 17 } }],
    [{ species: 'Conkeldurr', ability: 'Guts', moves: ['Drain Punch'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  // A larger maximum and a healing item account for the first drain.
  // The return hit prints the right damage but heals too much.
  Object.assign(game.sets[0][0], { level: 100, item: 'Big Root', boxes: { item: 'assumed' }, ivs: {} });
  const read = maxTrials => searchReplay({ ...game, known: [false, true], maxTrials });
  const [diff] = (await read(1)).built.report.diffs;
  assert.equal(diff.actual, '|-heal|p2a: Conkeldurr|91/100|[from] drain|[of] p1a: Mienshao');
  const { built } = await read(3);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
