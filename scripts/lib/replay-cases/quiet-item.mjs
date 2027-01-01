import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The guessed ability hid the guessed item on entry. The later
  // boost requires changing both to keep the entry silent.
  const game = played('gen9nationaldex', [
    [{ species: 'Swoobat', ability: 'Simple', moves: ['Calm Mind'] }],
    [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Protect'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const sets = readOff(game);
  Object.assign(sets[0][0], { ability: 'Klutz', item: 'Grassy Seed' });
  const result = await searchReplay({ ...game, sets: [sets[0], game.sets[1]], known: [false, true], maxTrials: 12 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
