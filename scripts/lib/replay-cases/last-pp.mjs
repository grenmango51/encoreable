import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Machop', gender: 'M', level: 40, ability: 'Guts', moves: ['Mega Kick', 'Sunny Day'], item: 'Choice Band' },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
    [{ species: 'Snorlax', gender: 'M', ability: 'Thick Fat', moves: ['Amnesia', 'Rest'] }],
  ], ['move 2', 'move 1'], [['switch 2', 'move 1'], ['switch 2', 'move 1'],
    ...Array.from({ length: 8 }, () => ['move 1', 'move 1']), ['default', 'move 1']], 0);
  assert(game.observed.includes('|move|p1a: Machop|Struggle|p2a: Snorlax'));
  const [ours] = readOff(game);
  Object.assign(ours[0], game.sets[0][0], { item: '' });
  const result = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 16 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
