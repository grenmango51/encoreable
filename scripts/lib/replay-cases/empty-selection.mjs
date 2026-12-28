import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The target was immune to every attack. Its unannounced ability
  // only matters when the sleeping user calls the exhausted move.
  const game = played('gen3ou', [
    [{ species: 'Hariyama', ability: 'Guts', gender: 'M', moves: ['Earthquake', 'Rest', 'Sleep Talk'] }],
    [{ species: 'Aerodactyl', ability: 'Pressure', gender: 'M', moves: ['Agility'] },
      { species: 'Claydol', ability: 'Levitate', moves: ['Cosmic Power', 'Toxic'] },
      { species: 'Swampert', gender: 'M', ability: 'Torrent', moves: ['Curse'] }],
  ], ['move 1', 'move 1'], [...Array(4).fill(['move 1', 'move 1']), ['move 1', 'switch 2'],
    ...Array(4).fill(['move 1', 'move 1']), ['move 1', 'move 2'], ['move 2', 'move 1'], ['move 3', 'switch 3']], 0, '1,2,3,1');
  assert(game.observed.includes('|cant|p1a: Hariyama|nopp|earthquake'));
  const sets = readOff(game);
  Object.assign(sets[1][1], game.sets[1][1]);
  Object.assign(sets[0][0], game.sets[0][0]);
  Object.assign(sets[1][0], game.sets[1][0], { ability: 'Rock Head' });
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
