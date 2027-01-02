import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Accelgor', ability: 'Sticky Hold', item: 'Heavy-Duty Boots', moves: ['Spikes'] }],
    [{ species: 'Fennekin', level: 10, ability: 'Magician', moves: ['Psychic'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.includes('|-activate|p1a: Accelgor|ability: Sticky Hold'));
  for (const set of game.sets.flat()) set.level ??= 100;
  for (const [s, item] of ['', 'Heavy-Duty Boots'].entries()) {
    Object.assign(game.sets[s][0], { item, boxes: { item: 'assumed' } });
  }
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
