import assert from 'node:assert/strict';
import { acceptsEVs, evKnowledge, evSeeds, evSets, evSummary } from '../inference/evs.mjs';

// Count a small set of explicit EV/IV pairs independently. Adjacent
// investments can have the same number of IVs but different masks.
export default async () => {
  const kn = evKnowledge({ cap: 6, ivCap: 31, budget: 0 });
  const stats = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
  const options = [[0], [1], [31], [], [10, 20], [1, 31], [2, 4, 8]];
  const totals = Array(37).fill(0);
  function visit(index, cost) {
    if (index === stats.length) { totals[cost]++; return; }
    for (let ev = 0; ev <= kn.cap; ev++) {
      for (const iv of options[(ev + index) % options.length]) visit(index + 1, cost + ev);
    }
  }
  visit(0, 0);
  for (const [index, stat] of stats.entries()) {
    kn.pairs[stat] = options.map((_, ev) => options[(ev + index) % options.length]
      .reduce((mask, iv) => (mask | (1 << iv)) >>> 0, 0));
  }
  kn.conditional.atk = [{ natures: ['Hardy'], pairs: kn.pairs.atk }];
  // Adding a table that allows every input takes the other counting
  // path. The budget must still bound every EV and IV in the summary.
  const axes = [{ stat: 'def', groups: [{ natures: ['Hardy'], support: ['1ffffffff'] }] }];
  let count = 0;
  for (const [budget, ways] of totals.entries()) {
    count += ways;
    assert.equal(evSets({ ...kn, budget }), count);
    assert.deepEqual(evSummary({ ...kn, budget, axes }), evSummary({ ...kn, budget }));
  }

  // The first two natures have different HP and defence choices,
  // then exactly the same investments left despite different IVs.
  // The third loses an Attack investment. Compare each budget with
  // explicit enumeration of both sets and distinct EV vectors.
  const small = evKnowledge({ cap: 1, ivCap: 31, budget: 0 });
  for (const stat of stats) small.pairs[stat] = [1, 2];
  const names = ['Hardy', 'Modest', 'Calm'];
  const attacks = [[1, 2], [4, 8], [0, 4]];
  const defences = [['1', '2'], ['2', '1'], ['3', '3']];
  small.conditional.atk = names.map((name, i) => ({ natures: [name], pairs: attacks[i] }));
  small.axes = [{ stat: 'def', groups: names.map((name, i) => ({ natures: [name], support: defences[i] })) }];
  // The two defences must still share a maximum when the counter
  // projects away the last HP-dependent row.
  for (const special of [null, [['1', '3'], ['2', '1'], ['3', '2']]]) {
    if (special) small.axes.push({ stat: 'spd', groups: names.map((name, i) => ({ natures: [name], support: special[i] })) });
    for (let budget = 0; budget <= 6; budget++) {
      let sets = 0, spreads = 0;
      for (let n = 0; n < 64; n++) {
        const [hp, atk, def, spa, spd, spe] = stats.map((_, i) => (n >> i) & 1);
        if (hp + atk + def + spa + spd + spe > budget) continue;
        const ways = names.filter((_, i) => attacks[i][atk] && (Number(defences[i][hp]) & (1 << def)) &&
          (!special || (Number(special[i][hp]) & (1 << spd)))).length;
        sets += ways;
        if (ways) spreads++;
      }
      small.budget = budget;
      assert.equal(evSets(small), sets);
      assert.equal(evSummary(small).spreads, spreads);
    }
  }

  // More than 320 nature and IV products, but only two patterns
  // of possible Attack investments. Some investments have the same
  // IV count on different rows and cannot share their actual IVs.
  const wide = evKnowledge({ cap: 1, ivCap: 31, budget: 0 });
  wide.axes = [];
  wide.ivClasses = Array.from({ length: 64 }, (_, n) => n)
    .filter(n => stats.reduce((parity, _, j) => parity ^ ((n >> j) & 1), 0) === 0);
  for (const stat of stats) wide.pairs[stat] = [3, 12];
  const labels = Array.from({ length: 12 }, (_, i) => 'nature' + i);
  wide.conditional.atk = labels.map((name, i) => ({
    natures: [name], pairs: i % 2 ? [0, 3] : [12, 0],
  }));
  for (let budget = 0; budget <= 6; budget++) {
    wide.budget = budget;
    const valid = Array.from({ length: 64 }, (_, n) => n).filter(n =>
      stats.reduce((sum, _, j) => sum + ((n >> j) & 1), 0) <= budget);
    const summary = evSummary(wide);
    assert.equal(summary.spreads, valid.length);
    assert.equal(evSets(wide), valid.length * (labels.length / 2) * wide.ivClasses.length);
    assert.equal(summary.natures.length, budget ? labels.length : labels.length / 2);
    for (const s of stats) assert.equal(summary.ivs[s].count, budget ? 4 : 2);
  }

  // Both directions of a transfer link. The free stat admits two
  // different singleton partners and one larger set. Restating
  // its source mask explicitly forces the full product instead.
  const paired = evKnowledge({ cap: 1, ivCap: 31, budget: 0 });
  const mask = 0x80000003;
  const table = Array(32).fill(0);
  table[0] = 2;
  table[1] = 1;
  table[31] = mask;
  Object.assign(paired, {
    axes: [], ivClasses: [], ivClassMask: 0x80000000,
    ivTransfer: [1, mask, mask, mask, mask, 1],
    ivTransferLinks: [[3, 1, table], [4, 2, table]],
    pairs: { spa: [1, mask], def: [2, mask] },
  });
  for (let budget = 0; budget <= 6; budget++) {
    paired.budget = budget;
    const full = { ...paired, pairs: { ...paired.pairs, atk: [mask, mask], spd: [mask, mask] } };
    assert.deepEqual(evSummary(paired), evSummary(full));
    assert.equal(evSets(paired), evSets(full));
    for (let n = 0; n < 64; n++) {
      const evs = Object.fromEntries(stats.map((s, j) => [s, n >> j & 1]));
      if (Object.values(evs).reduce((a, b) => a + b) > budget) continue;
      const seeds = evSeeds(paired, evs, 'Hardy', { atk: 0, def: 1, spa: 0, spd: 1 });
      assert(seeds.length);
      for (const { nature, ivs } of seeds) assert(acceptsEVs(full, evs, nature, ivs));
    }
  }
};
