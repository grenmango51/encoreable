import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The untyped guess fits both hits, but the transfer from a
  // different opponent calls for a bulkier recipient. Refit those
  // hits under another type without undoing the two maxima.
  const play = real => played('gen3ou', [
    [{ species: 'Miltank', gender: 'F', item: 'Leftovers', ability: 'Thick Fat',
      moves: [real ? 'Hidden Power Bug' : 'Hidden Power'], nature: 'Mild', evs: { spa: 248, spe: 100 } },
    { species: 'Blissey', gender: 'F', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
    [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Swords Dance', 'Leech Seed'], item: 'Leftovers',
      nature: 'Lax', evs: real ? { hp: 252, def: 252 } : { def: 124 }, ivs: { hp: real ? 31 : 0, spd: 0 } }],
  ], ['move 1', 'move 1'], [['move 1', 'move 1'], ['switch 2', 'move 2']], 0);
  const game = play(true), guess = play(false);
  const sets = readOff(game).map((team, s) => team.map((set, i) => {
    const { ability, nature, evs, moves, ivs } = guess.sets[s][i];
    return Object.assign(set, { ability, nature, evs, moves, ivs });
  }));
  const start = await searchReplay({ ...game, sets, known: [false, false], pin: { id: 'p1:1', evs: { hp: 252 } } },
    null, { opening: 4, pause: true });
  const { built, work } = start.more ? await start.more(() => true) : start;
  assert(built.report.complete && work.rebuilds <= 8, `${work.rebuilds} trials`);
};
