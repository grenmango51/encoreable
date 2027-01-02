import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The earlier flinch and the later recoveries put these two in
  // opposite orders. A tie interleaves the two kinds of healing.
  const game = played('gen9doublesou', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Fake Out'] },
      { species: 'Porygon2', ability: 'Analytic', item: 'Leftovers', evs: { spe: 4 }, moves: ['Defense Curl'] }],
    [{ species: 'Farigiraf', ability: 'Sap Sipper', item: 'Leftovers', ivs: { spe: 0 }, moves: ['Psychic', 'Ally Switch'] },
      { species: 'Slowpoke', ability: 'Oblivious', moves: ['Water Gun'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 2, move 1 2']], 0);
  assert(game.observed.includes('|cant|p2a: Farigiraf|flinch'));
  const [, theirs] = readOff(game);
  theirs.forEach((set, i) => Object.assign(set, game.sets[1][i]));
  Object.assign(theirs[0], { ivs: {}, evs: { hp: 252, spe: 4 }, moves: ['Psychic', 'Trick Room', 'Nasty Plot', 'Hyper Voice'] });
  theirs[0].boxes.standIns = theirs[0].moves.slice(1);
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], theirs], known: [true, false], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
