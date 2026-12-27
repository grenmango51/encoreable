import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou@@@+move:assist', [
    [{ species: 'Delcatty', ability: 'Cute Charm', moves: ['Assist'] },
      { species: 'Celebi', ability: 'Natural Cure', level: 30, moves: ['Metronome'] },
      { species: 'Skarmory', ability: 'Keen Eye', moves: ['Protect'] }],
    [{ species: 'Charizard', ability: 'Blaze', moves: ['Sunny Day', 'Flamethrower'] }],
  ], ['move 1', 'move 1'], [['switch 2', 'move 1'], ['move 1', 'move 2']], 0);
  assert(game.observed.includes('|-fail|p1a: Delcatty'));
  const result = await searchReplay({ ...game, sets: readOff(game), known: [false, false], maxTrials: 5 });
  assert(result.built.report.complete);
};
