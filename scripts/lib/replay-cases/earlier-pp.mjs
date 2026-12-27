import assert from 'node:assert/strict';

// The opponent that cost extra PP is gone by the time the choice
// lock leaves Magby with only Struggle. Changing either alone fails.
export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Magby', level: 5, ability: 'Flame Body', moves: ['Fire Blast', 'Toxic'], item: 'Choice Band' }],
    [{ species: 'Aerodactyl', ability: 'Pressure', moves: ['Agility'] },
     { species: 'Snorlax', ability: 'Thick Fat', moves: ['Defense Curl'] }],
  ], ['move 1', 'move 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'switch 2'],
    ['move 1', 'move 1'], ['move 1', 'move 1']], 0);
  assert(game.observed.includes('|move|p1a: Magby|Struggle|p2a: Snorlax'));
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) for (const [i, mon] of team.entries()) {
    const { moves, nature, ability } = game.sets[s][i];
    Object.assign(mon, { moves, nature, ability, item: '' });
  }
  sets[1][0].ability = 'Rock Head';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 10 });
  assert(built.report.complete);
};
