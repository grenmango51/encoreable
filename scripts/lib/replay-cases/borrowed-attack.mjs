import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both hits read Hydreigon's Attack and Defence. Only the first
  // can be strengthened by an item on Darkrai.
  const game = played('gen9ou', [
    [{ species: 'Hydreigon', ability: 'Levitate', evs: { atk: 252 }, ivs: { def: 12 }, nature: 'Lonely', moves: ['Nasty Plot'] }],
    [{ species: 'Darkrai', ability: 'Bad Dreams', item: 'Black Glasses', nature: 'Timid',
      evs: { spe: 252 }, moves: ['Confuse Ray', 'Foul Play'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0, '1,2,3,25');
  assert(game.observed.some(l => l.endsWith('[from] confusion')));
  const sets = readOff(game);
  Object.assign(sets[0][0], { nature: 'Lonely', evs: { atk: 252 }, ivs: { def: 12 } });
  sets[1][0].item = 'Heavy-Duty Boots';
  const { built } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 12, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
