import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Shuckle', ability: 'Sturdy', moves: ['Rest', 'Sleep Talk', 'Final Gambit'], evs: { hp: 252 } }],
    [{ species: 'Maushold', ability: 'Technician', moves: ['Super Fang', 'Tidy Up'], evs: { hp: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '3,2,3,4');
  const called = game.observed.find(line => line.includes('|Final Gambit|'));
  assert(called?.endsWith('|[from] move: Sleep Talk'));
  const sets = readOff(game);
  assert(sets[0][0].moves.includes('Final Gambit'));
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 30 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
