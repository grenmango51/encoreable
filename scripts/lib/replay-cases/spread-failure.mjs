import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A full-health ally makes the move show a failure. The guessed
  // ability instead prevents the move from reaching that ally.
  const game = played('gen9doublesou', [
    [{ species: 'Cloyster', ability: 'Shell Armor', moves: ['Life Dew'] },
      { species: 'Lapras', ability: 'Shell Armor', moves: ['Growl'] }],
    [{ species: 'Raichu', ability: 'Static', moves: ['Quick Attack'] },
      { species: 'Whimsicott', ability: 'Prankster', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1']], 0);
  assert(game.observed.some(l => l.endsWith('||[still]|[spread] p1a,p1b')));
  Object.assign(game.sets[0][1], { ability: 'Water Absorb', boxes: { ability: 'assumed' } });
  const result = await searchReplay({ ...game, known: [false, false], maxTrials: 12 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
