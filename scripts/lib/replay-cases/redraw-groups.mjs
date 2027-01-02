import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Many low damage rolls leave exactly the same HP. None can repair
  // a missing move several turns later, even after the intervening heals,
  // and the search must not pay for finding that out one roll at a time.
  const game = played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', gender: 'M', moves: ['Stealth Rock', 'Dragon Claw', 'Swords Dance'] }],
    [{ species: 'Corviknight', ability: 'Pressure', gender: 'M', moves: ['Iron Defense', 'Roost'] }],
  ], ['team 1', 'team 1'], [
    ['move 1', 'move 1'], ...Array(4).fill(['move 2', 'move 2']), ['move 3', 'move 1'],
  ], 0);
  game.sets[0][0].moves.pop();
  const { built, work } = await searchReplay({ ...game, known: [true, true] });
  assert.equal(built.report.diffs[0].turn, 6);
  assert(work.probes <= 100, `${work.probes}`);
};
