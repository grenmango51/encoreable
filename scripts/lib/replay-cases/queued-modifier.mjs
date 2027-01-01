import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A move shown earlier is chosen again for the slot about to
  // faint. Sableye needs a choice its ability does not speed up.
  const game = played('gen9doublesou', [
    [{ species: 'Meowscarada', ability: 'Overgrow', item: 'Choice Band', nature: 'Adamant', evs: { atk: 252 }, moves: ['Knock Off'] },
      { species: 'Scream Tail', ability: 'Protosynthesis', moves: ['Dazzling Gleam', 'Protect'] }],
    [{ species: 'Houndstone', ability: 'Fluffy', moves: ['Protect', 'Ally Switch'] },
      { species: 'Sableye', ability: 'Prankster', item: 'Wide Lens', moves: ['Quash', 'Knock Off'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1 2'], ['move 1 1, move 2', 'move 2, move 2 1']], 0);
  assert(game.observed.includes('|faint|p2a: Sableye'));
  const [, theirs] = readOff(game);
  theirs.forEach((set, i) => Object.assign(set, game.sets[1][i]));
  theirs[1].moves = ['Quash', 'Fake Out', 'Thunder Wave', 'Encore'];
  theirs[1].boxes.standIns = ['Encore'];
  const { built, sets } = await searchReplay({ ...game, sets: [game.sets[0], theirs], known: [true, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(sets[1][1].moves.includes('Quash'));
};
