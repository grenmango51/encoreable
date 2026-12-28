import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou@@@!Species Clause', [
    ['M', 'M', 'F'].map(gender => ({ species: 'Mawile', gender, level: 5, ability: 'Intimidate', moves: ['Bite'] })),
    [{ species: 'Spheal', ability: 'Thick Fat', moves: ['Body Slam'] }],
  ], ['move 1', 'move 1'], [['switch 2', ''], ['move 1', 'move 1'], ['switch 3', ''], ['move 1', 'move 1']], 0);
  const sets = readOff(game);
  assert.deepEqual(sets[0].map(m => [m.name, m.gender, m.ability]), game.sets[0].map(m => [m.name, m.gender, m.ability]));
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
