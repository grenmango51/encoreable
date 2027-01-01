import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Mew', ability: 'Synchronize', nature: 'Timid', evs: { spe: 252 }, moves: ['Thunder Wave', 'Swords Dance'] }],
    [{ species: 'Kartana', ability: 'Beast Boost', item: 'Fightinium Z', moves: ['Swords Dance', 'Detect', 'Sacred Sword'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 3 zmove']], 0, '1,2,3,1');
  assert(game.observed.includes('|cant|p2a: Kartana|par'));
  const sets = readOff(game);
  sets[0] = game.sets[0];
  const user = sets[1][0];
  // The unannounced choice needs priority, and the powered hit still needs its base.
  Object.assign(user, { moves: ['Swords Dance', 'Sacred Sword'], item: 'Fightinium Z' });
  user.boxes.standIns = ['Sacred Sword'];
  const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
