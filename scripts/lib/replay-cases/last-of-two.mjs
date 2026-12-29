import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // After gaining HP from Slowbro, Whimsicott takes Garchomp's
  // last 5%. Its own maximum must allow both gains, then another
  // from Slowbro, with one roll for the earlier hit on Garchomp.
  const game = played('gen9doublesou', [
    [{ species: 'Whimsicott', ability: 'Prankster', nature: 'Timid', item: 'Focus Sash',
      moves: ['Leech Seed', 'Protect'], evs: { hp: 228, spe: 252 } },
    { species: 'Snorlax', ability: 'Thick Fat', nature: 'Adamant', item: 'Expert Belt',
      moves: ['Ice Punch', 'Amnesia'], evs: { hp: 252, atk: 252 } }],
    [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Adamant',
      moves: ['Poison Jab', 'Swords Dance'], evs: { hp: 252, atk: 252 } },
    { species: 'Slowbro', ability: 'Own Tempo', nature: 'Bold', moves: ['Calm Mind'], evs: { hp: 252, def: 252 } }],
  ], ['team 12', 'team 12'], [['move 1 2, move 1 1', 'move 1 1, move 1'], ['move 1 1, move 2', 'move 2, move 1']], 0, '1,2,3,14');
  for (const set of game.sets.flat()) set.level = 100;
  const start = await searchReplay({ ...game, known: [false, false] }, null, { opening: 1 });
  assert.match(start.built.report.diffs[0].expected, /Whimsicott\|22\/100/);
  const { built, work } = await start.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 3, String(work.rebuilds));
};
