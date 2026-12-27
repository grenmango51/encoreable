import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Fezandipiti', ability: 'Toxic Chain', level: 75, moves: ['Icy Wind'] },
      { species: 'Ting-Lu', ability: 'Vessel of Ruin', moves: ['Stealth Rock'] }],
    [{ species: 'Landorus-Therian', ability: 'Intimidate', item: 'Clear Amulet', moves: ['Taunt'], evs: { spe: 252 } },
      { species: 'Alcremie', ability: 'Sweet Veil', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 2, move 1']], 0, '1,2,3,4');
  // Both items prevent the drop. The poison distinguishes them.
  assert(game.observed.includes('|-status|p2a: Landorus|tox|[from] ability: Toxic Chain|[of] p1a: Fezandipiti'));
  assert(!game.observed.some(l => l.startsWith('|-unboost|p2a: Landorus|')));
  Object.assign(game.sets[1][0], { item: 'Covert Cloak', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 28 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
