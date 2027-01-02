// Whom a spread move reached is told in one line. Where the ability a trial gave the one that came in has to go and the
// dice have to miss both of them, either die alone leaves another line than the replay has, but one nearer to it.
import assert from 'node:assert/strict';

export default async ({ seeded, readOff, searchReplay }) => {
  const game = await seeded('fuzz:gen9championsdoublesou:dev:3935', 3), { built, work } = await searchReplay({ ...game, sets: readOff(game), maxTrials: 4 });
  assert(built.report.complete, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
};
