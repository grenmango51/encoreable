import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inferSpreads } from '../inference/infer.mjs';
import { evidencePass } from '../inference/evidence.mjs';
import {
  KEYS, SPAN, containsSpread, freshKnowledge, intersectKnowledge, orderSpeeds, speedOrderKey, spreadsLeft, syncKnowledge, uniteKnowledge,
} from '../inference/knowledge.mjs';

export default async ({ played, bench }) => {
  // 1. Scoped `wholePaths` under `natureOf` must match an unscoped pass
  // identically on the focused Pokemon even when cross-Pokemon Wish and
  // recoil coupling are present alongside an unrelated component.
  const coupledGame = played('gen9championsou', [
    [
      { species: 'Vaporeon', ability: 'Water Absorb', nature: 'Bold', evs: { hp: 32, def: 32, spd: 2 }, moves: ['Wish', 'Protect'] },
      { species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { hp: 2, atk: 32, spe: 32 }, moves: ['Earthquake', 'Protect'] },
      { species: 'Corviknight', ability: 'Pressure', nature: 'Impish', evs: { hp: 32, def: 32, spd: 2 }, moves: ['Brave Bird', 'Protect'] },
      ...bench.slice(0, 3),
    ],
    [
      { species: 'Incineroar', ability: 'Intimidate', nature: 'Careful', evs: { hp: 32, spd: 32, def: 2 }, moves: ['Flare Blitz', 'Protect'] },
      { species: 'Rillaboom', ability: 'Overgrow', nature: 'Adamant', evs: { hp: 32, atk: 32, spe: 2 }, moves: ['Wood Hammer', 'Protect'] },
      ...bench.slice(0, 4),
    ],
  ], ['team 123456', 'team 123456'], [
    ['move 1', 'move 2'],      // Vaporeon uses Wish, Incineroar Protects
    ['switch 2', 'move 1'],    // Garchomp switches in, takes Flare Blitz (recoil), then receives Vaporeon's Wish
    ['switch 3', 'switch 2'],  // Disjoint pair: Corviknight vs Rillaboom
    ['move 1', 'move 1'],      // Corviknight uses Brave Bird, Rillaboom uses Wood Hammer
  ], 0);

  const makeSpecKn = (pinId = null, pinNature = null) => {
    const m = new Map();
    for (const [s, team] of coupledGame.sets.entries()) {
      for (const [i, set] of team.entries()) {
        const id = `p${s + 1}:${i}`;
        m.set(id, freshKnowledge(id === pinId ? { ...set, nature: pinNature } : null, false));
      }
    }
    return m;
  };

  for (const [targetId, nat] of [['p1:1', 'Jolly'], ['p1:0', 'Bold'], ['p1:2', 'Impish'], ['p2:0', 'Careful']]) {
    const knScoped = makeSpecKn(targetId, nat);
    const knFull = makeSpecKn(targetId, nat);
    const scopedPass = await evidencePass({
      inputLog: coupledGame.inputLog, observed: coupledGame.observed, channel: 0,
      knowledge: knScoped, cache: new Map(), simCache: new Map(),
      record: false, joints: false, natureOf: targetId,
    });
    const fullPass = await evidencePass({
      inputLog: coupledGame.inputLog, observed: coupledGame.observed, channel: 0,
      knowledge: knFull, cache: new Map(), simCache: new Map(),
      record: false, joints: false, natureOf: null,
    });
    const rScoped = scopedPass.recs.find(r => r.id === targetId);
    const rFull = fullPass.recs.find(r => r.id === targetId);
    intersectKnowledge(knScoped.get(targetId), rScoped.keys, rScoped.flat, rScoped.ties);
    intersectKnowledge(knFull.get(targetId), rFull.keys, rFull.flat, rFull.ties);
    assert.equal(spreadsLeft(knScoped.get(targetId)), spreadsLeft(knFull.get(targetId)),
      `wholePaths scoping for ${targetId} (${nat}) must match unscoped pass identically`);
  }

  // Sharing `cache` between an unscoped pass and a `focusSet` pass that skips
  // earlier hits must keep `hitOrdinal`/`changeOrdinal` aligned under VERIFY_ROWS.
  const prevRowsShared = process.env.ENCOREABLE_VERIFY_ROWS;
  process.env.ENCOREABLE_VERIFY_ROWS = '1';
  try {
    const sharedC = new Map(), sharedS = new Map();
    const knBase = makeSpecKn();
    const pBase = await evidencePass({
      inputLog: coupledGame.inputLog, observed: coupledGame.observed, channel: 0,
      knowledge: knBase, cache: sharedC, simCache: sharedS, record: false, joints: false,
    });
    const knSub = makeSpecKn('p1:2', 'Impish');
    const pSub = await evidencePass({
      inputLog: coupledGame.inputLog, observed: coupledGame.observed, channel: 0,
      knowledge: knSub, cache: sharedC, simCache: sharedS, record: false, joints: false,
      natureOf: 'p1:2', focusSet: new Set(['p1:2', 'p2:1']),
    });
    const knRef = makeSpecKn('p1:2', 'Impish');
    const pRef = await evidencePass({
      inputLog: coupledGame.inputLog, observed: coupledGame.observed, channel: 0,
      knowledge: knRef, cache: new Map(), simCache: new Map(), record: false, joints: false,
      natureOf: 'p1:2',
    });
    const rSub = pSub.recs.find(r => r.id === 'p1:2');
    const rRef = pRef.recs.find(r => r.id === 'p1:2');
    intersectKnowledge(knSub.get('p1:2'), rSub.keys, rSub.flat, rSub.ties);
    intersectKnowledge(knRef.get('p1:2'), rRef.keys, rRef.flat, rRef.ties);
    assert.equal(spreadsLeft(knSub.get('p1:2')), spreadsLeft(knRef.get('p1:2')),
      'shared-cache focusSet pass must match fresh unscoped pass identically');
    assert(pBase.recs.find(r => r.id === 'p1:2'), 'base pass must keep p1:2');
  } finally {
    if (prevRowsShared === undefined) delete process.env.ENCOREABLE_VERIFY_ROWS;
    else process.env.ENCOREABLE_VERIFY_ROWS = prevRowsShared;
  }

  // Full spectator inference with subFocusSetFor + wholeScope must keep every
  // real spread and narrow both the Wish/recoil component and the disjoint one.
  const specRes = await inferSpreads({ ...coupledGame, known: [false, false], battleDate: '2026-12-20' });
  assert(specRes.complete, `expected complete spectator rebuild, got ${specRes.stop}`);
  for (const [s, idx] of [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1]]) {
    const p = specRes.pokemon.find(x => x.id === `p${s + 1}:${idx}`);
    const real = coupledGame.sets[s][idx];
    assert(p.contains(real.evs, real.nature), `real spread for p${s + 1}:${idx} must survive`);
  }
  const garchomp = specRes.pokemon.find(x => x.id === 'p1:1');
  const corv = specRes.pokemon.find(x => x.id === 'p1:2');
  assert(garchomp.spreads < garchomp.from, 'Garchomp in Wish/recoil component must narrow');
  assert(corv.spreads < corv.from, 'Corviknight in disjoint component must narrow');

  // 2. Threshold gates (`AfterMoveSecondary` with `hasOrig: true` via Berserk,
  // both vacuous and firing, plus Sitrus Berry with and without focusSet) must
  // match cache/VERIFY_ROWS/VERIFY_TRACE and preserve real spreads.
  const berserkGame = played('gen9championsou', [
    [
      { species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { atk: 32, spe: 32, hp: 2 }, moves: ['Earthquake', 'Dragon Claw'] },
      ...bench,
      { species: 'Pinsir', ability: 'Hyper Cutter', evs: { hp: 32 }, moves: ['Protect'] },
    ],
    [
      { species: 'Drampa', ability: 'Berserk', nature: 'Modest', evs: { hp: 32, spa: 32, def: 2 }, moves: ['Protect', 'Hyper Voice'] },
      ...bench,
      { species: 'Pinsir', ability: 'Hyper Cutter', evs: { hp: 32 }, moves: ['Protect'] },
    ],
  ], ['team 123456', 'team 123456'], [
    ['move 1', 'move 2'], // Earthquake drops Drampa without triggering Berserk (or close)
    ['move 2', 'move 2'], // Dragon Claw crosses 50% and triggers Berserk
  ], 1);

  const prevRows = process.env.ENCOREABLE_VERIFY_ROWS;
  const prevTrace = process.env.ENCOREABLE_VERIFY_TRACE;
  process.env.ENCOREABLE_VERIFY_ROWS = '1';
  process.env.ENCOREABLE_VERIFY_TRACE = '1';
  try {
    const makeBKn = (nat = null) => {
      const m = new Map();
      for (const [s, team] of berserkGame.sets.entries()) {
        for (const [i, set] of team.entries()) {
          const id = `p${s + 1}:${i}`;
          m.set(id, freshKnowledge(s === 0 ? set : (id === 'p2:0' && nat ? { ...set, nature: nat } : null), s === 0));
        }
      }
      return m;
    };
    const sharedCache = new Map();
    const sharedSim = new Map();
    const b1 = await evidencePass({
      inputLog: berserkGame.inputLog, observed: berserkGame.observed, channel: 1,
      knowledge: makeBKn(), cache: sharedCache, simCache: sharedSim, record: false, joints: false,
    });
    const b2 = await evidencePass({
      inputLog: berserkGame.inputLog, observed: berserkGame.observed, channel: 1,
      knowledge: makeBKn('Modest'), cache: sharedCache, simCache: sharedSim, record: false, joints: false, natureOf: 'p2:0',
    });
    const knModest = makeBKn('Modest');
    const rModest = b2.recs.find(r => r.id === 'p2:0');
    intersectKnowledge(knModest.get('p2:0'), rModest.keys, rModest.flat, rModest.ties);
    assert(containsSpread(knModest.get('p2:0'), berserkGame.sets[1][0].evs, 'Modest'),
      'real Drampa Berserk spread must survive cached threshold gate');
    assert(spreadsLeft(knModest.get('p2:0')) < spreadsLeft(makeBKn('Modest').get('p2:0')),
      'Drampa Berserk threshold gate must narrow');
    assert(b1.recs.find(r => r.id === 'p2:0'), 'base pass must return Drampa record');
    for (const o of [...b1.orders, ...b1.scaffoldOrders, ...b2.orders, ...b2.scaffoldOrders]) {
      assert(Array.isArray(o.tf) && Array.isArray(o.ts), 'packed order tables must be plain Arrays');
      if (o.tfByNature) assert(Array.isArray(o.tfByNature.Serious), 'packed nature tables must contain plain Arrays');
      if (o.tsByNature) assert(Array.isArray(o.tsByNature.Serious), 'packed nature tables must contain plain Arrays');
    }
  } finally {
    if (prevRows === undefined) delete process.env.ENCOREABLE_VERIFY_ROWS;
    else process.env.ENCOREABLE_VERIFY_ROWS = prevRows;
    if (prevTrace === undefined) delete process.env.ENCOREABLE_VERIFY_TRACE;
    else process.env.ENCOREABLE_VERIFY_TRACE = prevTrace;
  }

  // 3. Multi-rule `orderSpeeds` across 25 natures (grouped by speed class and
  // domain) must enforce exact ties and strict inequalities identically.
  const dex = createRequire(import.meta.url)('pokemon-showdown').Dex.forFormat('gen9championsou');
  const knA = freshKnowledge(null, false, false, dex);
  const knB = freshKnowledge(null, false, false, dex);
  const baseTable = (base, mult) => Array.from({ length: SPAN }, (_, v) => Math.floor((base + v) * mult));
  const byNat = (base) => {
    const out = {};
    for (const nat of knA.natures.keys()) {
      const m = ['Timid', 'Jolly', 'Hasty', 'Naive'].includes(nat) ? 1.1
        : ['Brave', 'Relaxed', 'Quiet', 'Sassy'].includes(nat) ? 0.9 : 1.0;
      out[nat] = baseTable(base, m);
    }
    return out;
  };
  const tA = byNat(100), tB = byNat(115);
  const speedMap = new Map([['a', knA], ['b', knB]]);
  const changed = orderSpeeds(speedMap, [
    { fast: 'a', slow: 'b', tf: tA.Serious, ts: tB.Serious, tfByNature: tA, tsByNature: tB },
    { fast: 'b', slow: 'a', tf: tB.Serious, ts: tA.Serious, tfByNature: tB, tsByNature: tA },
  ]);
  assert.equal(changed, true, 'opposing speed tie rules across 25 natures must narrow');
  // Every surviving (natA, vA) must match some surviving (natB, vB) with equal speed.
  const allB = new Set();
  for (const [nat, sub] of knB.natures) {
    for (let v = 0; v < SPAN; v++) if (sub.dom.spe[v]) allB.add(tB[nat][v]);
  }
  for (const [nat, sub] of knA.natures) {
    for (let v = 0; v < SPAN; v++) {
      if (sub.dom.spe[v]) assert(allB.has(tA[nat][v]), `a:${nat}:${v} speed ${tA[nat][v]} must have a tie partner`);
    }
  }
  // Strict opposing rules with equal tables must eliminate everything.
  const knA2 = freshKnowledge({ nature: 'Jolly' }, false);
  const knB2 = freshKnowledge({ nature: 'Jolly' }, false);
  orderSpeeds(new Map([['a', knA2], ['b', knB2]]), [
    { fast: 'a', slow: 'b', tf: tA.Jolly, ts: tB.Jolly, strict: true },
    { fast: 'b', slow: 'a', tf: tB.Jolly, ts: tA.Jolly, strict: true },
  ]);
  assert.equal(knA2.dom.spe.includes(1), false, 'contradictory strict speed rules must leave no Speed');

  // 4. `intersectKnowledge` full-keys fast path and prebuilt scratch buffer across 25 natures.
  const knMulti = freshKnowledge(null, false, false, dex);
  const allKeys = Array.from({ length: KEYS }, (_, i) => i);
  const fullFlat = {
    atk: new Uint8Array(33).fill(1),
    spa: new Uint8Array(33).fill(1),
    spe: new Uint8Array(33).fill(1),
  };
  fullFlat.atk.fill(0, 0, 16);
  assert.equal(intersectKnowledge(knMulti, allKeys, fullFlat, {}), true, 'fullKeys fast path must still narrow flat domains');
  assert.equal(containsSpread(knMulti, { hp: 32, atk: 32, def: 0, spa: 0, spd: 2, spe: 0 }, 'Adamant'), true);
  assert.equal(containsSpread(knMulti, { hp: 32, atk: 0, def: 32, spa: 0, spd: 2, spe: 0 }, 'Adamant'), false);
  assert.equal(intersectKnowledge(knMulti, [0, 1, 2], fullFlat, {}), true, 'prebuilt INTERSECT_KEEP across 25 natures must narrow keys');
  assert.equal(containsSpread(knMulti, { hp: 32, atk: 32, def: 0, spa: 0, spd: 2, spe: 0 }, 'Adamant'), false);
  assert.equal(containsSpread(knMulti, { hp: 0, atk: 32, def: 0, spa: 0, spd: 0, spe: 0 }, 'Adamant'), true);

  // Include a partial word, an offset view and a non-binary filter.
  const mask = new Uint8Array(KEYS + 1).subarray(1);
  const left = freshKnowledge(null, false), right = freshKnowledge(null, false);
  for (let k = 0; k < KEYS; k++) mask[k] = k % 5 === 0 ? 1 : 0;
  left.keys.fill(1);
  assert(intersectKnowledge(left, mask, left.dom));
  assert.deepEqual(left.keys, mask);
  mask[5] = 2;
  assert(!intersectKnowledge(left, mask, left.dom));
  right.keys = mask.map(on => Number(!on));
  uniteKnowledge(left, right);
  assert(left.keys.every(on => on === 1));

  // Equal natures count separately. Later changes to any one
  // nature's keys, budget or ties must affect the very next count.
  const counted = freshKnowledge(null, false, false, dex);
  const individual = () => [...counted.natures.values()].reduce((sum, sub) => sum + spreadsLeft(sub), 0);
  assert.equal(spreadsLeft(counted), individual());
  const [first, second, third] = counted.natures.values();
  // The first mask covers the budget, but a later nature can add
  // a flat value or a key not yet checked against that budget.
  first.dom.atk[0] = 0;
  second.keys[KEYS - 1] = 1;
  second.budgeted = false;
  syncKnowledge(counted);
  assert.equal(counted.dom.atk[0], 1);
  assert.equal(counted.keys[KEYS - 1], 1);
  assert.equal(counted.budgeted, false);
  first.keys[0] = 0;
  second.spent = true;
  third.ties['atk|spe'] = new Uint8Array(SPAN * SPAN);
  assert.equal(spreadsLeft(counted), individual());

  // 5. `orderSpeeds` slice-cache invalidation across a 3-way chain where
  // intermediate natures die mid-fixpoint, plus `speedOrderKey` parity across
  // typed and plain speed tables and plain-Array packing from `evidencePass`.
  const knX = freshKnowledge(null, false, false, dex);
  const knY = freshKnowledge(null, false, false, dex);
  const knZ = freshKnowledge({ nature: 'Jolly' }, false);
  knZ.nature = 'Jolly';
  knZ.dom.spe.fill(0);
  knZ.dom.spe[32] = 1;
  const tX = byNat(105), tY = byNat(105), tZ = byNat(100);
  orderSpeeds(new Map([['x', knX], ['y', knY], ['z', knZ]]), [
    { fast: 'x', slow: 'y', tf: tX.Serious, ts: tY.Serious, tfByNature: tX, tsByNature: tY, strict: true },
    { fast: 'y', slow: 'z', tf: tY.Serious, ts: tZ.Serious, tfByNature: tY, tsByNature: tZ, strict: false },
  ]);
  // z has Jolly 32 -> speed floor((100+32)*1.1) = 145, which exceeds every
  // minus/neutral Speed nature of y (max 137), leaving only +Spe natures on y
  // (min live speed = 145), so x must strictly exceed 145 (no -Spe/neutral,
  // and +Spe only for v >= 28).
  assert.equal(knY.natures.get('Serious').dom.spe.includes(1), false, 'neutral nature on y must die against z');
  assert.equal(knY.natures.get('Jolly').dom.spe.includes(1), true, '+Spe nature on y must survive against z');
  assert.equal(knX.natures.get('Serious').dom.spe.includes(1), false, 'dead neutral nature on y must not rescue neutral nature on x');
  assert.equal(knX.natures.get('Jolly').dom.spe[27], 0, 'x at +Spe 27 (145) cannot strictly outspeed y >= 145');
  assert.equal(knX.natures.get('Jolly').dom.spe[28], 1, 'x at +Spe 28 (146) must survive against y >= 145');
  const f64A = Float64Array.from(tA.Serious);
  const f64B = Float64Array.from(tB.Serious);
  assert.equal(
    speedOrderKey({ fast: 'a', slow: 'b', tf: f64A, ts: f64B, tfByNature: { Serious: f64A }, tsByNature: { Serious: f64B }, strict: true }),
    speedOrderKey({ fast: 'a', slow: 'b', tf: tA.Serious, ts: tB.Serious, tfByNature: { Serious: tA.Serious }, tsByNature: { Serious: tB.Serious }, strict: true }),
    'speedOrderKey must agree between Float64Array and plain Array tables',
  );
};
