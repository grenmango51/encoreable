import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Farigiraf', ability: 'Armor Tail', moves: ['Thunder Wave', 'Psychic Noise'], evs: { spe: 252 } }],
    [{ species: 'Dusclops', ability: 'Frisk', moves: ['Night Shade'] },
      { species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'] }],
  ], ['team 1', 'team 12'], [['move 1', 'switch 2'], ['move 2', 'move 1']], 0, '1,2,3,2');
  assert(game.observed.includes('|cant|p2a: Corviknight|par'));
  // The guessed recovery is stopped before Showdown can test paralysis.
  Object.assign(game.sets[1][1], { moves: ['Roost'], boxes: { standIns: ['Roost'] } });
  const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
