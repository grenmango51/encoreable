import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Both self-hits match. Poison then distinguishes the second
  // holder's maximum from a long run of nearby guesses.
  const game = played('gen9doublesou', [
    [{ species: 'Pecharunt', item: 'Choice Scarf', nature: 'Timid', ability: 'Poison Puppeteer',
      evs: { hp: 4, spa: 252, spe: 252 }, moves: ['Poison Gas'] },
    { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Iron Hands', ability: 'Quark Drive', nature: 'Adamant',
      evs: { atk: 252, hp: 248, spd: 8 }, moves: ['Swords Dance'] },
    { species: 'Ogerpon-Hearthflame', ability: 'Mold Breaker', item: 'Hearthflame Mask',
      evs: { atk: 252, hp: 4, spe: 252 }, moves: ['Swords Dance'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0, '1,2,3,21');
  assert.equal(game.observed.filter(l => l.endsWith('|[from] confusion')).length, 2);
  for (const set of game.sets.flat()) set.level = 100;
  for (const set of game.sets[1]) {
    set.evs = { hp: 252, atk: 0, def: 252, spa: 0, spd: 4, spe: 0 };
    set.nature = undefined;
  }
  const { built } = await searchReplay({ ...game, known: [true, false] }, null, { opening: 10, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
