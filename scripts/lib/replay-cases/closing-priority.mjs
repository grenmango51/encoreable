import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Hitmontop acts after Riolu but takes weather damage before
  // Smeargle. The priority attack fits only the first order.
  const game = played('gen9doublesou', [
    [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Sandstorm'], evs: { hp: 252, atk: 252, spe: 4 } },
     { species: 'Raichu', ability: 'Static', moves: ['Fake Out'], evs: { hp: 252, atk: 252, spe: 4 } }],
    [{ species: 'Hitmontop', ability: 'Technician', moves: ['Bulk Up'], evs: { hp: 252, spe: 252 }, nature: 'Brave' },
     { species: 'Riolu', ability: 'Prankster', moves: ['Coaching'], evs: { hp: 252, atk: 252, spe: 4 }, nature: 'Jolly' }],
  ], ['team 12', 'team 12'], [['move 1, move 1 1', 'move 1, move 1 -1']], 0);
  assert(game.observed.includes('|cant|p2a: Hitmontop|flinch'));
  const sets = readOff(game);
  sets.forEach((team, s) => team.forEach((x, i) => Object.assign(x, game.sets[s][i])));
  sets[1][0].moves = ['Mach Punch'];
  sets[1][0].boxes.standIns = [];
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 14 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
