import assert from '../soft-assert.mjs';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Mew', ability: 'Synchronize', nature: 'Timid', evs: { spe: 252 }, moves: ['Thunder Wave', 'Reflect'] }],
    [{ species: 'Victini', ability: 'Victory Star', moves: ['Sunny Day', 'Quick Attack'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,1');
  assert(game.observed.some(l => l === '|cant|p2a: Victini|par'));
  const sets = readOff(game);
  sets[0] = game.sets[0];
  const user = sets[1][0];
  Object.assign(user, { moves: ['Sunny Day', 'U-turn'], item: 'Choice Scarf' });
  user.boxes.standIns = ['U-turn'];
  const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 30 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
