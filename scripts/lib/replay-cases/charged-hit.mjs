import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const play = foe => played('gen9ou', [
    [{ species: 'Torkoal', ability: 'Drought', moves: ['Iron Defense', 'Solar Beam'] }],
    [{ species: 'Marill', ...foe }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
  const game = play({ ability: 'Thick Fat', moves: ['Water Gun', 'Rest'], evs: { spa: 252, hp: 4 } });
  Object.assign(game.sets[0][0], { item: 'Utility Umbrella', boxes: { item: 'assumed' } });
  Object.assign(game.sets[1][0], { evs: { spa: 0, hp: 4 }, ivs: { spa: 24 } });
  const first = await searchReplay({ ...game, known: [false, false], maxTrials: 1 });
  assert(first.built.report.diffs[0].expected.startsWith('|-anim|'));
  const result = await searchReplay({ ...game, known: [false, false], maxTrials: 20 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));

  // The guessed ability and item together account for the earlier
  // attack. Try both changes before refitting the spreads.
  const pair = play({ ability: 'Huge Power', moves: ['Aqua Jet', 'Rest'], evs: { hp: 252, atk: 252 } });
  Object.assign(pair.sets[0][0], { level: 100, item: 'Utility Umbrella', boxes: { item: 'assumed' } });
  Object.assign(pair.sets[1][0], { level: 100, ability: 'Thick Fat', boxes: { ability: 'assumed' } });
  const answer = await searchReplay({ ...pair, known: [false, false], maxTrials: 10 });
  assert(answer.built.report.complete, JSON.stringify(answer.built.report.diffs[0]));
};
