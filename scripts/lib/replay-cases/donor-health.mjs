import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const evs = { hp: 252, atk: 252, spe: 6 };
  const game = played('gen9doublesou', [
    [{ species: 'Hoopa-Unbound', ability: 'Magician', item: 'Psychic Seed', moves: ['Protect', 'Expanding Force'],
      nature: 'Adamant', ivs: { spa: 0 } },
    { species: 'Indeedee-F', ability: 'Psychic Surge', moves: ['Calm Mind'] }],
    [{ species: 'Diancie', ability: 'Clear Body', item: 'Leftovers', moves: ['Iron Defense'], evs, ivs: { spe: 21 } },
      { species: 'Lurantis', ability: 'Contrary', item: 'Leftovers', moves: ['Growth', 'Leech Life'], evs }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2 1, move 1', 'move 1, move 2 1']], 0, '1,2,3,2');
  // The second to act gives up its item first. Moving HP into Speed
  // to tie the first can still match the hit, but miss the drain.
  assert(game.observed.find(l => l.startsWith('|move|p2')).startsWith('|move|p2a: Diancie|'));
  assert(game.observed.includes('|-item|p1a: Hoopa|Leftovers|[from] ability: Magician|[of] p2b: Lurantis'));
  for (const set of game.sets[1]) set.level = 100;
  game.sets[1][0].ivs.spe = 31;
  const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
