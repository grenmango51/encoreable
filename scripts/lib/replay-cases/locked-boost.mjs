import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Golurk', ability: 'Iron Fist', item: 'Punching Glove', nature: 'Adamant', evs: { atk: 252 }, moves: ['Drain Punch', 'Ice Punch'] }],
    [{ species: 'Ogerpon-Wellspring', ability: 'Water Absorb', item: 'Wellspring Mask', moves: ['Swords Dance'], evs: { spe: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  const sets = readOff(game);
  // The guessed item can match the first hit but bars the second
  // choice. No single change to the attacker's stat restores both.
  Object.assign(sets[0][0], { item: 'Choice Band', ability: 'No Guard' });
  sets[1] = game.sets[1];
  const result = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 15 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
