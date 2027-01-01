import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A damage item and a defensive item together explain the hits.
  // Restoring the screen's duration requires changing both holders.
  const game = played('gen9ou', [
    [{ species: 'Clefable', ability: 'Magic Guard', item: 'Light Clay', nature: 'Modest',
      moves: ['Light Screen', 'Moonblast', 'Calm Mind'], evs: { hp: 252, spa: 252, spe: 6 } }],
    [{ species: 'Blissey', ability: 'Natural Cure', nature: 'Rash', moves: ['Pound'],
      evs: { hp: 252, def: 252, spe: 6 }, ivs: { spd: 28 } }],
  ], ['team 1', 'team 1'], [1, 2, 2, 3, 3].map(i => ['move ' + i, 'move 1']), 0, '1,2,3,3');
  for (const set of game.sets.flat()) set.level = 100;
  const [[attacker], [target]] = game.sets;
  Object.assign(attacker, { item: 'Life Orb', boxes: readOff(game)[0][0].boxes });
  Object.assign(target, { item: 'Assault Vest', boxes: { item: 'assumed' } });
  target.ivs.spd = 0;
  const start = await searchReplay({ ...game, known: [false, false], budgetScale: 0.02 }, null, { opening: 1 });
  assert.match(start.built.report.diffs[0].actual, /^\|-sideend\|/);
  const { built, sets } = await start.more(({ work }) => work.rebuilds >= 20);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert.equal(sets[0][0].item, 'Light Clay');
  assert.notEqual(sets[1][0].item, 'Assault Vest');
};
