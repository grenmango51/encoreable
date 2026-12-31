import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // At the guessed maximum, Big Root reproduces the drain exactly.
  // Restoring the screen's duration requires a smaller HP maximum.
  const game = played('gen9ou', [
    [{ species: 'Klefki', ability: 'Prankster', item: 'Light Clay', ivs: { hp: 19 }, evs: { hp: 4, atk: 252 },
      moves: ['Light Screen', 'Draining Kiss', 'Calm Mind'] }],
    [{ species: 'Ting-Lu', ability: 'Vessel of Ruin', evs: { hp: 252, spd: 112 }, moves: ['Ruination', 'Spikes'] }],
  ], ['team 1', 'team 1'], [1, 2, 3, 3, 3].map((j, i) => ['move ' + j, i ? 'move 2' : 'move 1']), 0, '1,2,3,1');
  for (const set of game.sets.flat()) set.level = 100;
  const holder = game.sets[0][0];
  Object.assign(holder, { item: 'Big Root', boxes: readOff(game)[0][0].boxes });
  holder.evs.hp = 252;
  holder.ivs.hp = 31;
  const start = await searchReplay({ ...game, known: [false, true] }, null, { opening: 1 });
  assert.match(start.built.report.diffs[0].actual, /^\|-sideend\|/);
  const { built, sets, work } = await start.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert.equal(sets[0][0].item, 'Light Clay');
  assert(work.rebuilds <= 4, String(work.rebuilds));
};
