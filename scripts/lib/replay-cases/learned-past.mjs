import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Geomancy'], item: 'Fairium Z' }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Nasty Plot'] }],
  ], ['team 1', 'team 1'], [['move 1 zmove', 'move 1'], ['move 1', 'move 1']], 0);
  assert(game.observed.some(l => l.includes('|Z-Geomancy|')));
  const sets = readOff(game);
  assert.equal(sets[0][0].item, 'Fairium Z');
  assert.equal(sets[0][0].boxes.item, 'read');
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
