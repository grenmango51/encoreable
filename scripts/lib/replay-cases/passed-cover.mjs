import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Substitute', 'Baton Pass'] },
      { species: 'Gyarados', gender: 'M', ability: 'Intimidate', moves: ['Taunt'] }],
    [{ species: 'Kangaskhan', gender: 'F', ability: 'Early Bird', moves: ['Protect', 'Seismic Toss'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1'], ['switch 2', ''], ['move 1', 'move 2']], 0);
  assert(game.observed.includes('|-activate|p1a: Gyarados|Substitute|[damage]'));
  const sets = readOff(game);
  sets[1] = game.sets[1];
  Object.assign(sets[0][0], { item: '', ivs: { hp: 3 } });
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 16 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
