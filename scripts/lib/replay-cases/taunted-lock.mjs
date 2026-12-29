import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The later Struggle suggests a Choice item. Before Encore, though,
  // the user had an attack to choose in spite of Taunt.
  const game = played('gen9doublesou', [
    [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'] },
      { species: 'Clefairy', ability: 'Friend Guard', moves: ['Follow Me', 'Alluring Voice'] }],
    [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Taunt', 'Encore', 'Tailwind'] },
      { species: 'Ninetales', ability: 'Flash Fire', moves: ['Nasty Plot'] }],
  ], ['team 12', 'team 12'], [
    ['move 1, move 1', 'move 1 2, move 1'],
    ['move 1, move 2 1', 'move 2 2, move 1'],
    ['move 1, move 1', 'move 3, move 1'],
  ], 0);
  assert(game.observed.includes('|cant|p1b: Clefairy|move: Taunt|Follow Me'));
  assert(game.observed.includes('|-activate|p1b: Clefairy|move: Struggle'));
  const [ours] = readOff(game);
  Object.assign(ours[1], { ability: 'Friend Guard', nature: 'Serious', moves: ['Follow Me', 'Life Dew'] });
  ours[1].boxes.standIns = ['Life Dew'];
  const { built } = await searchReplay({ ...game, battleDate: '2025-08-03', sets: [ours, game.sets[1]],
    known: [false, true], maxTrials: 7 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
