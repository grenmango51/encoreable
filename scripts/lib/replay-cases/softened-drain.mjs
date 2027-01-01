import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A larger target without a defensive item shows the right loss,
  // but that same roll gives its attacker too much HP.
  const game = played('gen9ou', [
    [{ species: 'Sylveon', ability: 'Pixilate', nature: 'Modest', moves: ['Draining Kiss'], evs: { hp: 252, spa: 252 } }],
    [{ species: 'Dragonite', ability: 'Inner Focus', nature: 'Careful', item: 'Assault Vest', moves: ['Iron Head'], evs: { spe: 4 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  for (const set of game.sets.flat()) set.level = 100;
  const target = game.sets[1][0];
  Object.assign(target, { item: '', boxes: { item: 'assumed' } });
  Object.assign(target.evs, { hp: 252, spd: 252 });
  const start = await searchReplay({ ...game, known: [false, false] }, null, { opening: 1 });
  const [diff] = start.built.report.diffs;
  assert.match(diff.expected, /65\/100.*drain/);
  assert.match(diff.actual, /69\/100.*drain/);
  const { built, work } = await start.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 3, String(work.rebuilds));
};
