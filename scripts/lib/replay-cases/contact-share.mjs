import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readHits, rollsFor } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { playInput } from '../replay-grade.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, searchReplay }) => {
  // Both pairs of maxima agree through the hit, Iron Barbs and Shell
  // Bell. Only the next Leech Seed separates them. Endeavor copied
  // the HP before contact, while Shell Bell healed from the HP after.
  const seed = '1,2,3,99';
  const example = async (user, target) => {
    const game = played('gen9nationaldex', [
      [{ species: 'Aron', ability: 'Sturdy', item: 'Shell Bell', nature: 'Brave',
        evs: { hp: user, atk: 252 }, ivs: { hp: 30 }, moves: ['Rock Tomb', 'Iron Head', 'Endeavor'] }],
      [{ species: 'Ferrothorn', ability: 'Iron Barbs', item: 'Leftovers', nature: 'Impish',
        evs: { hp: target, def: 28 }, moves: ['Leech Seed', 'Stealth Rock'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 2'],
      ['move 2', 'move 2'], ['move 3', 'move 2']], 0, seed);
    game.observed = (await playInput(game.inputLog.toSpliced(1, 0, '>rng at 17=0'))).channels[0];
    const { sets } = game;
    const before = structuredClone(sets);
    Object.assign(before[0][0], { evs: { hp: 4 }, ivs: { hp: 11 } });
    Object.assign(before[1][0], { evs: { def: 28 }, ivs: { hp: 3 } });
    return { game, before };
  };
  const { game, before } = await example(252, 252);
  const { sets, formatid } = game;
  const built = await reconstruct({ ...game, seed, packedTeams: before.map(team => Teams.pack(team)) });
  const [diff] = built.report.diffs;
  assert.equal(diff.turn, 5);
  assert.match(diff.expected, /17\/100.*Leech Seed/);
  assert.match(diff.actual, /18\/100/);
  const slots = sets.map(([{ name }], s) => ({ name, side: 'p' + (s + 1), s, i: 0 }));
  const turns = splitTurns(battleLines(game.observed));
  const read = await readHits({ built }, slots, turns, 0, diff);
  const model = new Battle({ formatid });
  try {
    for (const set of sets.flat()) set.level = 100;
    const pins = rollsFor(model, { ...read, jointRolls: true }, built.dice, sets, before, trainingFor(formatid));
    assert(pins);
    const replay = await reconstruct({ ...game, seed, packedTeams: sets.map(team => Teams.pack(team)),
      pins: { ...built.pins, subs: { ...built.pins.subs, ...pins.subs } }, maxBacktracks: 0, maxDieBacktracks: 0 });
    assert(replay.report.complete, JSON.stringify(replay.report.diffs[0]));
  } finally { model.destroy(); }

  // The earlier hit or later recovery can force the far end of
  // the recipient's range, or point back to the original donor.
  const check = async (user, target, guesses) => {
    const { game, before } = await example(user, target);
    if (guesses) {
      for (const [side, [hp, iv]] of guesses.entries()) {
        before[side][0].evs.hp = hp;
        before[side][0].ivs.hp = iv;
      }
    }
    for (const set of before.flat()) set.level = 100;
    const { built } = await searchReplay({ ...game, sets: before, known: [false, false], maxTrials: 36 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  };
  await check(224, 252);
  await check(228, 224);
  await check(228, 232, [[80, 21], [40, 17]]);
  await check(224, 240, [[136, 12], [68, 14]]);
  await check(220, 228, [[64, 3], [32, 11]]);
};
