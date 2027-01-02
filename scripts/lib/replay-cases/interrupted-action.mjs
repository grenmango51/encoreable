import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Bellibolt', ability: 'Electromorphosis', moves: ['Charge', 'Thunderbolt'], evs: { spe: 252, hp: 252 } }],
    [{ species: 'Sableye', ability: 'Prankster', moves: ['Confuse Ray', 'Night Shade'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,1');
  assert(game.observed.includes('|-end|p1a: Bellibolt|Charge|[silent]'));
  assert(game.observed.some(l => l.endsWith('|[from] confusion')));
  for (const set of game.sets.flat()) set.level = 100;
  // A faster guess fits the order but fails to consume Charge.
  // When the order already fits, the attempted move itself may be missing.
  for (const [move, spe] of [['Thunderbolt', 0], ['Weather Ball', 252]]) {
    Object.assign(game.sets[0][0], { moves: ['Charge', move], evs: { hp: 252, spe }, boxes: { standIns: [move] } });
    const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 12 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
