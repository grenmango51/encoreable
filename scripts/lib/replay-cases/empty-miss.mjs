import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Golurk', ability: 'Iron Fist', moves: ['Poltergeist'] }],
    [{ species: 'Dragonite', ability: 'Multiscale', moves: ['Dragon Dance'], item: 'Heavy-Duty Boots' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,2');
  assert(game.observed.some(l => l.endsWith('|[miss]')));
  const sets = readOff(game);
  sets[0][0].ability = 'No Guard';
  sets[1][0].item = '';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
};
