import assert from 'node:assert/strict';
import { acceptsEVs, evKnowledge, evSummary, intersectEVs } from '../inference/evs.mjs';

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
};
