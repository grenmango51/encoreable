import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The guessed item and investment fit the first attack. The
  // second needs a different item to reach both opponents.
  const game = played('gen9doublesou', [
    [{ species: 'Braviary-Hisui', ability: 'Tinted Lens', item: 'Iron Ball', moves: ['Snarl', 'Expanding Force'], nature: 'Modest', evs: { spa: 252 } },
      { species: 'Indeedee-F', ability: 'Psychic Surge', moves: ['Follow Me'] }],
    [{ species: 'Charizard', ability: 'Blaze', moves: ['Dragon Dance'] },
      { species: 'Salazzle', ability: 'Corrosion', moves: ['Nasty Plot', 'Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 2'], ['move 2 1, move 1', 'move 1, move 1']], 0, '1,2,3,4');
  for (const set of game.sets[0]) set.level ??= 100;
  Object.assign(game.sets[0][0], { item: 'Black Glasses', nature: '', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
