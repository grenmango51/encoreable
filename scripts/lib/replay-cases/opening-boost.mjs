import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const bundle = { species: 'Iron Bundle', ability: 'Quark Drive', item: 'Booster Energy', moves: ['Protect'] };
  const game = played('gen9doublesou', [
    [{ species: 'Ninetales-Alola', ability: 'Snow Warning', moves: ['Protect'], nature: 'Timid', evs: { spe: 252 } },
      { ...bundle, nature: 'Modest', evs: { spa: 252, spe: 252 } }],
    [{ species: 'Bruxish', ability: 'Dazzling', moves: ['Protect'] },
      { ...bundle, nature: 'Timid', evs: { spa: 4, spe: 104 } }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  // The first boost names Special Attack. Keeping it ahead of the second
  // boost calls for a change to the other lead too.
  delete game.sets[0][1].nature;
  game.sets[1][1].evs.spe = 252;
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
