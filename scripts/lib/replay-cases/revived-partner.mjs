import assert from 'node:assert/strict';

export default async function ({ played, searchReplay }) {
  const play = (last, choices) => played('gen9doublesou', [
    [{ species: 'Rabsca', ability: 'Telepathy', moves: ['Revival Blessing', 'Protect'], item: 'Leppa Berry' },
      { species: 'Azelf', ability: 'Levitate', moves: ['Explosion'] },
      { species: 'Weezing', ability: 'Levitate', moves: ['Explosion'] }],
    [{ species: 'Gholdengo', ability: 'Good as Gold', moves: ['Nasty Plot'] }, last],
  ], ['team 123', 'team 12'], choices, 0);
  // The simulator brings the revived ally straight back. When it faints
  // again before upkeep, the player still needs to choose its replacement.
  const active = play({ species: 'Dusknoir', ability: 'Pressure', moves: ['Shadow Punch'],
    item: 'Choice Band', ivs: { spe: 0 } }, [
    ['move 1, move 1', 'move 1, move 1 2'], ['switch 2, pass', ''], ['pass, switch 3', ''],
  ]);
  assert.equal(active.observed.filter(l => l === '|faint|p1b: Azelf').length, 2);
  // The same heal on the bench. Now sending Azelf back in is a choice.
  const bench = play({ species: 'Dusclops', ability: 'Pressure', moves: ['Calm Mind'] }, [
    ['move 2, move 1', 'move 1, move 1'], ['pass, switch 3', ''],
    ['move 1, move 1', 'move 1, move 1'], ['switch 3, pass', ''], ['pass, switch 3', ''],
  ]);
  for (const game of [active, bench]) {
    assert(game.observed.some(l => l.startsWith('|-heal|p1: Azelf|')));
    const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 1 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
}
