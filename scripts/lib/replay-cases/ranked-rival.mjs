import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Nihilego', ability: 'Beast Boost', item: 'Power Herb', nature: 'Timid',
      evs: { spa: 176, spe: 252 }, moves: ['Meteor Beam', 'Hidden Power Ground'] }],
    [{ species: 'Magnezone', ability: 'Magnet Pull', item: 'Choice Scarf', nature: 'Timid',
      evs: { spe: 252, spa: 252 }, moves: ['Flash Cannon'] },
      { species: 'Magikarp', ability: 'Swift Swim', moves: ['Splash'] }],
  ], ['team 1', 'team 21'], [['move 1', 'switch 2'], ['move 2', 'move 1']], 0);
  assert(game.observed.includes('|-boost|p1a: Nihilego|spe|1'));
  // Both hits fit before the boost. Raising Speed spoils Meteor
  // Beam before the replay can show which rival must be faster.
  const sets = readOff(game);
  Object.assign(sets[0][0], { nature: '', item: 'Power Herb', evs: { spa: 252, spe: 0 },
    moves: ['Meteor Beam', 'Hidden Power Ground'] });
  Object.assign(sets[1][0], { nature: 'Jolly', item: 'Choice Specs', evs: { spe: 252 } });
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 40 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
