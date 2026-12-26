import assert from 'node:assert/strict';
import { acceptsEVs, evKnowledge, evSets, evSummary, evValues, intersectEVs } from '../inference/evs.mjs';

// Two hits on one Pokémon, each a table by the same HP input. A spread counts
// once, whatever number of natures and IVs allow it, and only where one
// maximum fits both hits.
export default async () => {
  const kn = evKnowledge({ cap: 252, ivCap: 31, budget: 510 });
  const few = { hp: [0, 4, 128, 252], atk: [0, 252], def: [0, 60, 252], spa: [0], spd: [4, 252], spe: [0, 120] };
  const all = 0xffffffff;
  intersectEVs(kn, { conditional: {}, pairs: Object.fromEntries(Object.entries(few).map(([s, evs]) =>
    [s, Array.from({ length: 253 }, (_, ev) => evs.includes(ev) ? all : 0)])) });
  const table = fits => Array.from({ length: 95 }, (_, h) =>
    Array.from({ length: 95 }, (_, v) => fits(h, v) ? 1n << BigInt(v) : 0n).reduce((a, b) => a | b).toString(16));
  const plain = ['Hardy', 'Bold'];
  kn.axes = [
    { stat: 'def', groups: [{ natures: ['Hardy'], support: table((h, v) => h + v < 40 || (h > 85 && v > 80)) }, { natures: ['Bold'], support: table((h, v) => h + v < 25) }] },
    { stat: 'spd', groups: [{ natures: plain, support: table((h, v) => (h % 2 ? v < 30 : v > 60)) }] },
    { stat: 'atk', groups: [{ natures: ['Hardy'], support: table((h, v) => v < 40).slice(0, 1) }, { natures: ['Bold'], support: table(() => true).slice(0, 1) }] },
  ];
  let kept = 0, tried = 0;
  for (const hp of few.hp) for (const atk of few.atk) for (const def of few.def) for (const spd of few.spd) for (const spe of few.spe) {
    tried++;
    kept += acceptsEVs(kn, { hp, atk, def, spa: 0, spd, spe });
  }
  assert(kept > 0 && kept < tried);
  assert.equal(evSummary(kn).spreads, kept);

  // Whole sets count every nature and all IVs for themselves. Leave few enough
  // of them to try each one.
  const ivs = { hp: [0, 31], atk: [31], def: [10, 31], spa: [31], spd: [0], spe: [31] };
  const one = { ...evKnowledge({ cap: 252, ivCap: 31, budget: 510 }), axes: kn.axes };
  intersectEVs(one, { conditional: {}, pairs: Object.fromEntries(Object.entries(few).map(([s, evs]) => [s, Array.from({ length: 253 }, (_, ev) =>
    evs.includes(ev) ? ivs[s].reduce((mask, iv) => (mask | (1 << iv)) >>> 0, 0) : 0)])) });
  let sets = 0, same = 0, spreads = 0;
  for (const hp of few.hp) for (const atk of few.atk) for (const def of few.def) for (const spd of few.spd) for (const spe of few.spe) {
    const prior = same;
    for (const nature of plain) for (const h of ivs.hp) for (const d of ivs.def) {
      const fits = acceptsEVs(one, { hp, atk, def, spa: 0, spd, spe }, nature, { hp: h, atk: 31, def: d, spa: 31, spd: 0, spe: 31 });
      sets += fits;
      if (h % 2 === d % 2) same += fits;
    }
    if (same > prior) spreads++;
  }
  assert(sets > 0);
  assert.equal(evSets(one), sets);

  // HP and Defence IVs must agree in parity as well as sharing one
  // maximum across the hits. Compare to the direct enumeration above.
  one.ivClasses = Array.from({ length: 64 }, (_, n) => n).filter(n => (n & 1) === (n >> 2 & 1));
  assert(same > 0 && same < sets);
  assert.equal(evSets(one), same);
  assert.equal(evSummary(one).spreads, spreads);

  // The counter can defer checking affordability to the budget sum.
  // Its printed EV and IV ranges must still exclude values too expensive
  // with the cheapest partners, even where the IV itself is allowed.
  const tight = { ...one, budget: 120, pairs: { ...one.pairs, spe: [...one.pairs.spe] } };
  tight.pairs.spe[120] = 1;
  const summary = evSummary(tight);
  assert.deepEqual(summary.ivs.spe, { min: 31, max: 31, count: 1 });
  let count = 0;
  for (const hp of few.hp) for (const atk of few.atk) for (const def of few.def) for (const spd of few.spd) for (const spe of few.spe) {
    count += acceptsEVs(tight, { hp, atk, def, spa: 0, spd, spe });
  }
  assert(count > 0 && count < spreads);
  assert.equal(summary.spreads, count);
  for (const [stat, values] of Object.entries(evValues(tight))) {
    assert.deepEqual(summary.stats[stat], { min: values[0], max: values.at(-1), count: values.length });
  }
};
