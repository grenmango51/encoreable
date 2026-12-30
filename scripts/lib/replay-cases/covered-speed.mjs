import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // All three earlier hits leave the substitute standing. The
  // attack after a switch distinguishes the Speed behind them.
  const game = played('gen9nationaldex', [
    [{ species: 'Stakataka', ability: 'Beast Boost', item: 'Air Balloon', nature: 'Lonely', evs: { hp: 4, atk: 252, spe: 192 },
      ivs: { spe: 0 }, moves: ['Gyro Ball', 'Trick Room'] },
    { species: 'Mawile', item: 'Heavy-Duty Boots', ability: 'Intimidate', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Knock Off'] }],
    [{ species: 'Corviknight', ability: 'Pressure', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Substitute', 'Bulk Up', 'Defog'] }],
  ], ['team 12', 'team 1'], [['move 2', 'move 1'], ...Array(3).fill(['move 1', 'move 2']),
    ['switch 2', 'move 3'], ['move 1', 'move 3']], 0, '1,2,3,1');
  assert.equal(game.observed.filter(l => l === '|-activate|p2a: Corviknight|move: Substitute|[damage]').length, 3);
  assert(game.observed.includes('|-end|p2a: Corviknight|Substitute'));
  for (const set of game.sets.flat()) set.level = 100;
  game.sets[0][0].evs.spe = 252;
  const { built } = await searchReplay({ ...game, known: [false, true] }, null, { opening: 12, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
