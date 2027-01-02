import assert from 'node:assert/strict';

/**
 * One that is as strong as its hits show only with the nature that makes it a little too slow for the order shown turns
 * later, where it hits nobody. All hits fit and that order does not, and nothing around it explains why: with another
 * nature the order is right and the early hits ask for an item.
 */
export default async ({ played, readOff, searchReplay }) => {
  for (const [atk, seed] of [[180, '6,2,3,4'], [160, '3,2,3,4']]) {
    const game = played('gen9ou', [
      [{ species: 'Garchomp', ability: 'Rough Skin', item: 'Dragon Fang', moves: ['Breaking Swipe', 'Swords Dance'], nature: 'Jolly', evs: { atk, spe: 252 } }],
      [{ species: 'Zapdos', ability: 'Pressure', item: 'Heavy-Duty Boots', moves: ['Roost', 'Agility'], nature: 'Timid', evs: { hp: 252, spe: 168 } },
        { species: 'Suicune', ability: 'Pressure', item: 'Leftovers', moves: ['Calm Mind'], nature: 'Bold', evs: { hp: 252, def: 252 } }],
    ], ['team 1', 'team 12'], [...Array(2).fill(['move 1', 'switch 2']), ...Array(4).fill(['move 2', 'switch 2']), ['move 2', 'move 1']], 0, seed);
    const sets = readOff(game), [{ moves, ability }] = game.sets[0];
    sets[1] = game.sets[1];
    Object.assign(sets[0][0], { moves, ability });
    const pinStart = new Map([['p1:0', { used: { nature: 'Adamant', atk: 252, spe: 252 } }]]);
    const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 3, pinStart });
    assert(built.report.complete, JSON.stringify(built.report.diffs?.[0]));
  }
};
