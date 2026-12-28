import assert from 'node:assert/strict';

// The boost puts Special Attack below Speed. To fit the last hit
// without losing the order before the pivot, try Speed gear on the rival.
export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Torkoal', ability: 'Drought', moves: ['Lava Plume'] },
      { species: 'Walking Wake', ability: 'Protosynthesis', item: 'Choice Specs', nature: 'Timid',
        evs: { spa: 244, spe: 252 }, moves: ['Flip Turn', 'Flamethrower'] }],
    [{ species: 'Gengar', ability: 'Cursed Body', item: 'Choice Scarf', nature: 'Timid',
      evs: { spa: 252, spe: 252 }, moves: ['Night Shade'] },
      { species: 'Ogerpon-Wellspring', ability: 'Water Absorb', item: 'Wellspring Mask', moves: ['Spikes'] }],
  ], ['team 12', 'team 12'], [['switch 2', 'move 1'], ['move 1', 'move 1'], ['switch 2', ''], ['switch 2', 'move 1'], ['move 2', 'switch 2']], 0, '1,2,3,4');
  const sets = readOff(game);
  Object.assign(sets[0][1], { item: 'Choice Specs', ivs: { spa: 1, spe: 10 } });
  sets[1][0].item = '';
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 65, pause: true });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
