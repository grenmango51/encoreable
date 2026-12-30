import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Two Berries give the same type. The weaker one can match the
  // first hit by raising Attack, then overshoots on Waterfall.
  const game = played('gen9nationaldex', [
    [{ species: 'Gyarados', ability: 'Intimidate', item: 'Lansat Berry', nature: 'Adamant',
      evs: { atk: 252, spe: 252 }, moves: ['Natural Gift', 'Waterfall', 'Earthquake'] }],
    [{ species: 'Alomomola', ability: 'Regenerator', nature: 'Bold',
      evs: { hp: 252, def: 252 }, moves: ['Wish'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 3', 'move 1']], 0, '1,2,3,7');
  const sets = readOff(game);
  assert.equal(sets[0][0].boxes.item, 'assumed');
  const { built } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 8, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
