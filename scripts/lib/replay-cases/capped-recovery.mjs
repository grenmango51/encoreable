import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fittingRolls, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Both hits print 94%. One leaves just enough room for the whole
  // recovery and the other reaches full HP. Only the roll differs.
  const play = seed => played('gen9ou', [
    [{ species: 'Corviknight', gender: 'F', ability: 'Pressure', item: 'Leftovers', moves: ['Iron Defense'] }],
    [{ species: 'Azumarill', gender: 'F', ability: 'Thick Fat', moves: ['Aqua Jet'], evs: { atk: 4 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,' + seed);
  const from = play(5), to = play(4);
  const [before, turns] = [from, to].map(game => splitTurns(battleLines(game.observed)));
  const index = turns[1].findIndex(x => x.startsWith('|-heal|'));
  const diff = { turn: 1, index, expected: turns[1][index], actual: before[1][index] };
  assert.match(diff.actual, /\|100\/100\|/);
  assert.match(diff.expected, /\|99\/100\|/);
  assert.deepEqual(before[1].slice(0, index), turns[1].slice(0, index));
  const slots = from.sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
  const replay = (game, pins) => reconstruct({ ...game, packedTeams: from.sets.map(team => Teams.pack(team)), pins,
    maxBacktracks: 0, maxDieBacktracks: 0, stopAtMismatch: true, fixedReadings: true });
  const built = await replay(from);
  assert(built.report.complete);
  const { lines } = await readHits({ built }, slots, turns, 0, diff);
  const rolls = fittingRolls(lines, built.dice);
  assert(rolls);
  const { pins } = built;
  const after = await replay(to, { ...pins, turns: { ...pins.turns, ...rolls.turns }, subs: { ...pins.subs, ...rolls.subs } });
  assert(after.report.complete);
  assert.deepEqual(after.pins.subs, { ...pins.subs, ...rolls.subs });
};
