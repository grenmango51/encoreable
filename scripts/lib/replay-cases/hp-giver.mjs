import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Politoed', ability: 'Water Absorb', moves: ['Rain Dance', 'Endeavor'], ivs: { hp: 28 }, evs: { hp: 252 } }],
    [{ species: 'Sableye', ability: 'Prankster', moves: ['Night Shade'] },
      { species: 'Hydrapple', ability: 'Regenerator', moves: ['Protect'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2']], 2);
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][0], { ability: 'Water Absorb', item: '', nature: 'Serious', moves: game.sets[0][0].moves });
  const result = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 8 });
  assert(game.observed.includes('|-damage|p1a: Politoed|74/100'));
  assert(game.observed.includes('|-damage|p2a: Hydrapple|281/416'));
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
