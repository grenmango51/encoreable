import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Floatzel', ability: 'Swift Swim', item: 'Assault Vest', moves: ['Agility'], evs: { spe: 252, atk: 252 } },
     { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Landorus-Therian', ability: 'Intimidate', moves: ['Swords Dance'], evs: { spe: 252, atk: 252 } },
     { species: 'Gardevoir', ability: 'Synchronize', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|-activate|p1a: Floatzel|move: Struggle'));
  const [team] = readOff(game);
  Object.assign(team[0], { moves: ['Waterfall'], item: 'Mystic Water', nature: 'Serious' });
  team[0].boxes.standIns = team[0].moves;
  const { built } = await searchReplay({ ...game, sets: [team, game.sets[1]], known: [false, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
