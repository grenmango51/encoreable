import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const team = [{ species: 'Suicune', ability: 'Pressure', moves: ['Calm Mind'] }];
  const game = played('gen3ou', [team, team], ['move 1', 'move 1'], [], 0);
  assert(game.observed.at(-1).startsWith('|turn|'));
  const observed = game.observed.slice(0, -1);
  const trial = await searchReplay({ ...game, observed, known: [false, false], maxTrials: 5 });
  assert(!trial.built.report.complete);
  assert.equal(trial.built.report.diffs[0].actual, game.observed.at(-1));
};
