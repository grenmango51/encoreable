import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Paralysis hides a move between Protect and Nasty Plot. Merely
  // guessing Endure puts it ahead of the slower guessed Protect.
  const game = played('gen9doublesou', [
    [{ species: 'Oricorio', ability: 'Dancer', moves: ['Feather Dance', 'Endure'], evs: { hp: 252, spe: 4 } },
     { species: 'Slowpoke', ability: 'Regenerator', moves: ['Curse'] }],
    [{ species: 'Raichu', ability: 'Static', moves: ['Thunder Wave', 'Nasty Plot'] },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Helping Hand', 'Protect'], evs: { spe: 252 } }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1 1, move 1 -1'], ['move 2, move 1', 'move 2, move 2']], 0, '1,2,3,2');
  const at = game.observed.indexOf('|cant|p1a: Oricorio|par');
  assert(at > 0 && game.observed[at - 1].endsWith('|Protect') && game.observed[at + 1].includes('|Nasty Plot|'));
  const sets = readOff(game);
  sets.forEach((team, s) => team.forEach((set, i) => Object.assign(set, game.sets[s][i])));
  sets[0][0].moves = ['Feather Dance'];
  sets[0][0].boxes.standIns = [];
  for (const known of [false, true]) {
    // When the preceding user is known, only the stopped one can slow down.
    if (known) sets[0][0].evs = { hp: 252, spe: 252 };
    const { built } = await searchReplay({ ...game, sets, known: [false, known], maxTrials: 7 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
