import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The first hit can print the right percentage but leave the wrong
  // amount for the later drain. Changing the item to match turn three
  // disturbs that hit again.
  const game = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Tyranitar', gender: 'M', ability: 'Sand Stream', moves: ['Crunch'] },
      { species: 'Celebi', ability: 'Natural Cure', moves: ['Leech Seed', 'Recover'], item: 'Leftovers', evs: { hp: 248, spd: 136 } }],
    [{ species: 'Magneton', ability: 'Magnet Pull', item: 'Quick Claw', moves: ['Thunderbolt', 'Toxic'], evs: { hp: 252, spa: 252 } }],
  ], ['switch 2', 'move 1'], [['move 1', 'move 2'], ['move 2', 'move 2']], 0, '1,2,3,74');
  const sets = readOff(game);
  sets[0] = game.sets[0];
  Object.assign(sets[1][0], game.sets[1][0], { item: 'Magnet' });
  const { built } = await searchReplay({ ...game, sets, known: [true, false] }, null, { opening: 6, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
