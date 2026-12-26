import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Duskull', ability: 'Levitate', moves: ['Imprison', 'Will-O-Wisp'] }],
    [{ species: 'Gengar', ability: 'Levitate', moves: ['Toxic'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 0);
  assert(game.observed.some(l => l === '|-fail|p1a: Duskull'));
  // Each guessed move is on the other set in public. Keeping either
  // would make Showdown accept the move that failed in the log.
  const sets = readOff(game);
  for (const [s, move] of ['Toxic', 'Will-O-Wisp'].entries()) {
    const lead = sets[s][0];
    Object.assign(lead, game.sets[s][0], { moves: [...game.sets[s][0].moves, move] });
    lead.boxes.standIns = [move];
  }
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
