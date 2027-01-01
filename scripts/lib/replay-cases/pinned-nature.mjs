import assert from 'node:assert/strict';

// Pinned is what one has invested. Its nature can be any, and here only one that lowers its Attack explains how
// little its hit does to one that takes as little as it can. The first guess has one that raises it.
export default async ({ played, readOff, searchReplay, spare, bench }) => {
  const evs = { hp: 3, atk: 5, def: 17, spa: 19, spd: 17, spe: 5 };
  const game = played('gen9championsou', [
    [{ species: 'Farigiraf', ability: 'Sap Sipper', nature: 'Bold', evs: { hp: 32, def: 32 }, moves: ['Nasty Plot'] }, spare, ...bench],
    [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Modest', evs, moves: ['Crunch'] }, spare, ...bench],
  ], ['team 123456', 'team 123456'], [['move 1', 'move 1']], 0);
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) Object.assign(team[0], { moves: game.sets[s][0].moves, ability: game.sets[s][0].ability });
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 3, pin: { id: 'p2:0', evs, seeds: [{ nature: 'Adamant' }] } });
  assert(built.report.complete, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
};
