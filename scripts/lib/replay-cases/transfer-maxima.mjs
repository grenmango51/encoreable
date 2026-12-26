import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The earlier hit fits a low HP IV. The amount transferred from a
  // second opponent with a pinned investment calls for a higher maximum.
  const play = (real, twice) => played('gen3ou', [
    [{ species: 'Miltank', gender: 'F', item: 'Leftovers', ability: 'Thick Fat',
      moves: [real ? 'Hidden Power Bug' : 'Hidden Power'], nature: 'Mild', evs: { spa: 248, spe: 100 } },
    { species: 'Blissey', gender: 'F', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
    [{ species: 'Celebi', ability: 'Natural Cure', moves: [twice ? 'Swords Dance' : 'Calm Mind', 'Leech Seed'], item: 'Leftovers',
      nature: 'Lax', evs: { hp: real ? 252 : 0, def: real ? (twice ? 252 : 92) : 124 }, ivs: { hp: real ? 31 : 0, spd: 0 } }],
  ], ['move 1', 'move 1'], [...twice ? [['move 1', 'move 1']] : [], ['switch 2', 'move 2']], 0);
  // With two earlier hits, settling them together costs fewer
  // trials than changing the spreads separately.
  for (const [twice, opening, limit] of [[false, 2, 10], [true, 4, 8]]) {
    const game = play(true, twice), guess = play(false, twice);
    const sets = readOff(game).map((team, s) => team.map((set, i) => {
      const { ability, nature, evs, moves, ivs } = guess.sets[s][i];
      return Object.assign(set, { ability, nature, evs, moves, ivs });
    }));
    const start = await searchReplay({ ...game, sets, known: [false, false], pin: { id: 'p1:1', evs: { hp: 252 } } },
      null, { opening, pause: true });
    const { built, work } = start.more ? await start.more(() => true) : start;
    assert(built.report.complete && work.rebuilds <= limit, `${work.rebuilds} trials`);
  }
};
