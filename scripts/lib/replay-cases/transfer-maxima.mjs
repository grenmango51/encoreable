import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The earlier hit fits a low HP IV. The amount transferred from a
  // second opponent with a pinned investment calls for a higher maximum.
  const play = real => played('gen3ou', [
    [{ species: 'Miltank', gender: 'F', item: 'Leftovers', ability: 'Thick Fat',
      moves: [real ? 'Hidden Power Bug' : 'Hidden Power'], nature: 'Mild', evs: { spa: 248, spe: 100 } },
    { species: 'Blissey', gender: 'F', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
    [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Calm Mind', 'Leech Seed'], item: 'Leftovers',
      nature: 'Lax', evs: { hp: real ? 252 : 0, def: real ? 92 : 124 }, ivs: { hp: real ? 31 : 0, spd: 0 } }],
  ], ['move 1', 'move 1'], [['switch 2', 'move 2']], 0);
  const game = play(true), guess = play(false);
  const sets = readOff(game).map((team, s) => team.map((set, i) => {
    const { ability, nature, evs, moves, ivs } = guess.sets[s][i];
    return Object.assign(set, { ability, nature, evs, moves, ivs });
  }));
  const start = await searchReplay({ ...game, sets, known: [false, false], pin: { id: 'p1:1', evs: { hp: 252 } } },
    null, { opening: 2, pause: true });
  const { built, work } = start.more ? await start.more(() => true) : start;
  assert(built.report.complete && work.rebuilds <= 10, `${work.rebuilds} trials`);
};
