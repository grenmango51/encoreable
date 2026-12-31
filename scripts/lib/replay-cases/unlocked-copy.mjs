import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A guessed scarf made the opening order work, then blocked the second move.
  const game = played('gen9doublesou', [
    [{ species: 'Oricorio', ability: 'Dancer', nature: 'Brave', ivs: { spe: 0 }, moves: ['Agility', 'Quiver Dance'] },
      { species: 'Ditto', ability: 'Limber', moves: ['Transform'] }],
    [{ species: 'Dondozo', ability: 'Unaware', moves: ['Rest'] },
      { species: 'Snom', ability: 'Shield Dust', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1 -1', 'move 1, move 1'], ['move 2, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|move|p1b: Ditto|Quiver Dance|p1b: Ditto|[from] ability: Dancer'));
  Object.assign(game.sets[0][1], { item: 'Choice Scarf', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
