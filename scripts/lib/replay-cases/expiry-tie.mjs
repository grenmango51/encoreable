import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Swalot', ability: 'Liquid Ooze', moves: ['Encore'] },
      { species: 'Celebi', ability: 'Natural Cure', moves: ['Substitute'], item: 'Leftovers' }],
    [{ species: 'Charizard', ability: 'Blaze', moves: ['Substitute'], item: 'Leftovers' }],
  ], ['move 1', 'move 1'], [['switch 2', 'move 1'], ['move 1', 'move 1']], 0, '1,2,3,6');
  assert.deepEqual(game.observed.slice(-5, -2).map(l => l.split('|')[2]), ['p2a: Charizard', 'p1a: Celebi', 'p2a: Charizard']);
  const sets = structuredClone(game.sets);
  sets[1][0].evs.spe = 100;
  const result = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 16 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
