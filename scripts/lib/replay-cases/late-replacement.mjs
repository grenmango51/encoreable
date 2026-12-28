import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Metagross', ability: 'Clear Body', moves: ['Explosion'], evs: { spe: 40 } },
      { species: 'Zapdos', ability: 'Pressure', moves: ['Thunderbolt'] }],
    [{ species: 'Swampert', gender: 'M', ability: 'Torrent', moves: ['Mirror Coat'], nature: 'Jolly', evs: { spe: 252 } },
      { species: 'Suicune', ability: 'Pressure', moves: ['Surf'] }],
  ], ['move 1', 'move 1'], [['switch 2', 'switch 2']], 0);
  assert(game.observed.slice(-9).some(l => l.startsWith('|switch|p2a: Suicune')));
  const sets = readOff(game);
  sets[0] = game.sets[0];
  Object.assign(sets[1][0], { moves: ['Surf'], nature: 'Jolly', evs: { hp: 252 } });
  sets[1][0].boxes.standIns = ['Surf'];
  const { built, work } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 16 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
