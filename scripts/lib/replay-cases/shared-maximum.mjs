import assert from 'node:assert/strict';
import { acceptsEVs, evKnowledge, evReach, evSeeds, evSets, evSummary, evSliders, evValues, intersectEVs, moveEV } from '../inference/evs.mjs';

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
    // The same Defence must also fit a comparison with Speed. Several
    // IVs can fit the same EV vector across these disjoint Speed groups.
    { stat: 'def', by: 'spe', width: 24, groups: [{ natures: plain, support: table((k, v) => v < 15 + k * 20).slice(0, 4) }] },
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
  // The same defence also has to fit an order under one item.
  // Partitioning by Speed in addition to HP must not count twice.
  const linked = { ...one, axes: [...one.axes, { by: 'spe', stat: 'def',
    groups: [{ natures: plain, support: table((s, d) => s >= 60 || d < 20) }] }] };
  // Transpose the item link so the exact and grouped tables read
  // different inputs. Intersect as a pin does, after a JSON round trip.
  const reverse = JSON.parse(JSON.stringify(one));
  intersectEVs(reverse, { pairs: {}, conditional: {}, axes: [{ by: 'def', stat: 'spe',
    groups: [{ natures: plain, support: table((d, s) => s >= 60 || d < 20) }] }] });
  // The same condition as two disjoint products. Intersect readings
  // with different partitions, so a supported set may need a different
  // branch in each. Neither the IVs nor the vector can count twice.
  const split = JSON.parse(JSON.stringify(one));
  const mask = (branch, stat, fits) => ({ branch, stat,
    groups: [{ natures: plain, support: table((h, v) => fits(v)).slice(0, 1) }] });
  for (const axes of [
    [mask(0, 'spe', s => s >= 60), mask(1, 'spe', s => s < 60), mask(1, 'def', d => d < 20)],
    [mask(0, 'def', d => d < 20), mask(1, 'def', d => d >= 20), mask(1, 'spe', s => s >= 60)],
  ]) intersectEVs(split, { pairs: {}, conditional: {}, axes });
  // An item partition and an IV parity proof can be handed in
  // separately after a pin. Count their intersection in either order.
  const parity = { pairs: {}, conditional: {}, axes: [],
    ivClasses: Array.from({ length: 64 }, (_, n) => n).filter(n => (n & 1) === (n >> 2 & 1)) };
  const joinedParity = structuredClone(split);
  intersectEVs(joinedParity, parity);
  const pinned = { ...evKnowledge(one), ivClasses: parity.ivClasses };
  intersectEVs(pinned, split);
  const vectors = new Set(), parityVectors = new Set();
  let paritySets = 0;
  let sets = 0, joined = 0, same = 0, spreads = 0;
  for (const hp of few.hp) for (const atk of few.atk) for (const def of few.def) for (const spd of few.spd) for (const spe of few.spe) {
    const prior = same;
    const evs = { hp, atk, def, spa: 0, spd, spe };
    for (const nature of plain) for (const h of ivs.hp) for (const d of ivs.def) {
      const actual = { hp: h, atk: 31, def: d, spa: 31, spd: 0, spe: 31 };
      // Independent, direct evaluation of these small synthetic tables.
      const maximum = h + (hp >> 2), defence = d + (def >> 2), speed = 31 + (spe >> 2);
      const prior = hp + atk + def + spd + spe <= 510 &&
        (nature === 'Hardy' ? (maximum + defence < 40 || (maximum > 85 && defence > 80)) && atk === 0 :
          maximum + defence < 25) &&
        (maximum % 2 ? (spd >> 2) < 30 : (spd >> 2) > 60) &&
        defence < 15 + Math.floor(speed / 24) * 20;
      assert.equal(acceptsEVs(one, evs, nature, actual), prior);
      sets += prior;
      if (h % 2 === d % 2) same += prior;
      const fits = prior && (speed >= 60 || defence < 20);
      assert.equal(acceptsEVs(linked, evs, nature, actual), fits);
      assert.equal(acceptsEVs(reverse, evs, nature, actual), fits);
      assert.equal(acceptsEVs(split, evs, nature, actual), fits);
      const both = fits && h % 2 === d % 2;
      assert.equal(acceptsEVs(joinedParity, evs, nature, actual), both);
      assert.equal(acceptsEVs(pinned, evs, nature, actual), both);
      if (both) {
        parityVectors.add(JSON.stringify(evs));
        paritySets++;
      }
      if (fits) {
        vectors.add(JSON.stringify(evs));
        joined++;
      }
    }
    if (same > prior) spreads++;
  }
  assert(joined > 0 && joined < sets);
  assert.equal(evSets(one), sets);
  assert.equal(evSets(linked), joined);
  assert.equal(evSets(reverse), joined);
  assert.equal(evSets(split), joined);
  assert(paritySets > 0 && paritySets < joined);
  for (const kn of [joinedParity, pinned]) {
    assert.equal(evSets(kn), paritySets);
    assert.equal(evSummary(kn).spreads, parityVectors.size);
  }
  assert.deepEqual(evSummary(split), evSummary(linked));
  assert.deepEqual(evSummary(reverse), evSummary(linked));
  assert.equal(evSummary(linked).spreads, vectors.size);
  const values = evValues(linked), panel = evSliders(linked), splitPanel = evSliders(split);
  assert.deepEqual(splitPanel.values, values);
  assert.deepEqual(panel.values, values);
  const allVectors = [...vectors].map(v => JSON.parse(v));
  for (const [stat, list] of Object.entries(values)) {
    assert.deepEqual(list, [...new Set(allVectors.map(evs => evs[stat]))].sort((a, b) => a - b));
    for (const value of list) {
      const { spread, reach } = moveEV(linked, values, allVectors[0], stat, value);
      assert.deepEqual(panel.move(allVectors[0], stat, value), { spread, reach });
      assert.deepEqual(panel.reach(spread), reach);
      const moved = splitPanel.move(allVectors[0], stat, value);
      assert.equal(moved.spread[stat], value);
      assert(vectors.has(JSON.stringify(moved.spread)));
      assert.deepEqual(moved.reach, evReach(linked, values, moved.spread));
      assert.equal(spread[stat], value);
      assert(vectors.has(JSON.stringify(spread)));
      const seeds = evSeeds(linked, spread, 'Hardy');
      assert(seeds.length && seeds.every(s => acceptsEVs(linked, spread, s.nature, s.ivs)));
      assert.deepEqual(reach, evReach(linked, values, spread));
      for (const [s, options] of Object.entries(values)) {
        assert.deepEqual(reach[s], options.filter(v => vectors.has(JSON.stringify({ ...spread, [s]: v }))));
      }
    }
  }

  // HP and Defence IVs must agree in parity as well as sharing one
  // maximum across the hits. Compare to the direct enumeration above.
  one.ivClasses = parity.ivClasses;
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
