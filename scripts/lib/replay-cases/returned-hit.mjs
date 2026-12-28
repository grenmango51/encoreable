import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The callback returns a fraction after the odd hit. Both replies
  // must still use the same roll as the hit they answer.
  for (const [seed, loss] of [['198,370,234,255', 37], ['594,1110,702,765', 36]]) {
    const game = played('gen9ou', [
      [{ species: 'Corviknight', ability: 'Pressure', moves: ['Drill Peck'], evs: { hp: 252, atk: 4 } }],
      [{ species: 'Kingambit', ability: 'Defiant', moves: ['Metal Burst'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, seed);
    const turns = splitTurns(battleLines(game.observed));
    const slots = game.sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
    const { lines } = await readHits({ built: game }, slots, turns, 0, { turn: 2, index: 0 });
    const [first, reply] = lines.filter(l => l.kind === '-damage');
    assert.equal(-first.by, loss);
    assert(reply.back?.hit === first.hit);
    assert.equal(reply.back.step(loss), reply.by);
  }
};
