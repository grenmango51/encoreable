import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A guessed late move lets Encore go first. The next stay needs
  // just the two moves shown, and enough of a Speed change to put
  // Encore first with the shorter list as well.
  const game = played('gen9nationaldex', [
    [{ species: 'Ogerpon-Wellspring', item: 'Wellspring Mask', ability: 'Water Absorb',
      moves: ['Encore', 'Swords Dance'], nature: 'Jolly', evs: { hp: 252, spe: 228 } },
    { species: 'Sylveon', ability: 'Pixilate', moves: ['Wish', 'Calm Mind'] }],
    [{ species: 'Ambipom', ability: 'Technician', item: 'Silk Scarf', nature: 'Jolly',
      moves: ['Fake Out', 'Last Resort'], evs: { atk: 252, spe: 88 } },
    { species: 'Magikarp', ability: 'Swift Swim', moves: ['Splash'] }],
  ], ['team 12', 'team 12'], [['move 2', 'move 1'], ['move 1', 'move 2'], ['move 2', 'switch 2'],
    ['switch 2', 'switch 2'], ['move 2', 'move 1'], ['move 2', 'move 2']], 0);
  const sets = [game.sets[0], readOff(game)[1]];
  Object.assign(sets[1][0], { item: 'Silk Scarf', nature: 'Jolly', ability: 'Technician' });
  const { built } = await searchReplay({ ...game, battleDate: '2024-07-14', sets, known: [true, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
