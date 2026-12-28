import assert from 'node:assert/strict';
import { evKnowledge, evSets, evSummary } from '../inference/evs.mjs';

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
};
