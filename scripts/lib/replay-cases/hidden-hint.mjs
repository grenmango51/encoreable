import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The repeated attack carries the priority of a hidden status
  // move. Only its immunity announcement gives the choice away.
  const game = played('gen9doublesou', [
    [{ species: 'Volbeat', ability: 'Prankster', teraType: 'Dark', moves: ['Tailwind', 'Encore'] },
      { species: 'Slowking', ability: 'Own Tempo', moves: ['Amnesia'] }],
    [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Fairy Wind', 'Growth'] },
      { species: 'Slowbro', ability: 'Own Tempo', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [
    ['move 1 terastallize, move 1', 'move 1 1, move 1'], ['move 2 1, move 1', 'move 2, move 1'],
  ], 0, '1,2,3,7');
  assert(game.observed.some(l => l.startsWith('|-hint|Since gen 7')));
  const theirs = readOff(game)[1];
  theirs[1] = game.sets[1][1];
  Object.assign(theirs[0], { evs: game.sets[1][0].evs, nature: 'Serious', item: '', ability: 'Prankster', moves: ['Fairy Wind'] });
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], theirs], known: [true, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
