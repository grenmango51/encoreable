// The poison came from an ability, where the trial has it from the move. Without that one a guessed ability of the
// other announces itself on the same line, and only without both does it show that the first ability still has to work.
import assert from 'node:assert/strict';

export default async ({ seeded, readOff, searchReplay }) => {
  const game = await seeded('planted:gen9championsvgc2026regmd:dev:4255', 3), { built, work } = await searchReplay({ ...game, sets: readOff(game), known: [false, false], maxTrials: 5 }, { priorityPools: true });
  assert(built.report.complete, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
};
