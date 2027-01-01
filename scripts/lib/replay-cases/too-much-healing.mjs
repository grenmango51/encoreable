import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A low HP IV makes the item give back too much. Both spreads
  // show the same Substitute cost and the same damage.
  const game = played('gen9nationaldex', [
    [{ species: 'Tangrowth', ability: 'Regenerator', item: 'Big Root', moves: ['Substitute', 'Giga Drain'], evs: { hp: 248, spa: 252 } }],
    [{ species: 'Scream Tail', ability: 'Protosynthesis', moves: ['Reflect'], evs: { hp: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0, '1,2,3,7');
  const user = game.sets[0][0];
  Object.assign(user, { level: 100, item: '', boxes: { item: 'assumed' } });
  user.ivs = { hp: 0 };
  const start = await searchReplay({ ...game, known: [false, true] }, null, { opening: 1 });
  const [diff] = start.built.report.diffs;
  assert.match(diff.expected, /92\/100.*drain/);
  assert.match(diff.actual, /89\/100.*drain/);
  const { built, work } = await start.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 3, String(work.rebuilds));
};
