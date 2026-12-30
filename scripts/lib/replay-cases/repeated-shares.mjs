import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // At full IV both maxima can match their own displays, and
  // both can match the first two shares together. The third
  // needs a lower HP IV, even after refitting the three hits.
  const game = played('gen9ou@@@hpsharefirstmod', [
    [{ species: 'Dusclops', ability: 'Frisk', item: 'Eviolite', moves: ['Pain Split'],
      nature: 'Calm', ivs: { hp: 10 }, evs: { spd: 252 } }],
    [{ species: 'Iron Moth', ability: 'Quark Drive', item: 'Booster Energy', moves: ['Fiery Dance', 'Sludge Wave'],
      nature: 'Modest', evs: { spa: 168 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 1']], 0, '1,2,3,55');
  assert(game.observed.includes('|-sethp|p1a: Dusclops|57/100|[from] move: Pain Split'));
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[0][0], { ivs: { hp: 31 }, evs: { spd: 112 } });
  game.sets[1][0].evs = { hp: 120, spa: 168 };
  const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 22, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
