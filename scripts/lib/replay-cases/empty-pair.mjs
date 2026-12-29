import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Hoopa-Unbound', ability: 'Magician', item: 'Psychic Seed', moves: ['Trick Room', 'Expanding Force'], evs: { hp: 252, spa: 252 } },
      { species: 'Indeedee-F', ability: 'Psychic Surge', moves: ['Follow Me', 'Helping Hand'] }],
    [{ species: 'Porygon-Z', ability: 'Adaptability', moves: ['Thunderbolt'], nature: 'Modest', evs: { spa: 252, hp: 252 } },
      { species: 'Hitmonlee', ability: 'Limber', moves: ['Bulk Up'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 2, move 1'], ['move 2 1, move 2 -1', 'move 1 2, move 1']], 0, '5,2,3,4');
  for (const set of game.sets.flat()) set.level ??= 100;
  // Removing the Wise Glasses disturbs Thunderbolt. Once that hit
  // fits again, the same knockout exposes the other guessed item.
  const [user, other] = game.sets[1];
  Object.assign(user, { nature: '', item: 'Wise Glasses', boxes: { item: 'assumed' } });
  Object.assign(other, { item: 'Black Belt', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
