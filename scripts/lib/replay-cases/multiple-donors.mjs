import assert from 'node:assert/strict';

export default async ({ played, readOff }) => {
  // Either of the first two can give away the scarf. The teammate
  // whose name the swap prints actually brought a different item.
  const play = first => played('gen9ou', [
    [{ species: 'Zorua-Hisui', ability: 'Illusion', item: first ? 'Choice Scarf' : '', moves: ['Trick', 'Protect'] },
      { species: 'Zoroark', ability: 'Illusion', item: first ? '' : 'Choice Scarf', moves: ['Trick', 'Protect'] },
      { species: 'Deoxys-Speed', ability: 'Pressure', item: 'Life Orb', moves: ['Psycho Boost'] }],
    [{ species: 'Minior', ability: 'Shields Down', item: 'Focus Sash', moves: ['Shell Smash'] }],
  ], [first ? 'team 123' : 'team 213', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  const a = play(true), b = play(false);
  const lines = game => game.observed.filter(l => !l.startsWith('|t:|'));
  assert.deepEqual(lines(a), lines(b));
  assert(a.observed.includes('|-item|p2a: Minior|Choice Scarf|[from] move: Trick'));
  const [ours, theirs] = readOff(a);
  for (const set of ours) {
    assert.equal(set.boxes.item, 'assumed');
    assert(set.boxes.assumedItems.includes('Choice Scarf'));
    assert(!set.boxes.barredItems?.includes('Choice Scarf'));
  }
  assert.equal(theirs[0].item, 'Focus Sash');
  assert.equal(theirs[0].boxes.item, 'read');
};
