import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { evidencePass } from '../inference/evidence.mjs';
import { freshKnowledge } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const formatid = 'gen9championsnationaldex', dex = Dex.forFormat(formatid);
  const game = played(formatid, [
    [{ species: 'Skarmory', ability: 'Sturdy', nature: 'Impish', moves: ['Spikes'], evs: { hp: 32, def: 32 } }],
    [{ species: 'Corviknight', ability: 'Pressure', nature: 'Quiet', moves: ['Bulk Up'], evs: { hp: 32, def: 32 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0);
  const knowledge = new Map(game.sets.map(([set], s) => [
    'p' + (s + 1) + ':0', freshKnowledge({ ...set, nature: '' }, false, false, dex),
  ]));
  const pass = await evidencePass({ inputLog: game.inputLog, observed: battleLines(game.observed), channel: 0,
    knowledge, cache: new Map(), record: false });
  assert.equal(pass.cutoff, null);
  // Both the proof and the order used to replay the dice keep the
  // same tables the simulator shared across natures.
  for (const orders of [pass.orders, pass.scaffoldOrders]) {
    assert(orders.length);
    for (const { tf, tfByNature: by } of orders) {
      assert.equal(tf, by.Serious);
      assert.equal(by.Adamant, by.Serious);
      assert.equal(by.Quiet, by.Brave);
      assert.notDeepEqual(by.Quiet, by.Serious);
      assert.notDeepEqual(by.Timid, by.Serious);
    }
  }
};
