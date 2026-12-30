import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The replacement never used its own HP for the Substitute. Both
  // guesses give Floatzel the same recoil line, but only one fits its heal.
  const play = (hp, own, seed) => played('gen9doublesou', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Protect'] },
     { species: 'Floatzel', ability: 'Swift Swim', moves: ['Wave Crash'], evs: { hp: own, atk: 252 } }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] },
     { species: 'Sceptile', ability: 'Overgrow', moves: ['Shed Tail'], evs: { hp, spe: 252 } },
     { species: 'Iron Hands', ability: 'Quark Drive', moves: ['Protect'] }],
  ], ['team 12', 'team 123'], [['move 1, move 1 2', 'move 1, move 1'], ['', 'pass, switch 3']], 0, '1,2,3,' + seed);
  // A packed team can omit the default level. Both representations
  // need the same maxima, even when the last heal reaches full HP.
  for (const game of [play(100, 4, 4), play(24, 248, 1218), play(116, 4, 1255)]) {
    for (const explicit of [false, true]) {
      const sets = game.sets.map(team => team.map(set => explicit ? { ...set, level: 100 } : set));
      sets[1][1] = { ...sets[1][1], evs: { hp: 252, spe: 252 } };
      const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 6 });
      assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    }
  }
};
