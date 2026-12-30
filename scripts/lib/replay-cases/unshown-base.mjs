import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Garchomp only shows its Z-Move. A common multi-hit base
  // cannot account for this loss, even with its full investment.
  const game = played('gen9nationaldex', [
    [{ species: 'Garchomp', ability: 'Rough Skin', item: 'Dragonium Z', moves: ['Outrage'],
      nature: 'Jolly', evs: { atk: 252, spe: 252 } }],
    [{ species: 'Garganacl', ability: 'Purifying Salt', item: 'Leftovers', moves: ['Iron Defense'],
      nature: 'Careful', evs: { hp: 252, spd: 252 } }],
  ], ['team 1', 'team 1'], [['move 1 zmove', 'move 1']], 0);
  const sets = [readOff(game)[0], game.sets[1]];
  assert.deepEqual(sets[0][0].boxes.shownMoves, []);
  const { built } = await searchReplay({ ...game, battleDate: '2024-06-01', sets, known: [false, true] },
    null, { opening: 3, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
