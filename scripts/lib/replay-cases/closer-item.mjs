import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Moving the stats alone gets closer than the item alone. Trying
  // them together reproduces the ten percent left on the target.
  const game = played('gen9ou', [
    [{ species: 'Arcanine', ability: 'Flash Fire', nature: 'Bold',
      moves: ['Howl'], evs: { hp: 244, def: 120, spe: 120 } }],
    [{ species: 'Great Tusk', ability: 'Protosynthesis', nature: 'Adamant', item: 'Choice Band',
      moves: ['Bulldoze'], evs: { hp: 252, atk: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,269');
  for (const set of game.sets.flat()) Object.assign(set, { level: 100, item: '', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));

  // The first fitting item prevents the next move. Another gives
  // itself away immediately after the hit. A third fits both turns.
  const second = played('gen9ou', [
    [{ species: 'Mew', ability: 'Synchronize', nature: 'Timid',
      moves: ['Calm Mind'], evs: { hp: 252, spe: 252 } }],
    [{ species: 'Corviknight', ability: 'Pressure', nature: 'Impish', item: 'Fist Plate',
      moves: ['Body Press', 'Iron Defense'], evs: { hp: 252, def: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0, '1,2,3,4');
  for (const set of second.sets.flat()) Object.assign(set, { level: 100, item: '', boxes: { item: 'assumed' } });
  Object.assign(second.sets[1][0], { nature: 'Serious', evs: { hp: 252 }, ivs: { def: 10 } });
  const result = await searchReplay({ ...second, known: [false, false], maxTrials: 20 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
