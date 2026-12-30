import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Changing forme between attacks need not reset an item's
  // counter. The third hit also sees the raised Defence.
  const game = played('gen9nationaldex', [
    [{ species: 'Morpeko', item: 'Metronome', ability: 'Hunger Switch', moves: ['Aura Wheel'],
      nature: 'Jolly', evs: { atk: 112, spe: 252 } }],
    [{ species: 'Snorlax', item: 'Leftovers', ability: 'Thick Fat', moves: ['Curse', 'Amnesia'],
      nature: 'Adamant', evs: { hp: 252, def: 112 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 2'], ['move 1', 'move 1'], ['move 1', 'move 1']], 0, '1,2,3,1');
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[0][0], { item: 'Heavy-Duty Boots', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 8, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
