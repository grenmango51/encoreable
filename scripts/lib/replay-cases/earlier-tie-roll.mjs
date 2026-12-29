import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { readHits } from '../inference/hit-fit.mjs';
import { fittedPins } from '../inference/replay-search.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The tie is visible only on turn three. Fitting it still leaves
  // the first damage bar unchanged, but costs a point at the heal.
  const game = played('gen9championsnationaldex', [
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Psychic', 'Calm Mind'], evs: { hp: 24, spe: 16 } }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Grassy Terrain', 'Calm Mind'], evs: { hp: 3, spe: 16 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 2'], ['move 2', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,29');
  const replay = (sets, pins) => reconstruct({ ...game, packedTeams: sets.map(t => Teams.pack(t)), pins,
    stopAtMismatch: true, fixedReadings: true, maxBacktracks: 0, maxDieBacktracks: 0 });
  const slower = structuredClone(game.sets);
  slower[1][0].evs.spe--;
  const first = await replay(slower);
  assert.equal(first.report.diffs[0].turn, 3);
  const built = await replay(game.sets, first.pins);
  const diff = built.report.diffs[0];
  assert.equal(diff.turn, 2);
  assert.match(diff.expected, /^\|-heal\|/);
  const slots = game.sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
  const read = await readHits({ built }, slots, splitTurns(battleLines(game.observed)), 0, diff);
  const pins = fittedPins(built, read);
  assert((await replay(game.sets, pins)).report.complete);
};
