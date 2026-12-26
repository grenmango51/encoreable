import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fittingRolls, readHits, rollsFor } from '../inference/hit-fit.mjs';
import { trainingFor } from '../replay-teams.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Both games show 78% and 64% before the knockout. The heal
  // distinguishes them. One changed roll suffices in either direction.
  const games = [9, 14].map(seed => {
    const game = played('gen9ou', [
      [{ species: 'Iron Hands', ability: 'Quark Drive', moves: ['Fake Out', 'Drain Punch'] }],
      [{ species: 'Weavile', ability: 'Pressure', item: 'Choice Band', evs: { atk: 252, hp: 4 }, moves: ['Ice Spinner'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0, '1,2,3,' + seed);
    for (const [set] of game.sets) set.level = 100;
    const turns = splitTurns(battleLines(game.observed));
    const slots = game.sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
    const replay = (pins, sets = game.sets) => reconstruct({ ...game, packedTeams: sets.map(team => Teams.pack(team)), pins,
      maxProbes: 96, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 4, stopAtMismatch: true, fixedReadings: true });
    return { turns, slots, replay, game };
  });
  for (const [i, { turns, slots, replay, game }] of games.entries()) {
    const before = games[1 - i], built = await before.replay();
    const index = turns[2].findIndex(x => x.startsWith('|-heal|'));
    const diff = { turn: 2, index, expected: turns[2][index], actual: before.turns[2][index] };
    const { lines } = await readHits({ built }, slots, turns, 0, diff);
    const rolls = fittingRolls(lines, built.dice);
    assert.equal(Object.keys(rolls.subs).length, 1);
    // The same change is still needed at another maximum on the
    // receiving side. Check both readings by replay with every pin.
    const sets = structuredClone(game.sets);
    sets[0][0].evs.hp = 232;
    const model = new Battle({ formatid: game.formatid });
    try {
      const guessed = rollsFor(model, { lines }, built.dice, sets, before.game.sets, trainingFor(game.formatid));
      assert.deepEqual(guessed, rolls);
    } finally { model.destroy(); }
    const { pins } = built;
    for (const team of [game.sets, sets]) {
      const after = await replay({ ...pins, turns: { ...pins.turns, ...rolls.turns }, subs: { ...pins.subs, ...rolls.subs } }, team);
      assert(after.report.complete);
      assert.deepEqual(after.pins.subs, { ...pins.subs, ...rolls.subs });
    }
  }
};
