import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Ogerpon-Cornerstone', ability: 'Sturdy', item: 'Cornerstone Mask',
      name: '\u239b \u239b', moves: ['Horn Leech'] }],
    [{ species: 'Gholdengo', ability: 'Good as Gold', moves: ['Recover'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.includes('|switch|p1a:  |Ogerpon-Cornerstone, F|100/100'));
  const sets = readOff(game);
  assert.equal(sets[0][0].name, ' ');
  sets[1] = game.sets[1];
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
