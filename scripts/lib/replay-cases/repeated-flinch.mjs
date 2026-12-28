import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Changing the item to explain the flinch adds an accuracy problem
  // mid-move. The last strike also needs a different exact HP at the
  // same displayed percentage on the preceding one.
  const game = played('gen9doublesou', [
    [{ species: 'Maushold', ability: 'Technician', item: "King's Rock", moves: ['Population Bomb'], evs: { hp: 252, atk: 252, spe: 6 } },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Curse'] }],
    [{ species: 'Amoonguss', ability: 'Regenerator', nature: 'Bold', moves: ['Spore'], item: 'Sitrus Berry', evs: { hp: 252, def: 252 } },
     { species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1 1, move 1']], 0, '1,2,3,5');
  assert(game.observed.includes('|-hitcount|p2a: Amoonguss|10'));
  assert(game.observed.includes('|cant|p2a: Amoonguss|flinch'));
  const [team] = readOff(game);
  team.forEach((s, i) => Object.assign(s, game.sets[0][i]));
  team[0].item = 'Wide Lens';
  const { built } = await searchReplay({ ...game, sets: [team, game.sets[1]], known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
