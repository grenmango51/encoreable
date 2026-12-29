import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both guesses suppress the drop. Keep the hit tiny so changing
  // the attacker's ability doesn't change the HP display.
  const game = played('gen9doublesou', [
    [{ species: 'Landorus', ability: 'Sand Force', level: 5, moves: ['Rock Tomb'] },
      { species: 'Vaporeon', ability: 'Water Absorb', moves: ['Protect'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
      { species: 'Bronzong', ability: 'Levitate', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|-unboost|p2a: Slowbro|spe|1'));
  const sets = readOff(game);
  sets.forEach((team, s) => team.forEach((set, i) => Object.assign(set, game.sets[s][i])));
  sets[0][0].ability = 'Sheer Force';
  sets[1][0].item = 'Covert Cloak';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
