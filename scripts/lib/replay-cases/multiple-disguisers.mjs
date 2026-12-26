import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The disguise never breaks. The move is legal for either of them, never for the one shown.
  const game = played('gen9nationaldex', [
    [{ species: 'Zorua', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Heatran', ability: 'Flash Fire', moves: ['Stealth Rock'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 213', 'team 1'], [['move 1', 'move 1'], ['switch 3', 'move 1'], ['move 1', 'move 1']], 0);
  assert(game.observed.includes('|move|p1a: Heatran|Nasty Plot|p1a: Heatran'));
  const sets = readOff(game);
  for (const set of sets[0]) assert(!set.boxes.shownMoves.includes('Nasty Plot'));
  for (const set of sets[0].slice(0, 2)) assert(set.moves.includes('Nasty Plot'));
  assert.deepEqual(sets[0][2].boxes.shownMoves, ['Stealth Rock']);
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false] });
  assert(built.report.complete && work.rebuilds <= 10, JSON.stringify(built.report.diffs[0]));
};
