import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both bars show 7% after the two HP values meet. Only some of
  // those integers explain the drain immediately after the knockout.
  const game = played('gen9ou', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Wood Hammer'] },
      { species: 'Araquanid', ability: 'Water Bubble', item: 'Custap Berry', moves: ['Endure', 'Endeavor'], evs: { hp: 184, atk: 252 } }],
    [{ species: 'Ogerpon-Wellspring', ability: 'Water Absorb', item: 'Wellspring Mask',
      moves: ['Swords Dance', 'Horn Leech'], evs: { atk: 252, spe: 252 } }],
  ], ['team 12', 'team 1'], [['switch 2', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 2']], 0, '1,2,3,1');
  const { built } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] }, null, { opening: 35, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
