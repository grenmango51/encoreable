import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // One reveal establishes the ability. Moving the weather ahead
  // of the second, guessed reveal cannot remove that extra line.
  const game = played('gen9doublesou', [
    [{ species: 'Gothitelle', ability: 'Frisk', moves: ['Protect'] },
      { species: 'Torkoal', ability: 'Drought', moves: ['Protect'] }],
    [{ species: 'Primeape', ability: 'Vital Spirit', item: 'Choice Band', moves: ['Protect'] },
      { species: 'Gengar', ability: 'Cursed Body', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0, '1,2,3,2');
  const sets = readOff(game);
  assert.equal(game.observed.filter(l => l.includes('|[from] ability: Frisk|')).length, 1);
  for (const [i, set] of sets[1].entries()) Object.assign(set, { ability: game.sets[1][i].ability, moves: ['Protect'] });
  sets[1][1].item = 'Focus Sash';
  const { built } = await searchReplay({ ...game, battleDate: '2025-03-01', sets, known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
