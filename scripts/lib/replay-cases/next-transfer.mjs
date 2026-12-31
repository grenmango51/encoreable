import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The first drain fits without the item. The next hit then looks
  // too strong at a maximum chosen to make that drain work.
  const game = played('gen9doublesou', [
    [{ species: 'Meganium', ability: 'Overgrow', item: 'Big Root', moves: ['Leech Seed', 'Ingrain'],
       evs: { hp: 252, spd: 252 }, nature: 'Calm' },
     { species: 'Maushold', ability: 'Friend Guard', moves: ['Super Fang', 'Protect'] }],
    [{ species: 'Cresselia', ability: 'Levitate', moves: ['Calm Mind', 'Psychic'],
       evs: { hp: 24, spa: 252 }, nature: 'Modest' },
     { species: 'Umbreon', ability: 'Synchronize', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1 -1', 'move 1, move 1'], ['move 2, move 2', 'move 2 1, move 1']], 0, '1,2,3,6');
  for (const set of game.sets.flat()) set.level = 100;
  const [[holder], [donor]] = game.sets;
  Object.assign(holder, { item: '', boxes: { item: 'assumed' } });
  holder.evs.hp = 0;
  donor.evs.hp = 252;
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
