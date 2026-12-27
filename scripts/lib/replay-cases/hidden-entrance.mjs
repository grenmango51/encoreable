import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou@@@!evasionabilitiesclause', [
    [{ species: 'Glimmora', ability: 'Toxic Debris', moves: ['Toxic Spikes'], evs: { spe: 252 } },
      { species: 'Hatterene', ability: 'Magic Bounce', moves: ['Dazzling Gleam'] }],
    [{ species: 'Pikachu', level: 5, ability: 'Static', moves: ['Growl'] },
      { species: 'Golem', level: 5, ability: 'Rock Head', moves: ['Iron Defense'] },
      { species: 'Articuno', ability: 'Snow Cloak', moves: ['Blizzard'] },
      { species: 'Sinistcha', ability: 'Hospitality', item: 'Heavy-Duty Boots', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 1234'], [['move 1, move 1', 'move 1, move 1'], ['', 'switch 3, switch 4']], 0);
  // Taking off Pressure reveals that the other guess gets poisoned.
  Object.assign(game.sets[1][2], { ability: 'Pressure', boxes: { ability: 'assumed' } });
  Object.assign(game.sets[1][3], { item: 'Leftovers', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
