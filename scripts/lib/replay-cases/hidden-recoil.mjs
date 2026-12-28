import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Hariyama', ability: 'Guts', moves: ['Fake Out', 'Rock Tomb'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    [{ species: 'Meowth', ability: 'Technician', moves: ['Growl'], level: 5 },
      { species: 'Slowbro', item: 'Focus Sash', level: 5, ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1'], ['move 2 2, move 1', 'pass, move 1']], 0);
  assert(game.observed.includes('|-unboost|p2b: Slowbro|spe|1'));
  const sets = readOff(game);
  Object.assign(sets[0][0], game.sets[0][0], { ability: 'Sheer Force', item: 'Life Orb' });
  Object.assign(sets[0][1], game.sets[0][1]);
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
