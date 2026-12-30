import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The target needs to choose an attack after using a status move.
  // Unlocking it alone still lets its ally draw away the hit.
  const game = played('gen9doublesou', [
    [{ species: 'Sableye', ability: 'Prankster', item: 'Safety Goggles', moves: ['Protect', 'Sucker Punch'] },
     { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Sinistcha', ability: 'Hospitality', moves: ['Rage Powder'] },
     { species: 'Snorlax', level: 10, ability: 'Thick Fat', moves: ['Amnesia', 'Earthquake'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2 2, move 1', 'move 1, move 2']], 0);
  assert(game.observed.includes('|move|p1a: Sableye|Sucker Punch|p2b: Snorlax'));
  const sets = readOff(game);
  sets.forEach((team, s) => team.forEach((set, i) => Object.assign(set, game.sets[s][i])));
  sets[0][0].item = '';
  sets[1][1].item = 'Choice Band';
  sets[1][1].boxes.standIns = ['Earthquake'];
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
