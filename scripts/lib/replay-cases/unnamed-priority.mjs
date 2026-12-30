import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A flinch hides the first choice, and a knockout hides the second.
  // Triage can inspect a move's flags only when there is a move.
  const game = played('gen9doublesou', [
    [{ species: 'Comfey', ability: 'Triage', moves: ['Leech Seed', 'Charm', 'Calm Mind', 'Protect'] },
      { species: 'Breloom', ability: 'Technician', moves: ['Close Combat'] }],
    [{ species: 'Weavile', ability: 'Pickpocket', moves: ['Fake Out'], evs: { hp: 252, atk: 252 } },
      { species: 'Kingambit', ability: 'Pressure', moves: ['Kowtow Cleave'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1 2', 'move 1 1, move 1 2']], 0);
  assert(game.observed.includes('|cant|p1a: Comfey|flinch'));
  const sets = readOff(game);
  sets.forEach((team, s) => team.forEach((set, i) => Object.assign(set, game.sets[s][i])));
  sets[0][0].boxes.standIns = [];
  sets[1][1].moves = ['Sucker Punch'];
  sets[1][1].boxes.standIns = ['Sucker Punch'];
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
