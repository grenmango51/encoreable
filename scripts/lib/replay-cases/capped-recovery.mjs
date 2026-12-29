import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fittingRolls, readHits, rollsFor } from '../inference/hit-fit.mjs';
import { trainingFor } from '../replay-teams.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Both hits print 94%. One leaves just enough room for the whole
  // recovery and the other reaches full HP. Only the roll differs.
  const play = seed => played('gen9ou', [
    [{ species: 'Corviknight', gender: 'F', ability: 'Pressure', item: 'Leftovers', moves: ['Iron Defense'] }],
    [{ species: 'Azumarill', gender: 'F', ability: 'Thick Fat', moves: ['Aqua Jet'], evs: { atk: 4 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,' + seed);
  await refit(play(5), play(4), '|-heal|', /\|100\/100\|/, /\|99\/100\|/);

  // Both target maxima show 71%. The first roll would heal Mew
  // past full HP, while the other leaves it short of full.
  const drain = (hp, seed) => played('gen9ou', [
    [{ species: 'Mew', ability: 'Synchronize', nature: 'Bold', moves: ['Amnesia', 'Drain Punch'] }],
    [{ species: 'Blissey', gender: 'F', ability: 'Natural Cure', nature: 'Bold', evs: { hp, def: 252 },
      moves: ['Seismic Toss', 'Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,' + seed);
  await refit(drain(92, 4), drain(92, 5), '[from] drain', /\|100\/100\|/, /\|99\/100\|/);
  await refit(drain(92, 4), drain(96, 5), '[from] drain', /\|100\/100\|/, /\|99\/100\|/, true);

  // The two hits show 19% and 59% in both games. Recoil takes
  // all remaining HP only in the first trial.
  const strike = seed => played('gen3ou', [
    [{ species: 'Slaking', gender: 'M', ability: 'Truant', moves: ['Return'], evs: { atk: 4 } }],
    [{ species: 'Zangoose', gender: 'M', ability: 'Immunity', moves: ['Double-Edge'], evs: { hp: 164, atk: 252 } }],
  ], ['move 1', 'move 1'], [], 0, '1,2,3,' + seed);
  await refit(strike(45), strike(69), '[from] Recoil', /\|0 fnt\|/, /\|1\/100\|/);
};

async function refit(from, to, what, first, second, changed = false) {
  const [before, turns] = [from, to].map(game => splitTurns(battleLines(game.observed)));
  const turn = turns.findIndex(lines => lines.some(x => x.includes(what)));
  const index = turns[turn].findIndex(x => x.includes(what));
  const diff = { turn, index, expected: turns[turn][index], actual: before[turn][index] };
  assert.match(diff.actual, first);
  assert.match(diff.expected, second);
  assert.deepEqual(before[turn].slice(0, index), turns[turn].slice(0, index));
  const slots = from.sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
  const replay = (game, pins) => reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)), pins,
    maxBacktracks: 0, maxDieBacktracks: 0, stopAtMismatch: true, fixedReadings: true });
  const built = await replay(from);
  assert(built.report.complete);
  const { lines } = await readHits({ built }, slots, turns, 0, diff);
  let rolls;
  if (changed) {
    const model = new Battle({ formatid: from.formatid });
    for (const set of to.sets.flat()) set.level = 100;
    try {
      rolls = rollsFor(model, { lines, jointRolls: true }, built.dice, to.sets, from.sets, trainingFor(from.formatid));
    } finally { model.destroy(); }
  } else rolls = fittingRolls(lines, built.dice);
  assert(rolls);
  const { pins } = built;
  const after = await replay(to, { ...pins, turns: { ...pins.turns, ...rolls.turns }, subs: { ...pins.subs, ...rolls.subs } });
  assert(after.report.complete);
  assert.deepEqual(after.pins.subs, { ...pins.subs, ...rolls.subs });
}
