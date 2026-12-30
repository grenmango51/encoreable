import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Wugtrio', ability: 'Gooey', item: 'Focus Sash', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Rain Dance'] },
     { species: 'Dondozo', ability: 'Unaware', moves: ['Protect'] }],
    [{ species: 'Incineroar', ability: 'Blaze', nature: 'Careful', moves: ['Knock Off'] },
     { species: 'Amoonguss', ability: 'Regenerator', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1']], 0);
  const at = game.observed.indexOf('|-ability|p1a: Wugtrio|Gooey');
  assert(at > 0 && game.observed[at + 2].startsWith('|-enditem|p1a: Wugtrio|Focus Sash|[from] move: '));
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) Object.assign(set, game.sets[s][i]);
  Object.assign(sets[0][0], { nature: 'Modest', evs: { spa: 252, spe: 252 } });
  Object.assign(sets[1][0], { nature: 'Adamant', evs: { atk: 252 } });
  // The actual hit took the item away. The stronger trial hit
  // used it up instead. Only the search hint treats that as a KO.
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 1 });
  const [diff] = built.report.diffs;
  assert.equal(diff.actual, '|-enditem|p1a: Wugtrio|Focus Sash');
  assert.equal(diff.hit?.actual, '|-damage|p1a: Wugtrio|0 fnt');
};
