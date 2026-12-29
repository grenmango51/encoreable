import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Dragonite', ability: 'Inner Focus', moves: ['Extreme Speed'] },
      { species: 'Chi-Yu', ability: 'Beads of Ruin', moves: ['Heat Wave'] }],
    [{ species: 'Sneasler', ability: 'Unburden', level: 5, moves: ['Protect', 'Dire Claw'] },
      { species: 'Metagross', ability: 'Clear Body', level: 5, moves: ['Protect', 'Body Press'] }],
  ], ['team 12', 'team 12'], [
    ['move 1 1, move 1', 'move 1, move 1'],
    ['move 1 1, move 1', 'move 2 1, move 2 1'],
  ], 0);
  const [, team] = readOff(game);
  Object.assign(team[0], { moves: ['Protect', 'Dire Claw'], ability: 'Unburden', nature: 'Serious' });
  Object.assign(team[1], { moves: ['Protect', 'Body Press'], ability: 'Clear Body', nature: 'Serious' });
  team[0].boxes.standIns = ['Dire Claw'];
  team[1].boxes.standIns = ['Body Press'];
  // Removing the vest lets Metagross protect once. Removing Body Press
  // first leaves only Protect when it needs to act after the knockout.
  team[1].item = 'Assault Vest';
  const { built } = await searchReplay({ ...game, battleDate: '2026-06-25', sets: [game.sets[0], team],
    known: [true, false], maxTrials: 3 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
