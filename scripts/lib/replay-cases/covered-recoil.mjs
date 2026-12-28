import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both have paid for a Substitute. Only the attack on Regirock's
  // determines recoil, even though Snorlax printed the last HP loss.
  const game = played('gen3ou', [
    [{ species: 'Snorlax', gender: 'M', ability: 'Thick Fat', moves: ['Substitute', 'Double-Edge'], nature: 'Bold',
      evs: { hp: 252 }, ivs: { atk: 0 } }],
    [{ species: 'Regirock', ability: 'Clear Body', moves: ['Substitute', 'Curse'], nature: 'Impish',
      evs: { hp: 252, def: 252 }, ivs: { hp: 29 } }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2']], 0);
  assert(game.observed.includes('|-activate|p2a: Regirock|Substitute|[damage]'));
  const sets = readOff(game);
  for (const set of sets.flat()) set.item = '';
  sets[1][0].ivs = game.sets[1][0].ivs;
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
