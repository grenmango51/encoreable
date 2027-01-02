import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The guessed item explains the first turn in sand. The item
  // needed for the missing drop leaves that job to the ability.
  const game = played('gen9ou', [
    [{ species: 'Clefable', ability: 'Magic Guard', item: 'Covert Cloak', moves: ['Calm Mind'] }],
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Stealth Rock', 'Rock Tomb'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0);
  const [ours] = readOff(game);
  Object.assign(ours[0], { ability: 'Unaware', item: 'Safety Goggles', nature: 'Serious' });
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
