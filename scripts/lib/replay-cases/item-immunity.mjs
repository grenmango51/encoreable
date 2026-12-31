import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The immunity line names no cause. Either an immunity by type
  // or the balloon explains it, but only one fits the earlier hit.
  const game = played('gen9nationaldex', [
    [{ species: 'Florges', ability: 'Flower Veil', moves: ['Hidden Power Ground'], nature: 'Modest', evs: { spa: 252 } }],
    [{ species: 'Heatran', ability: 'Flash Fire', item: 'Leftovers', moves: ['Toxic'], evs: { hp: 248 } },
      { species: 'Gholdengo', ability: 'Good as Gold', item: 'Air Balloon', moves: ['Nasty Plot'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2']], 2, '1,2,3,7');
  const sets = [readOff(game)[0], game.sets[1]];
  sets[0][0].moves = ['Hidden Power Fighting'];
  const { built, sets: found } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
  assert.equal(found[0][0].moves[0], 'Hidden Power Ground');
};
