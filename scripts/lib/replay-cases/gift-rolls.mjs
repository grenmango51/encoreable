import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { trainingFor } from '../replay-teams.mjs';
import { rollsFor, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';

const { Teams, Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Both games show 86% and 88%. The donor's chosen maximum
  // lets the next heal distinguish the rolls of the first hit.
  const games = [1, 3].map(seed => {
    const game = played('gen3ou', [
      [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Leech Seed'] }],
      [{ species: 'Milotic', ability: 'Marvel Scale', moves: ['Surf'] }],
    ], ['move 1', 'move 1'], [], 0, '1,2,3,' + seed);
    const turns = splitTurns(battleLines(game.observed));
    const slots = game.sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
    const replay = pins => reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)), pins,
      maxProbes: 96, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 4, stopAtMismatch: true, fixedReadings: true });
    return { turns, slots, replay, sets: game.sets };
  });
  for (const [i, { turns, slots, replay }] of games.entries()) {
    const before = games[1 - i], built = await before.replay();
    const index = turns[1].findIndex(x => x.startsWith('|-heal|'));
    const diff = { turn: 1, index, expected: turns[1][index], actual: before.turns[1][index] };
    const { lines } = await readHits({ built }, slots, turns, 0, diff);
    const model = new Battle({ formatid: 'gen3ou' });
    const rolls = rollsFor(model, { lines }, built.dice, before.sets, before.sets, trainingFor('gen3ou'));
    model.destroy();
    assert(rolls);
    assert.equal(Object.keys(rolls.subs).length, 1);
    const { pins } = built;
    const after = await replay({ ...pins, turns: { ...pins.turns, ...rolls.turns }, subs: { ...pins.subs, ...rolls.subs } });
    assert(after.report.complete);
    assert.deepEqual(after.pins.subs, { ...pins.subs, ...rolls.subs });
  }
};
