import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Breloom', ability: 'Effect Spore', moves: ['Focus Punch', 'Substitute', 'Leech Seed'],
      nature: 'Jolly', evs: { atk: 4, spe: 252 }, ivs: { hp: 0 } }],
    [{ species: 'Nidoqueen', ability: 'Poison Point', moves: ['Rain Dance'], item: 'Leftovers',
      nature: 'Relaxed', evs: { hp: 252, def: 168, spe: 44 } }],
  ], ['move 2', 'move 1'], [['move 3', 'move 1']], 0);
  for (const set of game.sets.flat()) set.level ??= 100;
  game.sets[1][0].evs = { hp: 100, def: 168, spe: 140 };
  const sets = readOff(game).map((team, s) => team.map(set => Object.assign(set, game.sets[s][0])));
  // A guessed typed move costs the donor its last HP IV. The recipient
  // already has the lowest maximum and still recovers too little.
  sets[1][0].moves.push('Hidden Power Flying');
  sets[1][0].boxes.standIns = ['Hidden Power Flying'];
  delete sets[1][0].ivs;
  const start = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 1 });
  const { built } = start.more ? await start.more(() => true) : start;
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
