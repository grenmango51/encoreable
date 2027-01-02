// A guessed ability that announces itself hides that a sleep was guessed too short. Were it shorter still, the same line
// would end it on an earlier turn, and that says nothing against the ability that lets the line show here.
import assert from 'node:assert/strict';

export default async ({ seeded, readOff, searchReplay }) => {
  const game = await seeded('planted:gen9doublesou:dev:4188', 5), { built, work } = await searchReplay({ ...game, sets: readOff(game), maxTrials: 8 });
  assert(built.report.complete, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
};
