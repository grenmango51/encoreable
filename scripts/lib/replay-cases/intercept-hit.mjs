import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Slaking', ability: 'Truant', moves: ['Drain Punch', 'Pursuit'], evs: { hp: 252, atk: 252 } }],
    [{ species: 'Snorlax', evs: { spd: 252 }, ivs: { hp: 10, def: 2 }, ability: 'Thick Fat', moves: ['Amnesia'] },
     { species: 'Charizard', ability: 'Blaze', moves: ['Protect'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 2', 'switch 2']], 0);
  assert(game.observed.includes('|-activate|p2a: Snorlax|move: Pursuit'));
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[0][0], { item: 'Choice Band', boxes: { item: 'assumed' } });
  // The guessed lock fits the first hit against a bulkier target but bars the interception.
  game.sets[1][0].ivs = {};
  const { built, work } = await searchReplay({ ...game, known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
