import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The actual choice was stopped by Taunt, but the guessed
  // item prevented even selecting it and affected an earlier hit.
  const refused = played('gen9ou', [
    [{ species: 'Slowking-Galar', ability: 'Regenerator', nature: 'Calm', evs: { hp: 252, spd: 252 },
      moves: ['Sludge Bomb', 'Chilly Reception'] },
    { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Taunt', 'Earth Power'] }],
  ], ['team 21', 'team 1'], [['switch 2', 'move 2'], ['move 2', 'move 1']], 0);
  assert(refused.observed.includes('|cant|p1a: Slowking|move: Taunt|Chilly Reception'));
  Object.assign(refused.sets[0][0], { nature: '', evs: {}, item: 'Assault Vest', boxes: { item: 'assumed' } });
  for (const set of refused.sets.flat()) set.level = 100;
  const trial = await searchReplay({ ...refused, known: [false, false] }, null, { opening: 12, pause: true });
  assert(trial.built.report.complete, JSON.stringify(trial.built.report.diffs[0]));

  // The trial alone announces a preparation. Removing the guessed
  // move still has to leave a choice that made Sucker Punch fail.
  const unseen = played('gen9nationaldex', [
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Thunder Wave', 'Sucker Punch'] }],
    [{ species: 'Slowking-Galar', ability: 'Regenerator', moves: ['Sludge Wave', 'Calm Mind'] },
      { species: 'Snorlax', ability: 'Immunity', moves: ['Rest'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,2');
  assert(unseen.observed.includes('|cant|p2a: Slowking|par'));
  Object.assign(unseen.sets[1][0], { moves: ['Sludge Wave', 'Chilly Reception'], boxes: { standIns: ['Chilly Reception'] } });
  const result = await searchReplay({ ...unseen, known: [true, false], maxTrials: 9 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
