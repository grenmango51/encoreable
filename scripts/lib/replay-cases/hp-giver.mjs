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

  // The simulator can read only the user's HP as well. A loss on
  // the known target distinguishes a distant maximum on the user.
  const lost = played('gen9ou', [
    [{ species: 'Staraptor', ability: 'Reckless', moves: ['Final Gambit'], evs: { hp: 252 }, ivs: { hp: 5 } }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'], evs: { hp: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 2, '1,2,3,632');
  Object.assign(lost.sets[0][0], { level: 100, ivs: {} });
  lost.sets[1][0].level = 100;
  const { built } = await searchReplay({ ...lost, known: [false, true], maxTrials: 18 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
