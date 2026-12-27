import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The unshown attack let its user Terastallize. With only status
  // moves, Showdown would offer just Struggle and no transformation.
  const game = played('gen9ou', [
    [{ species: 'Porygon2', level: 10, ability: 'Download', teraType: 'Normal', moves: ['Recover', 'Ice Beam'] }],
    [{ species: 'Weavile', ability: 'Pressure', moves: ['Taunt', 'Knock Off'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2 terastallize', 'move 2']], 0);
  assert(game.observed.includes('|-terastallize|p1a: Porygon2|Normal'));
  assert(game.observed.includes('|faint|p1a: Porygon2'));
  const [ours] = readOff(game);
  Object.assign(ours[0], { item: '', moves: ['Recover', 'Substitute'] });
  ours[0].boxes.standIns = ['Substitute'];
  const result = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 5 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
