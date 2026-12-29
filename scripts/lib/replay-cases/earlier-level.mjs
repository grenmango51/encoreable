import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The last recovery distinguishes two Donphan maxima that both
  // fit the first recovery. The change also affects the first target,
  // hit before Donphan had taken any damage or recovered any HP.
  const game = played('gen9doublesou', [
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Haze'] },
      { species: 'Donphan', ability: 'Sturdy', item: 'Shell Bell', level: 25, moves: ['Endeavor'], evs: { hp: 220, atk: 4 } }],
    [{ species: 'Gyarados', ability: 'Intimidate', moves: ['Dragon Dance', 'Waterfall'], evs: { hp: 228, atk: 4 } },
      { species: 'Slowbro', ability: 'Own Tempo', moves: ['Amnesia'], evs: { hp: 244, def: 4 } },
      { species: 'Garganacl', ability: 'Purifying Salt', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 123'], [['move 1, move 1 1', 'move 1, move 1'], ['move 1, move 1 2', 'move 2 2, move 1'],
    ['move 1, move 1 1', 'switch 3, move 1']], 0);
  for (const set of game.sets.flat()) set.level ??= 100;
  assert.deepEqual(game.observed.filter(l => l.startsWith('|-heal|p1b: Donphan|')).map(l => l.split('|')[3]), ['49/100', '93/100']);
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
