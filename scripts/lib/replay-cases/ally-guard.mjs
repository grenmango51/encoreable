import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A guessed protection can suppress an ability without a line.
  const game = played('gen9doublesou', [
    [{ species: 'Diancie', ability: 'Clear Body', evs: { atk: 252 }, moves: ['Diamond Storm'] },
      { species: 'Alcremie', ability: 'Sweet Veil', moves: ['Decorate'] }],
    [{ species: 'Gengar', ability: 'Cursed Body', item: 'Focus Sash', moves: ['Imprison'] },
      { species: 'Gouging Fire', ability: 'Protosynthesis', moves: ['Burning Bulwark'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1 -1', 'move 1, move 1']], 0, '7,2,3,4');
  assert(game.observed.some(l => l.includes('|Disable|Diamond Storm|[from] ability: Cursed Body')));
  const sets = readOff(game);
  const result = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 8 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
