import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Neither change alone makes a miss possible. The target no
  // longer guarantees a hit and the user lowers its own accuracy.
  const game = played('gen9nationaldex', [
    [{ species: 'Dracozolt', ability: 'Hustle', moves: ['Dragon Claw'] }],
    [{ species: 'Machamp', ability: 'Guts', moves: ['Bulk Up'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.some(l => l.endsWith('|[miss]')));
  for (const [s, ability] of ['Sand Rush', 'No Guard'].entries()) {
    Object.assign(game.sets[s][0], { ability, boxes: { ability: 'assumed' } });
  }
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
