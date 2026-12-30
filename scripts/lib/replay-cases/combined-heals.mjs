import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The earlier transfer can look right without the item. The next
  // recovery reveals the need to refit both maxima with it held.
  // For Meganium, the following transfer distinguishes the donor's
  // possible maxima even after both earlier heals match.
  for (const [species, ability, hp, initial, heals, maxTrials] of [
    ['Wo-Chien', 'Tablets of Ruin', 96, 12, [65, 73, 87], 6],
    ['Meganium', 'Overgrow', 100, 0, [66, 74, 89], 4],
  ]) {
    const game = played('gen9doublesou', [
      [{ species, ability, item: 'Big Root', moves: ['Leech Seed', 'Ingrain'],
         evs: { hp: 252, spd: 252 }, nature: 'Calm' },
       { species: 'Maushold', ability: 'Friend Guard', moves: ['Super Fang', 'Protect'] }],
      [{ species: 'Porygon2', ability: 'Download', moves: ['Agility'], evs: { hp } },
       { species: 'Umbreon', ability: 'Synchronize', moves: ['Calm Mind'] }],
    ], ['team 12', 'team 12'], [['move 1 1, move 1 -1', 'move 1, move 1'], ['move 2, move 2', 'move 1, move 1']], 0, '1,2,3,7');
    assert.deepEqual(game.observed.filter(l => l.startsWith('|-heal|p1a:')).map(l => l.split('|')[3]),
      heals.map(hp => hp + '/100'));
    for (const set of game.sets.flat()) set.level = 100;
    const [[holder], [donor]] = game.sets;
    Object.assign(holder, { item: '', boxes: { item: 'assumed' } });
    holder.evs.hp = initial;
    donor.evs.hp = 252;
    const { built } = await searchReplay({ ...game, known: [false, false], maxTrials });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
