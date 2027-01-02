// One roll sets what a Double-Edge deals, the recoil off it and the Counter it gets back. The HP of both has come through
// Leech Seeds from two others, so under spreads that print every line alone no roll prints them all. Only by how much the
// best one misses tells which spreads near by are any closer.
import assert from 'node:assert/strict';

export default async ({ seeded, readOff, searchReplay }) => {
  const game = await seeded('planted:gen3ou:dev:4148', 9), { built, work } = await searchReplay({ ...game, sets: readOff(game), maxTrials: 5 });
  assert(built.report.complete, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
};
