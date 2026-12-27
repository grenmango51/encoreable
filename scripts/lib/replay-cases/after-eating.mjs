import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Hitmontop', ability: 'Intimidate', moves: ['Fake Out'] },
      { species: 'Dondozo', ability: 'Unaware', moves: ['Protect'] }],
    [{ species: 'Snorlax', ability: 'Gluttony', nature: 'Brave', item: 'Wiki Berry', moves: ['Belly Drum'] },
      { species: 'Whimsicott', ability: 'Prankster', item: 'Covert Cloak', moves: ['Trick Room'] }],
  ], ['team 12', 'team 12'], [['move 1 2, move 1', 'move 1, move 1']], 0);
  const [, foes] = readOff(game);
  Object.assign(foes[0], { ability: 'Gluttony', moves: ['Belly Drum'] });
  Object.assign(foes[1], { item: 'Focus Sash', ability: 'Prankster', moves: ['Trick Room'] });
  const result = await searchReplay({ ...game, battleDate: '2024-08-31', sets: [game.sets[0], foes],
    known: [true, false], maxTrials: 24 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
