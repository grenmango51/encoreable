import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Hariyama', ability: 'Sheer Force', item: 'Air Balloon', moves: ['Fake Out'] },
      { species: 'Mew', ability: 'Synchronize', moves: ['Calm Mind'] }],
    [{ species: 'Pikachu', level: 5, ability: 'Lightning Rod', item: 'Focus Sash', moves: ['Growl'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|-enditem|p2a: Pikachu|Focus Sash'));
  const [ours] = readOff(game);
  Object.assign(ours[0], { ability: 'Guts', moves: ['Fake Out'] });
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 2 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
