import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fittingRolls, readHits, rollsFor } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, ROLLS, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Many identical amounts, interleaved with other draws. Every hit
  // must find its own die without rescanning all previous turns.
  const mon = spe => ({ species: 'Blissey', ability: 'Natural Cure', moves: ['Pound', 'Double Slap'],
    item: 'Leftovers', nature: 'Bold', ivs: { atk: 0 }, evs: { hp: 240, def: 252, spe } });
  const seed = '1,2,3,1', turn = 10;
  const game = played('gen3ou', [[mon(4)], [mon(12)]], ['move 2', 'move 2'],
    Array.from({ length: turn - 1 }, () => ['move 1', 'move 1']), 0, seed);
  const built = await reconstruct({ ...game, seed, packedTeams: game.sets.map(team => Teams.pack(team)) });
  assert(built.report.complete);
  const turns = splitTurns(battleLines(game.observed));
  const slots = game.sets.map(([set], s) => ({ s, i: 0, side: 'p' + (s + 1), name: set.species }));
  const { lines } = await readHits({ built }, slots, turns, 0, { turn, index: turns[turn].length });
  let reads = 0;
  const dice = built.dice.map(d => ({ ...d, get at() { reads++; return d.at; } }));
  assert.equal(fittingRolls(lines, dice), null);
  const expected = dice.filter(d => !d.chance && d.from === ROLLS && d.to === -1);
  assert(expected.length > 2 * turn);
  assert.deepEqual(lines.flatMap(line => line.hit ? [line.hit.die?.i] : []), expected.map(d => d.i));
  assert(reads <= dice.length, String(reads));

  // Different starting HP can leave the same roll open. Evaluate
  // its recoil once per face, even when both HP histories are in play.
  const holder = spe => [{ species: 'Jirachi', ability: 'Serene Grace', nature: 'Bold', moves: ['Double-Edge'],
    item: 'Leftovers', ivs: { atk: 0 }, evs: { hp: 244, def: 252, spe } }];
  const other = played('gen3ou', [holder(4), holder(12)], ['move 1', 'move 1'],
    Array.from({ length: 7 }, () => ['move 1', 'move 1']), 0, '1,2,3,6');
  const { formatid, sets } = other;
  const replay = await reconstruct({ ...other, seed: '1,2,3,6', packedTeams: sets.map(team => Teams.pack(team)) });
  assert(replay.report.complete);
  const observed = splitTurns(battleLines(other.observed));
  const owners = slots.map(slot => ({ ...slot, name: sets[slot.s][0].species }));
  const history = await readHits({ built: replay }, owners, observed, 0, { turn: 8, index: observed[8].length });
  const shares = history.lines.filter(line => line.part);
  assert.equal(shares.length, 16);
  let asked = 0;
  for (const line of shares) {
    const part = line.part;
    line.part = value => { asked++; return part(value); };
  }
  // The original spread can reach the same face from several
  // different HP values too. Reuse its answer for all of them.
  assert.equal(fittingRolls(history.lines, replay.dice), null);
  assert(asked && asked <= shares.length * ROLLS, String(asked));
  asked = 0;
  // A new spread supplies its own damage rows. Read the recorded
  // transformations once per hit, even on a hit that also recoils.
  let rows = 0;
  const hits = history.lines.flatMap(line => line.hit || []);
  for (const hit of hits) {
    const steps = hit.steps;
    Object.defineProperty(hit, 'steps', { get() { rows++; return steps; } });
  }
  const model = new Battle({ formatid });
  try {
    const pins = rollsFor(model, { ...history, jointRolls: true }, replay.dice, sets, sets, trainingFor(formatid));
    assert.deepEqual(pins?.subs, {});
    assert(asked && asked <= shares.length * ROLLS, String(asked));
    // Changing only HP reuses the transformations recorded on the
    // hit, even when the new maximum admits a different roll.
    for (const set of sets.flat()) set.level = 100;
    const changed = sets.map(team => team.map(set =>
      ({ ...set, evs: { ...set.evs, hp: 236 } })));
    const retry = rollsFor(model, { ...history, jointRolls: true }, replay.dice, changed, sets, trainingFor(formatid));
    assert(Object.keys(retry.subs).length);
    assert(rows <= hits.length, String(rows));
    const after = await reconstruct({ ...other, seed: '1,2,3,6', packedTeams: changed.map(team => Teams.pack(team)),
      pins: { ...replay.pins, turns: { ...replay.pins.turns, ...retry.turns }, subs: { ...replay.pins.subs, ...retry.subs } },
      fixedReadings: true, maxBacktracks: 0, maxDieBacktracks: 0 });
    assert(after.report.complete, JSON.stringify(after.report.diffs[0]));
  } finally { model.destroy(); }
};
