import assert from 'node:assert/strict';

const against = { species: 'Bronzong', ability: 'Levitate', item: 'Leftovers', moves: ['Reflect', 'Calm Mind', 'Trick Room'] };
const GAMES = [
  // Both sides put up the same screen, and only the later one lasts as long as it does in the guess.
  { first: ['Reflect', 'Bulk Up'], item: 'Leftovers', guess: 'Light Clay', choices: [['move 1', 'move 2'], ['move 2', 'move 1'], ...Array(3).fill(['move 2', 'move 2'])], shown: '|-sideend|p1: A|Reflect' },
  // Another thing ends where the guess has the screen end, which is the line that was not to come yet.
  { first: ['Reflect', 'Bulk Up'], item: 'Light Clay', guess: '', choices: [['move 1', 'move 3'], ...Array(4).fill(['move 2', 'move 2'])], shown: '|-fieldend|move: Trick Room' },
];

// What ends at the wrong time was begun by one that holds something else. That is asked about where it began.
export default async ({ played, searchReplay }) => {
  for (const { first, item, guess, choices, shown } of GAMES) {
    const game = played('gen9ou', [[{ species: 'Grimmsnarl', ability: 'Prankster', item, moves: first }], [against]], ['team 1', 'team 1'], choices, 0);
    assert(game.observed.some(line => line.startsWith(shown)), shown);
    const sets = structuredClone(game.sets);
    Object.assign(sets[0][0], { item: guess, boxes: { ...sets[0][0].boxes, item: 'assumed' } });
    const { built, work } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 6 });
    assert(built.report.complete, JSON.stringify([shown, built.report.diffs[0], work]));
  }
};
