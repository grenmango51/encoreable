import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Primarina', ability: 'Liquid Voice', nature: 'Modest', evs: { spa: 252, spe: 252 },
      moves: ['Hyper Voice', 'Aqua Jet'] }],
    [{ species: 'Pineco', ability: 'Sturdy', moves: ['Toxic'], evs: { hp: 252, spd: 112 } },
      { species: 'Armaldo', ability: 'Battle Armor', moves: ['Stealth Rock'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['', 'switch 2'], ['move 1', 'move 1']], 0);
  assert(game.observed.includes('|-damage|p2a: Pineco|2/100'));
  assert(game.observed.includes('|-supereffective|p2a: Armaldo'));
  const sets = readOff(game);
  // The guessed ability can fit the first target. Changing it for
  // the second makes the first depend on Sturdy to survive.
  Object.assign(sets[0][0], { ability: 'Torrent', nature: 'Modest', item: '', evs: { spa: 252, spe: 252 } });
  Object.assign(sets[1][0], { ability: 'Sturdy', nature: 'Serious', item: '', evs: { hp: 252 } });
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 30 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
