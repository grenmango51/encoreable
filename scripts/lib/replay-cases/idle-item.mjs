import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Two hits that only a Choice Band makes that large, on a target whose set is known. The guess has an
  // ability under which no item does anything (Klutz), so neither another item nor another ability changes them.
  const game = played('gen9nationaldex', [
    [{ species: 'Lopunny', ability: 'Limber', item: 'Choice Band', nature: 'Adamant', evs: { atk: 252, spe: 252 }, moves: ['Return'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Protect', 'Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 2'], ['move 1', 'move 2']], 2);
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][0], { ability: 'Klutz', item: 'Leftovers' });
  for (const set of sets.flat()) set.level = 100;
  const { built, work } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 6, String(work.rebuilds));
};
