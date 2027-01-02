import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The target's Attack was rewritten before the recovery. Its
  // original investment can still change the amount that was read.
  const game = played('gen9doublesou', [
    [{ species: 'Smeargle', ability: 'Own Tempo', item: 'Focus Sash', moves: ['Power Split', 'Strength Sap'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Gengar', ability: 'Cursed Body', ivs: { atk: 13 }, evs: { spa: 252, spe: 252 }, moves: ['Sludge Bomb', 'Nasty Plot'] },
      { species: 'Slowking', ability: 'Regenerator', moves: ['Nasty Plot'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1 1, move 1'], ['move 2 1, move 1', 'move 2, move 1']], 0);
  const [, theirs] = readOff(game);
  theirs.forEach((set, i) => Object.assign(set, game.sets[1][i]));
  theirs[0].ivs = {};
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], theirs], known: [true, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
