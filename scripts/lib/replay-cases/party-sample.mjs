import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const bench = [['Starmie', 'Natural Cure', 'Recover'], ['Jirachi', 'Serene Grace', 'Wish'],
    ['Blissey', 'Natural Cure', 'Soft-Boiled'], ['Celebi', 'Natural Cure', 'Psychic'], ['Swampert', 'Torrent', 'Earthquake']];
  const game = played('gen3ou@@@+assist', [
    [{ species: 'Delcatty', ability: 'Cute Charm', moves: ['Assist'] }, ...bench.map(([species, ability, move]) =>
      ({ species, ability, moves: ['Toxic', 'Rest', 'Return', move] }))],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
  ], ['move 1', 'move 1'], [], 0, '1,2,3,9');
  assert(game.observed.some(l => l.includes('|Recover|')));
  const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
