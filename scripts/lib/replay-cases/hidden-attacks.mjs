import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Arbok', ability: 'Shed Skin', moves: ['Sucker Punch'], evs: { atk: 252 } },
     { species: 'Ambipom', ability: 'Technician', moves: ['Fake Out', 'Protect'], evs: { spe: 252 } }],
    [{ species: 'Luxray', ability: 'Guts', moves: ['Howl'] },
     { species: 'Raichu-Alola', ability: 'Surge Surfer', moves: ['Fake Out', 'Thunderbolt'], item: 'Air Balloon' }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1 2', 'move 1, move 1 1'], ['move 1 2, move 2', 'move 1, move 2 1']], 0);
  assert(game.observed.includes('|faint|p2b: Raichu'), game.observed.slice(-13).join('\n'));
  const [, team] = readOff(game);
  team.forEach((s, i) => Object.assign(s, game.sets[1][i]));
  // The target never moves, but a single guess cannot explain
  // both the earlier flinch and the attack stopped by a knockout.
  team[1].moves = ['Fake Out'];
  team[1].boxes.standIns = ['Fake Out'];
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], team], known: [true, false], maxTrials: 7 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
