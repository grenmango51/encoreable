import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The first hit can print 99% at several happiness values.
  // Lowering Attack to fit the sand leaves too little for Fling.
  const game = played('gen9nationaldex', [
    [{ species: 'Vikavolt', ability: 'Levitate', item: 'Focus Sash', nature: 'Modest',
      evs: { hp: 252, spa: 252 }, moves: ['Sticky Web'] }],
    [{ species: 'Tyranitar', item: 'Iron Ball', ability: 'Sand Stream', nature: 'Adamant',
      happiness: 255, evs: { hp: 252, atk: 252 }, moves: ['Frustration', 'Fling'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0, '1,2,3,7');
  const { built } = await searchReplay({ ...game, sets: readOff(game), known: [false, false], battleDate: '2025-11-02' },
    null, { opening: 8, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
