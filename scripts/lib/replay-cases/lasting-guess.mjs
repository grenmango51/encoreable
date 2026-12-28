import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const screen = (item, turns) => played('gen9doublesou', [
    [{ species: 'Clefable', ability: 'Magic Guard', item, moves: ['Reflect', 'Calm Mind'] },
      { species: 'Slowbro', ability: 'Own Tempo', moves: ['Calm Mind'] }],
    [{ species: 'Slowking', ability: 'Own Tempo', moves: ['Calm Mind'] },
      { species: 'Dusclops', ability: 'Pressure', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], Array.from({ length: turns }, (_, i) =>
    [i ? 'move 2, move 1' : 'move 1, move 1', 'move 1, move 1']), 0);
  const game = screen('Light Clay', 5), sets = readOff(game);
  assert(!game.observed.some(l => l.startsWith('|-sideend|')));
  assert.equal(sets[0][0].boxes.item, 'assumed');
  assert.equal(sets[0][0].item, 'Light Clay');
  for (const other of [screen('Light Clay', 4), screen('', 6)]) {
    assert(!readOff(other)[0][0].boxes.assumedItems?.includes('Light Clay'));
  }
  const { built } = await searchReplay({ ...game, sets: [sets[0], game.sets[1]], known: [false, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
