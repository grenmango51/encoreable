import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Primarina', ability: 'Liquid Voice', nature: 'Modest', evs: { spe: 252 }, moves: ['Psychic Noise'] }],
    [{ species: 'Clefable', ability: 'Magic Guard', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Calm Mind'] },
      { species: 'Toxapex', ability: 'Regenerator', moves: ['Recover'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2']], 0);
  assert(game.observed.includes('|-damage|p2a: Clefable|78/100'));
  assert(game.observed.includes('|-resisted|p2a: Toxapex'));
  const sets = readOff(game);
  Object.assign(sets[0][0], { ability: 'Torrent', item: '', nature: 'Modest', evs: { spa: 252, spe: 252 } });
  Object.assign(sets[1][0], { ability: 'Magic Guard', item: '', nature: 'Calm', evs: { hp: 252, spd: 252 } });
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 16 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
