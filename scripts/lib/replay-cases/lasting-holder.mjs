import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Restoring the screen's duration puts the item on an earlier
  // target. A bare attacker would have taken it on the next hit.
  const game = played('gen9ou', [
    [{ species: 'Clefable', ability: 'Magic Guard', item: 'Light Clay', moves: ['Light Screen', 'Defense Curl'] }],
    [{ species: 'Fennekin', ability: 'Magician', level: 20, item: 'Focus Sash', moves: ['Psychic'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ...Array(4).fill(['move 2', 'move 1'])], 0);
  const [[user], [attacker]] = game.sets;
  Object.assign(user, { item: '', boxes: readOff(game)[0][0].boxes });
  Object.assign(attacker, { item: '', boxes: { item: 'assumed' } });
  const result = await searchReplay({ ...game, known: [false, false], maxTrials: 4 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
  assert.equal(result.sets[0][0].item, 'Light Clay');
  assert(result.sets[1][0].item);
};
