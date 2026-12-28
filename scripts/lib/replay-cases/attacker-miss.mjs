import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The miss needs a different ability. One optional guess would
  // then require an event incompatible with the public shininess.
  const game = played('gen9nationaldex', [
    [{ species: 'Combee', ability: 'Hustle', shiny: true, moves: ['Lunge'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Slack Off'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 2, '1,2,3,5');
  assert(game.observed.some(l => l.endsWith('|[miss]')));
  const sets = [readOff(game)[0], game.sets[1]];
  sets[0][0].ability = 'Honey Gather';
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
};
