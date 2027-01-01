import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The damage fits an empty slot and low Defence. Restoring the
  // item for the announcement also requires refitting that hit.
  const game = played('gen9ou', [
    [{ species: 'Gastrodon', ability: 'Sticky Hold', item: 'Covert Cloak', moves: ['Rain Dance'], evs: { hp: 252, def: 252 } }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Knock Off'], evs: { atk: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const target = game.sets[0][0];
  Object.assign(target, { level: 100, item: '', evs: { hp: 252, def: 0 }, ivs: { def: 0 }, boxes: { item: 'assumed' } });
  const start = await searchReplay({ ...game, known: [false, true] }, null, { opening: 1 });
  assert.match(start.built.report.diffs[0].expected, /ability: Sticky Hold$/);
  const result = await start.more(() => true);
  assert(result.work.rebuilds <= 6, String(result.work.rebuilds));
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
