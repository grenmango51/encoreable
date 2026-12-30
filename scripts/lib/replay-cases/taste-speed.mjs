import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A nature that avoids confusion can put the eater ahead of the
  // attack that triggered the berry. Fit the order with that nature.
  const game = played('gen9doublesou', [
    [{ species: 'Volcarona', ability: 'Flame Body', item: 'Mago Berry', moves: ['Quiver Dance', 'Fiery Dance'],
      nature: 'Modest', evs: { spa: 252 }, ivs: { spe: 0 } },
     { species: 'Dondozo', ability: 'Unaware', moves: ['Protect'] }],
    [{ species: 'Regidrago', ability: "Dragon's Maw", item: 'Choice Scarf', moves: ['Dragon Energy'],
      evs: { spa: 252, spe: 252 }, nature: 'Modest' },
     { species: 'Amoonguss', ability: 'Regenerator', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0, '1,2,3,3');
  const at = game.observed.indexOf('|-enditem|p1a: Volcarona|Mago Berry|[eat]');
  assert(at > 0 && game.observed[at + 2].startsWith('|move|p1a: Volcarona|'));
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) {
    const { moves, ability } = game.sets[s][i];
    Object.assign(set, { moves, ability });
  }
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 18 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
