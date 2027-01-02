// The move that should come first was also aimed at another in the trial. With that put right the order is still wrong, and
// there it takes two changes: the one that moves too early has to choose another move, and what it holds keeps it from that.
import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ seeded, readOff }) => {
  const game = await seeded('fuzz:gen9championsvgc2026regmd:dev:4179', 6), { built, work } = await searchReadings({ ...game, sets: readOff(game), maxTrials: 8 }, { priorityPools: true });
  assert(built.report.complete, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
};
