import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { trainingFor } from '../replay-teams.mjs';
import { rollsFor, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';

const { Teams, Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const make = game => {
    const turns = splitTurns(battleLines(game.observed));
    const slots = game.sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
    const replay = pins => reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)), pins,
      maxProbes: 96, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 4, stopAtMismatch: true, fixedReadings: true });
    return { turns, slots, replay, sets: game.sets };
  };
  const pairs = [
    // The donor's maximum tells the amount returned. The recipient
    // showed 86% in both games before it got that amount.
    [1, 3].map(seed => make(played('gen3ou', [
      [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Leech Seed'] }],
      [{ species: 'Milotic', ability: 'Marvel Scale', moves: ['Surf'] }],
    ], ['move 1', 'move 1'], [], 0, '1,2,3,' + seed))),
    // This time both donors show 9% before losing their last HP.
    // The gain distinguishes two rolls of the hit on the donor.
    [24, 27].map(seed => make(played('gen3ou', [
      [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Psychic', 'Leech Seed'] }],
      [{ species: 'Machamp', ability: 'Guts', level: 84, moves: ['Seismic Toss'] }],
    ], ['move 1', 'move 1'], [['move 2', 'move 1']], 0, '1,2,3,' + seed))),
  ];
  const model = new Battle({ formatid: 'gen3ou' });
  for (const games of pairs) {
    let built = await games[1].replay();
    assert(built.report.complete);
    for (const [i, { turns, slots, replay }] of games.entries()) {
      const before = games[1 - i];
      const turn = turns.length - 1, index = turns[turn].findIndex(x => x.startsWith('|-heal|'));
      const diff = { turn, index, expected: turns[turn][index], actual: before.turns[turn][index] };
      const { lines } = await readHits({ built }, slots, turns, 0, diff);
      const model = new Battle({ formatid: 'gen3ou' });
      const rolls = rollsFor(model, { lines }, built.dice, before.sets, before.sets, trainingFor('gen3ou'));
      assert(rolls);
      assert.equal(Object.keys(rolls.subs).length, 1);
      const { pins } = built;
      const after = await replay({ ...pins, turns: { ...pins.turns, ...rolls.turns }, subs: { ...pins.subs, ...rolls.subs } });
      assert(after.report.complete);
      assert.deepEqual(after.pins.subs, { ...pins.subs, ...rolls.subs });
      built = after;
    }
  }
  model.destroy();
};
