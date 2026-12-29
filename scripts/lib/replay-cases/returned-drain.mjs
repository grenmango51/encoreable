import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Tapu Fini', ability: 'Misty Surge', moves: ["Nature's Madness", 'Draining Kiss'], evs: { hp: 252 } }],
    [{ species: 'Jumpluff', ability: 'Infiltrator', moves: ['Tailwind', 'Giga Drain'], evs: { def: 4 }, ivs: { hp: 12 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,7');
  // A guessed item fits the first drain, but makes the return drain
  // show 92% instead of 89% with the maxima that fit the first one.
  const sets = readOff(game);
  for (const [s, [set]] of sets.entries()) Object.assign(set, { ability: game.sets[s][0].ability, item: s ? 'Big Root' : '' });
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 20 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
