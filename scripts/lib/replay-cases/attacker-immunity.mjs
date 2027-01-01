import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The target only loses its immunity against one attacker.
  const game = played('gen9nationaldex', [
    [{ species: 'Sirfetch’d', ability: 'Scrappy', moves: ['Rock Smash'] },
      { species: 'Machamp', ability: 'Guts', moves: ['Rock Smash'] }],
    [{ species: 'Dusknoir', ability: 'Pressure', moves: ['Haze'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 1'], ['move 1', 'move 1']], 0);
  const sets = readOff(game);
  sets.forEach((team, s) => team.forEach((set, i) => Object.assign(set, game.sets[s][i])));
  sets[0][0].ability = 'Steadfast';
  const result = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 12 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
