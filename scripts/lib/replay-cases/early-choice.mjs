import assert from 'node:assert/strict';

// A self-hit conceals the slower move. Confusion announces the start
// of the attempted action even though no move line names it.
export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Dusclops', ability: 'Pressure', moves: ['Confuse Ray', 'Calm Mind'] }],
    [{ species: 'Scizor', ability: 'Swarm', evs: { hp: 252, atk: 252 }, moves: ['Agility', 'Counter'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2']], 0, '1,2,3,1');
  assert(game.observed.some(l => l.endsWith('|[from] confusion')));
  const sets = readOff(game);
  sets[0] = game.sets[0];
  const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
