import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The guessed type fits the first attack. The reply distinguishes
  // the top HP maximum from the one just below it.
  const game = played('gen3ou', [
    [{ species: 'Skarmory', ability: 'Sturdy', moves: ['Hidden Power Steel'], evs: { hp: 252 },
      ivs: { hp: 31, atk: 30, def: 30, spa: 30, spd: 31, spe: 30 } }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] }],
  ], ['move 1', 'move 1'], [], 0);
  const sets = readOff(game);
  Object.assign(sets[0][0], { moves: ['Hidden Power Flying'], evs: { hp: 192 } });
  const start = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 1 });
  const { built, work } = start.more ? await start.more(() => true) : start;
  assert(built.report.complete && work.rebuilds <= 160, `${work.rebuilds} trials`);
};
