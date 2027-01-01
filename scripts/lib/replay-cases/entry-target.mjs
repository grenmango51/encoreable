import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The guessed item keeps the entrant out of the spread. Removing it
  // lets the move hit but also exposes an earlier entry hazard.
  const game = played('gen9doublesou', [
    [{ species: 'Venusaur', ability: 'Overgrow', moves: ['Growth'] },
      { species: 'Swampert', ability: 'Torrent', moves: ['Protect', 'Bulldoze'] },
      { species: 'Cresselia', ability: 'Levitate', item: 'Heavy-Duty Boots', moves: ['Moonlight'] }],
    [{ species: 'Glimmora', ability: 'Toxic Debris', moves: ['Toxic Spikes'] },
      { species: 'Weezing-Galar', ability: 'Neutralizing Gas', moves: ['Haze'] }],
  ], ['team 123', 'team 12'], [['move 1, move 1', 'move 1, move 1'],
    ['switch 3, move 2', 'move 1, move 1']], 0);
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[0][2], { item: 'Ability Shield', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 24 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
