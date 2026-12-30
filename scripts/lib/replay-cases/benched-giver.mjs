import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The recipient leaves at 15% and comes back at 15%. A guess at the
  // donor's maximum fills it on return, but the replay leaves it short.
  const game = played('gen9ou', [
    [{ species: 'Hoopa-Unbound', ability: 'Magician', item: 'Heavy-Duty Boots', nature: 'Adamant',
      evs: { hp: 4, atk: 252 }, moves: ['Drain Punch', 'Knock Off'] },
    { species: 'Alomomola', ability: 'Regenerator', item: 'Heavy-Duty Boots', evs: { hp: 0, def: 252 }, moves: ['Wish', 'Flip Turn'] }],
    [{ species: 'Tyranitar', ability: 'Unnerve', item: 'Heavy-Duty Boots', nature: 'Adamant',
      evs: { atk: 252 }, moves: ['Crunch', 'Dragon Dance', 'Protect'] }],
  ], ['team 12', 'team 1'], [['move 2', 'move 1'], ['switch 2', 'move 2'], ['move 1', 'move 3'], ['switch 2', 'move 2']], 0, '1,2,3,8');
  assert(game.observed.includes('|-heal|p1a: Hoopa|93/100|[from] move: Wish|[wisher] Alomomola'));
  for (const set of game.sets.flat()) set.level = 100;
  game.sets[0][1].evs.hp = 252;
  const { built } = await searchReplay({ ...game, known: [false, true] }, null, { opening: 9, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
