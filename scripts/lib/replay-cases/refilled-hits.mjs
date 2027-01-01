import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both hits and the first recovery match. Even after returning to
  // full HP, the second recovery needs a maximum that fits both hits.
  const game = played('gen9doublesou', [
    [{ species: 'Diancie', ability: 'Clear Body', item: 'Leftovers', moves: ['Iron Defense'], evs: { hp: 252, spd: 36 } },
      { species: 'Slowking', ability: 'Own Tempo', moves: ['Calm Mind'] }],
    [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Fairy Wind', 'Growth'] },
      { species: 'Gholdengo', ability: 'Good as Gold', moves: ['Nasty Plot', 'Shadow Ball'] }],
  ], ['team 12', 'team 12'], ['move 1 1, move 1', 'move 2, move 1', 'move 2, move 2 1']
    .map(choice => ['move 1, move 1', choice]), 0, '1,2,3,4');
  const [[holder]] = readOff(game);
  Object.assign(game.sets[0][0], { evs: { hp: 244, spd: 44 }, boxes: holder.boxes });
  const start = await searchReplay({ ...game, known: [false, true], budgetScale: 0.03 }, null, { opening: 1 });
  const diff = start.built.report.diffs[0];
  assert.equal(diff.turn, 3);
  assert.match(diff.actual, /^\|-heal\|.*\|24\/100\|/);
  const { built, work } = await start.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 4, String(work.rebuilds));
};
