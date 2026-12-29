import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Walking Wake', ability: 'Protosynthesis', moves: ['Hydro Steam'] },
      { species: 'Torkoal', ability: 'Drought', moves: ['Protect'] },
      { species: 'Dragonite', ability: 'Multiscale', moves: ['Dragon Dance'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] },
      { species: 'Slowbro', ability: 'Own Tempo', moves: ['Amnesia'] }],
  ], ['team 123', 'team 12'], [['switch 3, move 1', 'move 1, move 1']], 0);
  // A guessed umbrella starts the ability a second time on departure.
  const end = game.observed.indexOf('|-end|p1a: Walking Wake|Protosynthesis|[silent]');
  assert(end > 0);
  assert.match(game.observed[end + 1], /^\|switch\|p1a: Dragonite\|/);
  Object.assign(game.sets[0][0], { item: 'Utility Umbrella', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 3 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
