import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';
import { readHits, rollsFor } from '../inference/hit-fit.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const match = (hp, seed) => played('gen9nationaldex', [
    [{ species: 'Araquanid', ability: 'Water Bubble', moves: ['Power Split', 'Liquidation'], evs: { hp } }],
    [{ species: 'Dragonite', ability: 'Inner Focus', moves: ['Dragon Dance'], evs: { atk: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0, '1,2,3,' + seed);
  const game = match(252, 4), other = match(4, 6);
  const { sets, formatid } = game;
  const losses = g => g.observed.filter(l => l.startsWith('|-damage|'));
  assert.notDeepEqual(losses(game), losses(other));
  const built = await reconstruct({ ...game, packedTeams: sets.map(t => Teams.pack(t)) });
  assert(built.report.complete);
  const turns = splitTurns(battleLines(other.observed));
  const slots = sets.map(([set], s) => ({ s, i: 0, side: 'p' + (s + 1), name: set.species }));
  const read = await readHits({ built }, slots, turns, 0, { turn: 2, index: turns[2].length });
  // An HP edit leaves the attack read after the stat change intact.
  const model = new Battle({ formatid });
  try {
    for (const set of [...sets, ...other.sets].flat()) set.level = 100;
    const changed = [other.sets[0], sets[1]];
    const rolls = rollsFor(model, read, built.dice, changed, sets, trainingFor(formatid));
    assert(rolls);
    const pins = { ...built.pins, turns: { ...built.pins.turns, ...rolls.turns }, subs: { ...built.pins.subs, ...rolls.subs } };
    const after = await reconstruct({ ...other, packedTeams: changed.map(t => Teams.pack(t)), pins,
      stopAtMismatch: true, fixedReadings: true, maxBacktracks: 0, maxDieBacktracks: 0 });
    assert(after.report.complete);
    assert.deepEqual(after.pins.subs, pins.subs);
  } finally { model.destroy(); }
};
