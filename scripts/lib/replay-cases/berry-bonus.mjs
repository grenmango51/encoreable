import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The first hit fits Adamant, but the berry then needs a nature
  // that lowers Attack. Refit the hit without losing that change.
  const game = played('gen9doublesou', [
    [{ species: 'Snorlax', ability: 'Gluttony', item: 'Figy Berry', nature: 'Modest',
       evs: { atk: 252, hp: 4 }, moves: ['Heavy Slam', 'Belly Drum'] },
     { species: 'Chansey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
    [{ species: 'Sylveon', ability: 'Pixilate', nature: 'Calm', evs: { hp: 252, def: 144 }, moves: ['Calm Mind'] },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1'],
    ['move 2, move 1', 'move 1, move 1']], 0, '1,2,3,20');
  assert(game.observed.includes('|-start|p1a: Snorlax|confusion'));
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) {
    const { moves, ability, item } = game.sets[s][i];
    Object.assign(set, { moves, ability, item });
  }
  const { built } = await searchReplay({ ...game, battleDate: '2026-05-04', sets, known: [false, false], maxTrials: 20 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
