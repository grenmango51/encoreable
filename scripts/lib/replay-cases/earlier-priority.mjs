import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // While asleep, Murkrow goes after Mach Punch, then before Protect.
  // Prankster gives Tailwind and Brave Bird different priorities.
  const game = played('gen9doublesou', [
    [{ species: 'Murkrow', ability: 'Prankster', moves: ['Tailwind', 'Brave Bird', 'Protect'] },
      { species: 'Dondozo', ability: 'Unaware', moves: ['Curse', 'Protect'] }],
    [{ species: 'Breloom', ability: 'Technician', moves: ['Spore', 'Mach Punch'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Defense Curl'] }],
  ], ['team 12', 'team 12'], [
    ['move 1, move 1', 'move 1 +1, move 1'],
    ['move 2 +1, move 1', 'move 2 +2, move 1'],
    ['move 3, move 2', 'move 2 +2, move 1'],
  ], 2, '1,2,3,1');
  assert.equal(game.observed.filter(l => l === '|cant|p1a: Murkrow|slp').length, 2);
  const [hidden] = readOff(game);
  hidden.forEach((set, i) => Object.assign(set, game.sets[0][i]));
  hidden[0].moves = ['Tailwind', 'Brave Bird'];
  hidden[0].boxes.standIns = ['Brave Bird'];
  hidden[1].boxes.standIns = [];
  const result = await searchReplay({ ...game, sets: [hidden, game.sets[1]], known: [false, true], maxTrials: 16 });
  assert(result.built.report.complete);
};
