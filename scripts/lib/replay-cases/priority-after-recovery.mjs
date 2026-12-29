import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Mew', ability: 'Synchronize', nature: 'Timid', evs: { spe: 252 }, moves: ['Thunder Wave', 'Confuse Ray', 'Reflect'] }],
    [{ species: 'Victini', ability: 'Victory Star', moves: ['Sunny Day', 'Quick Attack'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 3', 'move 2']], 0, '1,2,3,13');
  const end = game.observed.indexOf('|-end|p2a: Victini|confusion');
  assert(end > 0 && game.observed[end + 1] === '|cant|p2a: Victini|par');
  const sets = [game.sets[0], readOff(game)[1]];
  Object.assign(sets[1][0], { moves: ['Sunny Day', 'U-turn'], item: '' });
  sets[1][0].boxes.standIns = ['U-turn'];
  const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
