import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Primeape', ability: 'Vital Spirit', item: 'Safety Goggles', moves: ['Seismic Toss'] },
     { species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] }],
    [{ species: 'Sinistcha', ability: 'Hospitality', moves: ['Rage Powder'] },
     { species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }],
  ], ['team 12', 'team 12'], [['move 1 2, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|move|p1a: Primeape|Seismic Toss|p2b: Snorlax'));
  const [team] = readOff(game);
  team.forEach((s, i) => Object.assign(s, game.sets[0][i]));
  team[0].item = '';
  const { built } = await searchReplay({ ...game, sets: [team, game.sets[1]], known: [false, true], maxTrials: 3 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
