import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';
import { evKnowledge } from '../inference/evs.mjs';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { EV_INPUTS, evEvidence } from '../inference/evidence.mjs';

const { Teams, Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Iron Head'] }],
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['Drill Peck'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const { inputLog, report } = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)) });
  assert(report.complete);
  const training = { cap: 255, ivCap: 31, budget: 510 };
  const hidden = evKnowledge(training);
  // Two ways to reach 31. An odd investment still supplies 65,
  // and the planted maximum uses the top bit of the last IV mask.
  hidden.pairs.hp = Array(256).fill(0);
  hidden.pairs.hp[0] = hidden.pairs.hp[252] = 0x80000000;
  hidden.pairs.hp[124] = 1;
  hidden.pairs.hp[255] = 4;
  const knowledge = new Map([['p1:0', evKnowledge(training, true)], ['p2:0', hidden]]);
  const read = async () => {
    clearCensus();
    const result = await evEvidence({ inputLog, observed: game.observed, channel: game.channel,
      knowledge, hidden: {}, natures: Dex.natures.all().map(n => n.name) });
    return { rec: result.recs.find(r => r.id === 'p2:0'), rows: takeCensus().counts['nature damage class rows computed'] };
  };
  const full = await read();
  assert.deepEqual([...full.rec.keys], [31, 65, 94]);
  // Check all the support the narrower input still asks about,
  // both when the hidden side attacks and when it takes the hit.
  hidden.pairs.def = hidden.pairs.atk = Array(256).fill(0);
  hidden.pairs.def[0] = 0x80000000;
  hidden.pairs.def[252] = 1;
  hidden.conditional.def = [{ natures: ['Serious'], pairs: hidden.pairs.def.with(252, 0) }];
  const { rec, rows } = await read();
  assert(rows && rows < full.rows / 2);
  for (const [nature, { atk, def }] of full.rec.natureSupport) {
    const next = rec.natureSupport.get(nature);
    for (const v of [31, 63]) {
      assert.equal(next.atk[v], atk[v]);
      if (nature === 'Serious' && v === 63) continue;
      for (const h of full.rec.keys) {
        const i = h * EV_INPUTS + v;
        assert.equal(next.def[i], def[i]);
      }
    }
  }
};
