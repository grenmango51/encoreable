import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The second target and the user share HP after two fixed hits.
  // The user's HP also has to fit a different partner on turn two.
  const game = played('gen9doublesou', [
    [{ species: 'Weezing', ability: 'Levitate', moves: ['Pain Split', 'Haze'] },
      { species: 'Slowbro', ability: 'Own Tempo', moves: ['Amnesia'] }],
    [{ species: 'Garganacl', ability: 'Purifying Salt', moves: ['Iron Defense'], ivs: { hp: 23 } },
      { species: 'Dusclops', ability: 'Pressure', moves: ['Night Shade', 'Calm Mind'], ivs: { hp: 11 } }],
  ], ['team 12', 'team 12'], [['move 2, move 1', 'move 1, move 1 1'], ['move 1 1, move 1', 'move 1, move 1 1'],
    ['move 1 2, move 1', 'move 1, move 2']], 0);
  for (const set of game.sets.flat()) Object.assign(set, { level: 100, ivs: {} });
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
