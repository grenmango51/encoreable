import assert from 'node:assert/strict';

// The common opening fails on the user before the target's immunity
// check. A successful attack then needs the two maxima in another order.
export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Agility'] }],
    [{ species: 'Swampert', ability: 'Torrent', evs: { hp: 4 }, moves: ['Endeavor'] }],
  ], ['move 1', 'move 1'], [], 0);
  const sets = readOff(game);
  for (const [user] of sets) user.nature = 'Serious';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
