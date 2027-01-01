import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A stronger spread fits the damage but adds a stat change on
  // the user or on its target. The target's item is already known.
  for (const move of ['Esper Wing', 'Icy Wind']) {
    const game = played('gen9ou', [
      [{ species: 'Braviary-Hisui', ability: 'Sheer Force', moves: [move], nature: 'Serious', evs: { hp: 252 } }],
      [{ species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', moves: ['Soft-Boiled'], evs: { hp: 252, spe: 252 } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
    const [ours] = readOff(game);
    Object.assign(ours[0], { ability: 'Tinted Lens', nature: 'Modest', evs: { spa: 252 }, moves: [move] });
    const result = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 10 });
    assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
  }
};
