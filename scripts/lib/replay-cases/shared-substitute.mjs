import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The replacement never used its own HP for the Substitute. Both
  // guesses give Floatzel the same recoil line, but only one fits its heal.
  const game = played('gen9doublesou', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Protect'] },
     { species: 'Floatzel', ability: 'Swift Swim', moves: ['Wave Crash'], evs: { hp: 4, atk: 252 } }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] },
     { species: 'Sceptile', ability: 'Overgrow', moves: ['Shed Tail'], evs: { hp: 100, spe: 252 } },
     { species: 'Iron Hands', ability: 'Quark Drive', moves: ['Protect'] }],
  ], ['team 12', 'team 123'], [['move 1, move 1 2', 'move 1, move 1'], ['', 'pass, switch 3']], 0);
  const team = game.sets[1].slice();
  team[1] = { ...team[1], evs: { hp: 252, spe: 252 } };
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], team], known: [true, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
