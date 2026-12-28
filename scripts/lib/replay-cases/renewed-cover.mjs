import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { coveredHistory, readHits, rollsFor } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // At new maxima the first drain on each Substitute needs its own
  // roll, and the next drain must take what that roll left.
  const cycle = [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 2']];
  const play = (hp, own, spa, seed) => played('gen9ou', [
    [{ species: 'Zamazenta', ability: 'Dauntless Shield', moves: ['Substitute', 'Iron Defense'], evs: { hp, spe: 252 } }],
    [{ species: 'Tropius', gender: 'F', ability: 'Harvest', moves: ['Substitute', 'Giga Drain'], evs: { hp: own, spa, spe: 4 } }],
  ], ['team 1', 'team 1'], [...cycle, ...cycle], 0, seed + ',2,3,4');
  const from = play(60, 0, 0, 1), to = play(188, 60, 40, 2);
  const { formatid, sets } = from;
  const built = await reconstruct({ ...from, packedTeams: sets.map(t => Teams.pack(t)) });
  assert(built.report.complete);
  const slots = sets.map(([set], s) => ({ s, i: 0, side: 'p' + (s + 1), name: set.species }));
  const turns = splitTurns(battleLines(to.observed));
  const { lines } = await readHits({ built }, slots, turns, 0, { turn: 6, index: turns[6].length });
  const model = new Battle({ formatid });
  try {
    const changed = to.sets.map(([set]) => [{ ...set, level: 100 }]);
    assert.equal(rollsFor(model, { lines }, built.dice, changed, sets, trainingFor(formatid)), null);
    const history = { lines: coveredHistory(lines, lines.at(-1).who) };
    const rolls = rollsFor(model, history, built.dice, changed, sets, trainingFor(formatid));
    assert(rolls);
    assert.deepEqual(Object.values(rolls.turns), [2, 5]);
    const pins = { ...built.pins, turns: { ...built.pins.turns, ...rolls.turns }, subs: { ...built.pins.subs, ...rolls.subs } };
    const again = await reconstruct({ ...to, packedTeams: changed.map(t => Teams.pack(t)), pins,
      fixedReadings: true, stopAtMismatch: true, maxBacktracks: 0, maxDieBacktracks: 0 });
    assert(again.report.complete, JSON.stringify(again.report.diffs));
    assert.deepEqual(again.pins.subs, pins.subs);
  } finally { model.destroy(); }
};
