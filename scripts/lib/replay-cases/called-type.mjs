import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou@@@+assist', [
    [{ species: 'Delcatty', ability: 'Cute Charm', moves: ['Assist'] },
      { species: 'Ursaring', ability: 'Guts', moves: ['Hidden Power Dark'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
  ], ['move 1', 'move 1'], [], 0);
  const [ours] = readOff(game);
  Object.assign(ours[0], game.sets[0][0], { moves: ['Assist', 'Hidden Power Ghost'], ivs: undefined });
  ours[0].boxes.standIns = ['Hidden Power Ghost'];
  const result = await searchReplay({ ...game, sets: [[ours[0], game.sets[0][1]], game.sets[1]], known: [false, true], maxTrials: 12 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
