import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Delphox', ability: 'Magician', moves: ['Dazzling Gleam'] },
      { species: 'Indeedee-F', ability: 'Psychic Surge', moves: ['Calm Mind'] }],
    [{ species: 'Bronzong', level: 25, ability: 'Levitate', item: 'Leftovers', moves: ['Helping Hand'] },
      { species: 'Slowbro', level: 25, ability: 'Regenerator', item: 'Black Sludge', moves: ['Helping Hand'], evs: { spe: 24 } }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 -2, move 1 -1']], 0, '1,2,1,7');
  // The two donors act in one order. The second loses its position
  // letter when it faints, then gives up its item before the first.
  assert(game.observed.find(l => l.startsWith('|move|')).startsWith('|move|p2a: Bronzong|'));
  assert(game.observed.includes('|-item|p1a: Delphox|Black Sludge|[from] ability: Magician|[of] p2: Slowbro'));
  game.sets[1][1].evs = { hp: 252 };
  const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
