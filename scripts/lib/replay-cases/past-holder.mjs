import assert from 'node:assert/strict';

export default ({ played, readOff }) => {
  const pivot = { species: 'Scizor', ability: 'Technician', item: 'Heavy-Duty Boots', moves: ['U-turn', 'Knock Off', 'Protect'] };
  const bench = { species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', moves: ['Calm Mind'] };
  const donor = { species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', moves: ['Knock Off', 'Trick', 'Calm Mind'],
    nature: 'Timid', evs: { spe: 252 } };
  const otherFoe = { species: 'Gliscor', ability: 'Poison Heal', item: 'Toxic Orb', moves: ['Knock Off'] };
  const take = [['move 1', 'move 1'], ['switch 2', '']];
  // The pivot leaves before the item can appear. A later loss can
  // reveal it, or the donor can trade its empty slot before the reveal.
  for (const swap of [false, true]) {
    const game = played('gen9ou', [[pivot, bench], [donor, otherFoe]], ['team 12', 'team 12'],
      [...take, ...(swap ? [['move 1', 'move 2'], ['switch 2', 'move 3']] : [['move 1', 'switch 2'], ['switch 2', 'move 1']])], 0);
    assert(game.observed.some(l => swap ? l.includes('|[from] item: Sticky Barb') : l.includes('|Sticky Barb|[from] move: Knock Off')));
    const [[first, other], [giver]] = readOff(game);
    assert.equal(first.item, pivot.item);
    assert.equal(giver.item, donor.item);
    assert.equal(giver.boxes.item, 'assumed');
    if (swap) assert.equal(other.item, bench.item);
  }
  // Another empty holder can take it on contact before it appears.
  const second = { species: 'Corviknight', ability: 'Pressure', item: 'Leftovers', moves: ['Roost', 'Brave Bird'] };
  const game = played('gen9ou', [[pivot, bench], [second, donor]], ['team 12', 'team 12'],
    [['move 2', 'move 1'], ['move 3', 'switch 2'], ...take, ['move 1', 'switch 2'], ['switch 2', 'move 2']], 0);
  assert(game.observed.some(l => l.startsWith('|-damage|p2a: Corviknight|') && l.endsWith('|[from] item: Sticky Barb')));
  const [[first], [last, giver]] = readOff(game);
  assert.equal(first.item, pivot.item);
  assert.equal(last.item, second.item);
  assert.equal(giver.boxes.item, 'assumed');
  assert.equal(giver.item, donor.item);
};
