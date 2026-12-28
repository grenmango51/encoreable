import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', item: 'Leftovers', moves: ['Substitute'] },
     { species: 'Chansey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
    [{ species: 'Rillaboom', ability: 'Overgrow', moves: ['Substitute'] },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0, '1,2,3,20');
  const heals = game.observed.filter(l => l.startsWith('|-heal|'));
  assert.deepEqual(heals.map(l => l.slice(7, 10)), ['p1a', 'p2a', 'p1a']);
  const [ours] = readOff(game);
  ours[0].nature = 'Serious';
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 2 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
