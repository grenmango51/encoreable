import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Ditto', ability: 'Imposter', item: 'Waterium Z', moves: ['Transform'] }],
    [{ species: 'Sharpedo', ability: 'Speed Boost', item: 'Sharpedonite', nature: 'Adamant',
      evs: { atk: 252, spe: 252 }, moves: ['Protect', 'Close Combat', 'Liquidation'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 2 mega'], ['move 3 zmove', 'move 1']], 0);
  const sets = readOff(game);
  assert.equal(sets[0][0].item, 'Waterium Z');
  assert.equal(sets[1][0].item, 'Sharpedonite');
  assert.deepEqual(sets[1][0].boxes.shownMoves, ['Protect', 'Close Combat']);
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
