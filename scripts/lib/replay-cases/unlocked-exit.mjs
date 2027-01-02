import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Blaziken', ability: 'Speed Boost', item: 'Life Orb', moves: ['Protect'] },
      { species: 'Jellicent', ability: 'Water Absorb', moves: ['Recover'] }],
    [{ species: 'Furret', ability: 'Frisk', moves: ['Endeavor', 'Pursuit'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 2']], 0);
  assert(game.observed.includes('|-activate|p1a: Blaziken|move: Pursuit'));
  const sets = readOff(game);
  sets[1][0].item = 'Choice Scarf';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], battleDate: '2024-10-19' },
    null, { opening: 15, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
