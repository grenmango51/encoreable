import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { evidencePass } from '../inference/evidence.mjs';
import { containsSpread, freshKnowledge, intersectKnowledge, spreadsLeft, tighten } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const formatid = 'gen9championsnationaldex', dex = Dex.forFormat(formatid);
  // The first player sees both maxima exactly. The second sees
  // percentages. Each has evidence about the other from the hit.
  for (const channel of [1, 2]) {
    const game = played(formatid, [
      [{ species: 'Terapagos', ability: 'Tera Shift', evs: { hp: 5, def: 20 }, moves: ['Calm Mind'] }],
      [{ species: 'Haxorus', ability: 'Mold Breaker', evs: { atk: 20 }, moves: ['Dragon Claw'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], channel);
    const knowledge = new Map(game.sets.map(([set], s) =>
      ['p' + (s + 1) + ':0', freshKnowledge(set, channel === s + 1, false, dex)]));
    const pass = await evidencePass({ inputLog: game.inputLog, observed: battleLines(game.observed), channel, knowledge, cache: new Map(), record: true });
    assert.equal(pass.cutoff, null);
    assert(pass.events.some(e => e.what.includes('Dragon Claw')));
    for (const r of pass.recs) {
      const kn = knowledge.get(r.id), before = spreadsLeft(kn);
      const real = game.sets[Number(r.id[1]) - 1][0];
      intersectKnowledge(kn, r.keys, r.flat, r.ties);
      tighten(kn);
      assert(containsSpread(kn, real.evs, real.nature), r.id);
      if (!kn.known) assert(spreadsLeft(kn) < before, r.id);
    }
  }
};
