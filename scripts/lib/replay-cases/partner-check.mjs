import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Sandy Shocks', ability: 'Protosynthesis', moves: ['Magnetic Flux'] },
      { species: 'Toxtricity', ability: 'Plus', moves: ['Shift Gear'] }],
    [{ species: 'Grimmsnarl', ability: 'Prankster', moves: ['Light Screen'] },
      { species: 'Moltres', ability: 'Pressure', moves: ['Agility'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|-boost|p1b: Toxtricity|def|1'));
  const [ours, theirs] = readOff(game);
  ours[1].ability = 'Punk Rock';
  const { built } = await searchReplay({ ...game, sets: [ours, theirs], known: [false, false], maxTrials: 15 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
