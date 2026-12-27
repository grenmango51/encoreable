import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou@@@+move:assist', [
    [{ species: 'Delcatty', ability: 'Cute Charm', moves: ['Assist'] },
      { species: 'Snorlax', ability: 'Thick Fat', moves: ['Protect'] },
      { species: 'Skarmory', ability: 'Keen Eye', moves: ['Protect'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
  ], ['move 1', 'move 1'], [], 0);
  assert(game.observed.includes('|-fail|p1a: Delcatty'));
  const result = await searchReplay({ ...game, sets: readOff(game), known: [false, false], maxTrials: 5 });
  assert(result.built.report.complete);
};
