import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both abilities can fit the hit, but only one prints the stat
  // change on the user or target. Start with the wrong one each way.
  const strong = { ability: 'Sheer Force', nature: 'Serious', evs: { hp: 252 } };
  const plain = { ability: 'Tinted Lens', nature: 'Modest', evs: { spa: 252 } };
  for (const [real, guess] of [[strong, plain], [plain, strong]]) for (const move of ['Esper Wing', 'Icy Wind']) {
    const game = played('gen9ou', [
      [{ species: 'Braviary-Hisui', ...real, moves: [move] }],
      [{ species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', moves: ['Soft-Boiled'], evs: { hp: 252, spe: 252 } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
    const [ours] = readOff(game);
    Object.assign(ours[0], { ...guess, moves: [move] });
    const result = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 10 });
    assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
  }
};
