import assert from 'node:assert/strict';

export default ({ played, readOff }) => {
  // After losing its item, the attacker touched both foes. The one
  // that then gave nothing in a swap need not have started empty.
  const game = played('gen9ou', [
    [{ species: 'Alomomola', ability: 'Regenerator', item: 'Heavy-Duty Boots', moves: ['Waterfall'] },
      { species: 'Gholdengo', ability: 'Good as Gold', item: 'Choice Scarf', moves: ['Trick'] }],
    [{ species: 'Gliscor', ability: 'Poison Heal', item: 'Toxic Orb', moves: ['Knock Off'] },
      { species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', moves: ['Wish'] }],
  ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2'], ['switch 2', 'move 1'], ['move 1', 'move 1']], 0);
  assert(game.observed.includes('|-enditem|p1a: Gholdengo|Choice Scarf|[silent]|[from] move: Trick'));
  assert(game.observed.some(l => l.endsWith('|[from] item: Sticky Barb')));
  const [[attacker], [, donor]] = readOff(game);
  assert.equal(attacker.item, 'Heavy-Duty Boots');
  assert.equal(donor.item, 'Sticky Barb');
  assert.equal(donor.boxes.item, 'assumed');
};
