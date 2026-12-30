import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Porygon2 moves first. When the gas ends, Regigigas starts
  // its ability first. Match both sorts with one Speed.
  const game = played('gen9doublesou', [
    [{ species: 'Weezing', level: 5, ability: 'Neutralizing Gas', moves: ['Sludge Bomb'] },
      { species: 'Regigigas', ability: 'Slow Start', nature: 'Serious', evs: { hp: 252 }, ivs: { spe: 5 }, moves: ['Substitute'] }],
    [{ species: 'Porygon2', ability: 'Trace', nature: 'Serious', evs: { spe: 216 }, moves: ['Psyshock'] },
      { species: 'Slowpoke', ability: 'Regenerator', moves: ['Amnesia'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1 1, move 1']], 0, '1,2,3,1');
  const copy = game.observed.findIndex(l => l.includes('|[from] ability: Trace|'));
  assert.equal(game.observed[copy - 1], '|-start|p1b: Regigigas|ability: Slow Start');
  const [ours] = readOff(game);
  Object.assign(ours[0], game.sets[0][0]);
  Object.assign(ours[1], game.sets[0][1], { ivs: { spe: 0 }, item: '' });
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
