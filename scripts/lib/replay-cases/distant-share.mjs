import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Both donors show 50% before falling. The first two drains fit
  // the guessed team, but every nearby maximum on the last donor
  // leaves Bellibolt above the observed 81%.
  const game = played('gen9doublesou', [
    [{ species: 'Slaking', ability: 'Truant', nature: 'Adamant', item: 'Choice Band',
      moves: ['Giga Impact'], evs: { hp: 252, atk: 252 } },
    { species: 'Bellibolt', ability: 'Electromorphosis', item: 'Focus Sash', nature: 'Modest',
      teraType: 'Electric', moves: ['Parabolic Charge'], evs: { hp: 252, spa: 252 } }],
    [{ species: 'Poliwrath', ability: 'Water Absorb', nature: 'Timid',
      moves: ['Belly Drum'], evs: { hp: 252, spe: 252 } },
    { species: 'Azumarill', ability: 'Huge Power', nature: 'Timid',
      moves: ['Belly Drum'], evs: { hp: 68, spe: 252 } }],
  ], ['team 12', 'team 12'], [['move 1 -2, move 1 terastallize', 'move 1, move 1']], 0, '1,2,3,2');
  for (const set of game.sets.flat()) set.level = 100;
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 2 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
