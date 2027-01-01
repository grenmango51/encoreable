import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The missing cost depends on the ability the ally started with,
  // even though the swap never announces either ability.
  const game = played('gen9doublesou', [
    [{ species: 'Clefable', ability: 'Magic Guard', moves: ['Skill Swap'] },
      { species: 'Registeel', ability: 'Clear Body', moves: ['Steel Beam'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] },
      { species: 'Slowking', ability: 'Own Tempo', moves: ['Amnesia'] }],
  ], ['team 12', 'team 12'], [['move 1 -2, move 1 1', 'move 1, move 1']], 0);
  assert(game.observed.some(l => l.includes('|Skill Swap|||')));
  const [ours] = readOff(game);
  Object.assign(ours[0], { ability: 'Unaware' });
  ours[1] = game.sets[0][1];
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
