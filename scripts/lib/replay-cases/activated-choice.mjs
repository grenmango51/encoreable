import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Jolteon', gender: 'M', ability: 'Volt Absorb', moves: ['Attract', 'Agility'] }],
    [{ species: 'Steelix', gender: 'F', ability: 'Sturdy', moves: ['Harden', 'Protect'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2']], 0, '2,2,3,4');
  assert(game.observed.includes('|cant|p2a: Steelix|Attract'));
  const sets = readOff(game);
  sets[0] = game.sets[0];
  const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
