import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Taunt stops the guessed locked move too. Removing the lock
  // lets the named choice act too early until the ability changes.
  const game = played('gen9doublesou', [
    [{ species: 'Talonflame', ability: 'Flame Body', moves: ['Sunny Day', 'Defog'] },
      { species: 'Slowking', ability: 'Own Tempo', moves: ['Amnesia'] }],
    [{ species: 'Weavile', ability: 'Pressure', nature: 'Jolly', evs: { spe: 252 }, moves: ['Swords Dance', 'Taunt'] },
      { species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }],
  ], ['team 12', 'team 12'], [
    ['move 1, move 1', 'move 1, move 1'], ['move 2 1, move 1', 'move 2 1, move 1'],
  ], 0);
  assert(game.observed.includes('|cant|p1a: Talonflame|move: Taunt|Defog'));
  const [ours] = readOff(game);
  Object.assign(ours[0], { ability: 'Gale Wings', item: 'Choice Band', nature: 'Serious', moves: ['Sunny Day', 'Defog'] });
  ours[1] = game.sets[0][1];
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
