import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A held item acts immediately after the screen wears off. With
  // a guessed extender, only the other side's item is announced.
  const game = played('gen9doublesou', [
    [{ species: 'Grimmsnarl', ability: 'Prankster', moves: ['Light Screen', 'Bulk Up'] },
      { species: 'Vaporeon', ability: 'Water Absorb', moves: ['Calm Mind'] },
      { species: 'Oranguru', ability: 'Inner Focus', moves: ['Calm Mind'] }],
    [{ species: 'Slowking', ability: 'Own Tempo', moves: ['Calm Mind'] },
      { species: 'Chansey', ability: 'Natural Cure', moves: ['Calm Mind'] },
      { species: 'Ursaluna', ability: 'Guts', item: 'Flame Orb', moves: ['Swords Dance'] }],
  ], ['team 123', 'team 123'], Array.from({ length: 5 }, (_, i) =>
    [i === 1 ? 'switch 3, move 1' : 'move 1, move 1', i === 4 ? 'move 1, switch 3' : 'move 1, move 1']), 0);
  const end = game.observed.findIndex(l => l.startsWith('|-sideend|'));
  assert(end > 0 && game.observed[end + 1].endsWith('|[from] item: Flame Orb'));
  const [[setter]] = readOff(game);
  assert.equal(setter.boxes.item, 'assumed');
  assert(!setter.boxes.barredItems?.includes('Light Clay'));
  Object.assign(game.sets[0][0], { item: setter.item, boxes: setter.boxes });
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
