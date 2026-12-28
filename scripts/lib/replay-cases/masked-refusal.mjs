import assert from 'node:assert/strict';

// Only the refusal names the first move. Either possible disguiser can
// choose it, and the face returns later to use a different move.
export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Zorua', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Trick'] },
      { species: 'Heatran', ability: 'Flash Fire', moves: ['Stealth Rock'] }],
    [{ species: 'Crobat', ability: 'Inner Focus', moves: ['Taunt', 'Roost'] }],
  ], ['team 123', 'team 1'], [['move 1', 'move 1'], ['switch 3', 'move 2'], ['move 1', 'move 2']], 0);
  assert(game.observed.includes('|cant|p1a: Heatran|move: Taunt|Nasty Plot'));
  const sets = readOff(game);
  for (const set of sets[0]) assert(!set.boxes.shownMoves.includes('Nasty Plot'));
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 20 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
