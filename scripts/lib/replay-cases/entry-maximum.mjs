import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { evKnowledge } from '../inference/evs.mjs';
import { EV_INPUTS, evEvidence, evidencePass } from '../inference/evidence.mjs';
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
    const read = exact => evidencePass({ inputLog: game.inputLog, observed: battleLines(game.observed), channel,
      knowledge, cache: new Map(), record: true, exact });
    const pass = await read(false);
    assert.equal(pass.cutoff, null);
    assert.equal(pass.coupled, Infinity);
    assert.equal((await read(true)).coupled, 0);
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

  // The next permanent change follows damage. It cannot reset the
  // history to full, and the second hit cannot use the first maximum.
  const read = async extra => {
    const game = played('gen9ou@@@+pokemon:terapagos', [
      [{ species: 'Terapagos', ability: 'Tera Shift', evs: { hp: 252, def: 100 }, moves: ['Calm Mind'] }],
      [{ species: 'Haxorus', ability: 'Mold Breaker', evs: { atk: 252 }, moves: ['Dragon Claw'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ...extra], 2);
    assert.equal(game.observed.filter(l => l.startsWith('|detailschange|')).length, 1 + extra.length);
    assert.equal(game.observed.filter(l => l.startsWith('|-damage|p1a:')).length, 1 + extra.length);
    const training = { cap: 255, ivCap: 31, budget: 510 };
    const knowledge = new Map([['p1:0', evKnowledge(training)], ['p2:0', evKnowledge(training, true)]]);
    const pass = await evEvidence({ ...game, knowledge, hidden: {}, natures: Dex.natures.all().map(n => n.name) });
    return pass.recs.find(r => r.id === 'p1:0').natureSupport;
  };
  const first = await read([]);
  assert(first?.get('Serious').def[94 * EV_INPUTS + 56]);
  const second = await read([['move 1 terastallize', 'move 1']]);
  assert(second, 'lost the hit before the second change');
  assert.deepEqual(second, first);
};
