import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Torkoal', ability: 'Drought', moves: ['Iron Defense', 'Solar Beam'] }],
    [{ species: 'Marill', ability: 'Thick Fat', moves: ['Water Gun', 'Rest'], evs: { spa: 252, hp: 4 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
  Object.assign(game.sets[0][0], { item: 'Utility Umbrella', boxes: { item: 'assumed' } });
  Object.assign(game.sets[1][0], { evs: { spa: 0, hp: 4 }, ivs: { spa: 24 } });
  const first = await searchReplay({ ...game, known: [false, false], maxTrials: 1 });
  assert(first.built.report.diffs[0].expected.startsWith('|-anim|'));
  const result = await searchReplay({ ...game, known: [false, false], maxTrials: 20 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
