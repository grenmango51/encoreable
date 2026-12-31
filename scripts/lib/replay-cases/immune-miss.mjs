import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A guessed immunity ends the attempt before the attacker
  // can miss. Changing either ability alone still fails.
  const game = played('gen9nationaldex', [
    [{ species: 'Dracozolt', ability: 'Hustle', moves: ['Bolt Beak'] }],
    [{ species: 'Jolteon', ability: 'Quick Feet', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,2');
  assert(game.observed.some(l => l.endsWith('|[miss]')));
  const sets = readOff(game);
  sets[0][0].ability = 'Sand Rush';
  sets[1][0].ability = 'Volt Absorb';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
};
