import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Substitute'] },
      { species: 'Incineroar', ability: 'Blaze', item: 'Leftovers', moves: ['Substitute'], evs: { spe: 240 } }],
    [{ species: 'Dusclops', ability: 'Pressure', moves: ['Night Shade'] },
      { species: 'Vaporeon', ability: 'Water Absorb', item: 'Leftovers', moves: ['Helping Hand'], evs: { spe: 52 } }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 -2, move 1 -1']], 0);
  assert.deepEqual(game.observed.filter(l => l.startsWith('|-heal|')).map(l => l.split('|')[2]),
    ['p1b: Incineroar', 'p2b: Vaporeon']);
  // A guessed third heal masks the order of the two real ones.
  Object.assign(game.sets[0][0], { item: 'Leftovers', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
