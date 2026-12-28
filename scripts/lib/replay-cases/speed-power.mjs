import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';
import { readHits, rollsFor } from '../inference/hit-fit.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Only one of the attacks reads the defender's Speed. The new
  // rolls have to reproduce both HP lines with that Speed.
  const match = (spe, seed) => played('gen9nationaldex', [
    [{ species: 'Ferrothorn', ability: 'Iron Barbs', nature: 'Sassy', moves: ['Gyro Ball', 'Knock Off'], evs: { atk: 52 } }],
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Toxic Spikes'], evs: { hp: 248, spe } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0, '1,2,3,' + seed);
  const game = match(4, 4), other = match(252, 6);
  const { sets, formatid } = game;
  const losses = g => g.observed.filter(l => l.startsWith('|-damage|'));
  assert.notDeepEqual(losses(game), losses(other));
  const built = await reconstruct({ ...game, packedTeams: sets.map(t => Teams.pack(t)) });
  assert(built.report.complete);
  const turns = splitTurns(battleLines(other.observed));
  const slots = sets.map(([set], s) => ({ s, i: 0, side: 'p' + (s + 1), name: set.species }));
  const read = await readHits({ built }, slots, turns, 0, { turn: 2, index: turns[2].length });
  const model = new Battle({ formatid });
  try {
    const changed = [sets[0], [{ ...other.sets[1][0], level: 100 }]];
    const rolls = rollsFor(model, read, built.dice, changed, sets, trainingFor(formatid));
    assert(rolls);
    const pins = { ...built.pins, turns: { ...built.pins.turns, ...rolls.turns }, subs: { ...built.pins.subs, ...rolls.subs } };
    const after = await reconstruct({ ...other, packedTeams: changed.map(t => Teams.pack(t)), pins,
      stopAtMismatch: true, fixedReadings: true, maxBacktracks: 0, maxDieBacktracks: 0 });
    assert(after.report.complete);
    assert.deepEqual(after.pins.subs, pins.subs);
  } finally { model.destroy(); }
};
