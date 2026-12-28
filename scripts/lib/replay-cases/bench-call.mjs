import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou@@@+assist', [
    [{ species: 'Delcatty', ability: 'Cute Charm', moves: ['Assist'] },
      { species: 'Starmie', ability: 'Natural Cure', moves: ['Recover'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
  ], ['move 1', 'move 1'], [['switch 2', 'move 1']], 0);
  const [ours] = readOff(game);
  Object.assign(ours[0], game.sets[0][0]);
  Object.assign(ours[1], game.sets[0][1], { moves: ['Surf'] });
  ours[1].boxes.standIns = ['Surf'];
  const result = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 5 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
  assert(result.sets[0][1].boxes.standIns.includes('Recover'));
};
