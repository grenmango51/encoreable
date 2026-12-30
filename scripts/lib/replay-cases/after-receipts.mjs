import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Both drains can match before the following hit leaves one
  // percentage point too much. Its next loss distinguishes the rolls.
  const game = played('gen9doublesou', [
    [{ species: 'Sinistcha', ability: 'Heatproof', item: 'Big Root', nature: 'Modest',
       moves: ['Calm Mind', 'Strength Sap', 'Matcha Gotcha'], evs: { hp: 248, spa: 252 } },
     { species: 'Ting-Lu', ability: 'Vessel of Ruin', moves: ['Ruination', 'Protect'] }],
    [{ species: 'Alcremie', ability: 'Sweet Veil', nature: 'Modest',
       moves: ['Dazzling Gleam'], evs: { hp: 252, spa: 252 }, ivs: { atk: 2 } },
     { species: 'Umbreon', ability: 'Synchronize', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [
    ['move 1, move 1 -1', 'move 1, move 1'],
    ['move 2 1, move 1 -1', 'move 1, move 1'],
    ['move 3, move 2', 'move 1, move 1'],
  ], 0, '1,2,3,34');
  for (const set of game.sets.flat()) set.level = 100;
  const [[holder], [donor]] = game.sets;
  Object.assign(holder, { item: '', boxes: { item: 'assumed' } });
  donor.ivs.atk = 31;
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 7 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
