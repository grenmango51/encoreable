import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // After the second refusal the user never shows its choice. Only
  // the disabled move among our guesses has the priority it needs.
  const game = played('gen9doublesou', [
    [{ species: 'Sinistcha', ability: 'Hospitality', moves: ['Calm Mind', 'Rage Powder', 'Life Dew'] },
      { species: 'Chansey', ability: 'Natural Cure', moves: ['Defense Curl'] }],
    [{ species: 'Scream Tail', ability: 'Protosynthesis', moves: ['Calm Mind', 'Disable', 'Encore'] },
      { species: 'Gastrodon', ability: 'Storm Drain', moves: ['Protect', 'Recover'] }],
  ], ['team 12', 'team 12'], [
    ['move 2, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 1, move 2'], ['move 1, move 1', 'move 2 1, move 2'],
    ['move 3, move 1', 'move 3 1, move 2'],
  ], 0);
  assert.equal(game.observed.filter(l => l === '|cant|p1a: Sinistcha|Disable|Calm Mind').length, 2);
  const [ours] = readOff(game);
  Object.assign(ours[0], { item: '', moves: ['Calm Mind', 'Rage Powder', 'Endure', 'Trick Room'] });
  ours[0].boxes.standIns = ['Endure', 'Trick Room'];
  const { built } = await searchReplay({ ...game, sets: [[ours[0], game.sets[0][1]], game.sets[1]], known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
