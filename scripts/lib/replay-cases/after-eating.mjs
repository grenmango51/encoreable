import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // After removing the guessed confusion, the partner may need to
  // avoid a flinch or to lose the ability that prevented it.
  for (const [partner, guess, battleDate, maxTrials] of [
    [{ species: 'Whimsicott', ability: 'Prankster', item: 'Covert Cloak' }, { item: 'Focus Sash', ability: 'Prankster' }, '2024-08-31', 24],
    [{ species: 'Oranguru', ability: 'Telepathy' }, { ability: 'Inner Focus' }, '2026-05-04', 6],
  ]) {
    const game = played('gen9doublesou', [
      [{ species: 'Hitmontop', ability: 'Technician', moves: ['Fake Out'] },
        { species: 'Dondozo', ability: 'Unaware', moves: ['Protect'] }],
      [{ species: 'Snorlax', ability: 'Gluttony', nature: 'Brave', item: 'Wiki Berry', moves: ['Belly Drum'] },
        { ...partner, moves: ['Trick Room'] }],
    ], ['team 12', 'team 12'], [['move 1 2, move 1', 'move 1, move 1']], 0);
    const [, foes] = readOff(game);
    Object.assign(foes[0], { ability: 'Gluttony', moves: ['Belly Drum'] });
    Object.assign(foes[1], guess, { moves: ['Trick Room'] });
    const result = await searchReplay({ ...game, battleDate, sets: [game.sets[0], foes],
      known: [true, false], maxTrials });
    assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
  }
};
