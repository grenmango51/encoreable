import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Zangoose', nature: 'Adamant', ability: 'Immunity', evs: { atk: 252, spe: 4 }, moves: ['Focus Punch'] }],
    [{ species: 'Ursaring', nature: 'Jolly', ability: 'Guts', evs: { atk: 252, spe: 4 }, moves: ['Focus Punch'] }],
  ], ['move 1', 'move 1'], [], 0);
  assert.equal(game.observed.filter(l => l.startsWith('|-singleturn|')).length, 2);
  // Guessing the second user's other move hides a reversed order:
  // the first announcement matches but the second goes missing.
  const sets = readOff(game);
  sets[0] = game.sets[0];
  const second = sets[1][0];
  Object.assign(second, game.sets[1][0], { moves: ['Focus Punch', 'Rock Slide'] });
  second.boxes.standIns = ['Rock Slide'];
  const { built, work } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
