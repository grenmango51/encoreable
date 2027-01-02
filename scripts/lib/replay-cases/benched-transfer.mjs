import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The pivot with an empty slot takes the item silently. It has
  // already left the field by the time the damage goes missing.
  const play = item => played('gen9ou', [
    [{ species: 'Mew', ability: 'Synchronize', item, moves: ['U-turn'] },
      { species: 'Slowbro', ability: 'Oblivious', moves: ['Calm Mind'] }],
    [{ species: 'Snorlax', ability: 'Thick Fat', item: 'Sticky Barb', moves: ['Curse'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', '']], 0);
  const game = play('Heavy-Duty Boots');
  const damage = game.observed.find(l => l.endsWith('|[from] item: Sticky Barb'));
  assert(damage.startsWith('|-damage|p2a: Snorlax|'));
  assert(!play('').observed.includes(damage));
  Object.assign(game.sets[0][0], { item: '', boxes: readOff(game)[0][0].boxes });
  const { built, sets } = await searchReplay({ ...game, known: [false, true] });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(sets[0][0].item);
};
