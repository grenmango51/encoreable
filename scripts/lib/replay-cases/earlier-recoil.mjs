import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The guessed ability hid a guessed item's recoil before the burn.
  // Removing the ability alone makes the earlier recoil visible.
  const game = played('gen9nationaldex', [
    [{ species: 'Reuniclus', ability: 'Regenerator', nature: 'Modest', evs: { hp: 252, spa: 252 }, moves: ['Psychic', 'Calm Mind'] }],
    [{ species: 'Zubat', level: 1, ability: 'Inner Focus', moves: ['Astonish'] },
      { species: 'Dusclops', ability: 'Pressure', nature: 'Sassy', evs: { hp: 252, spd: 252 }, moves: ['Night Shade', 'Will-O-Wisp'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['', 'switch 2'], ['move 2', 'move 2']], 2);
  assert(game.observed.some(l => l.endsWith('|[from] brn')));
  const [ours] = readOff(game);
  Object.assign(ours[0], { ability: 'Magic Guard', item: 'Life Orb', nature: 'Modest', evs: { hp: 252 } });
  const result = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 30 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
