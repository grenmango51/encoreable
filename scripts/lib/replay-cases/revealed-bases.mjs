import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both attacks can give the same Z-Move. After Iron Defense,
  // the powered attack needs the other category.
  const game = played('gen9nationaldex', [
    [{ species: 'Regieleki', ability: 'Transistor', item: 'Normalium Z', nature: 'Timid',
      evs: { spa: 252, spe: 252 }, moves: ['Rapid Spin', 'Hyper Beam', 'Reflect', 'Light Screen'] }],
    [{ species: 'Corviknight', ability: 'Pressure', evs: { hp: 252, def: 252 }, nature: 'Bold', moves: ['Roost', 'Iron Defense'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 2'], ['move 2 zmove', 'move 1'], ['move 3', 'move 2'], ['move 4', 'move 2'], ['move 2', 'move 1']], 0);
  const sets = readOff(game);
  assert.deepEqual(sets[0][0].boxes.shownMoves, ['Rapid Spin', 'Reflect', 'Light Screen', 'Hyper Beam']);
  const { built } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 20, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(built.inputLog.includes('>p1 move hyperbeam zmove'));
};
