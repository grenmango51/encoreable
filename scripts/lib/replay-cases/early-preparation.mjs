import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Slowking-Galar', ability: 'Regenerator', moves: ['Chilly Reception'] },
      { species: 'Mew', ability: 'Synchronize', moves: ['Calm Mind'] }],
    [{ species: 'Grimmsnarl', ability: 'Prankster', moves: ['Thunder Wave'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1']], 0, '1,2,3,5');
  // Paralysis prevents a move line. The preparation still proposes
  // a choice without asserting that it belongs to the original set.
  assert(game.observed.includes('|-prepare|p1a: Slowking|Chilly Reception|[premajor]'));
  assert(game.observed.includes('|cant|p1a: Slowking|par'));
  const [ours] = readOff(game);
  assert(ours[0].boxes.assumedMoves?.includes('Chilly Reception'));
  assert(!ours[0].boxes.shownMoves.includes('Chilly Reception'));
  ours[0].moves = ['Sludge Bomb', 'Psychic Noise', 'Weather Ball', 'Chilly Reception'];
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
