import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Regieleki', ability: 'Transistor', item: 'Normalium Z', nature: 'Timid',
      evs: { spa: 252, spe: 252 }, moves: ['Rapid Spin', 'Hyper Beam'] }],
    [{ species: 'Raging Bolt', ability: 'Protosynthesis', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2 zmove', 'move 1']], 0);
  const sets = readOff(game);
  // A move already used is the first slot offered for the powered move.
  // Its damage cannot explain the second hit, so try another legal base.
  assert.deepEqual(sets[0][0].boxes.shownMoves, ['Rapid Spin']);
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 100 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(built.inputLog.some(line => line.startsWith('>p1 move ') && line.endsWith(' zmove') && !line.includes('rapidspin')));
};
