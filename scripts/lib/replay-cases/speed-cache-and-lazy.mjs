import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { evidencePass } from '../inference/evidence.mjs';
import { containsSpread, freshKnowledge, intersectKnowledge, spreadsLeft } from '../inference/knowledge.mjs';

export default async ({ played, bench }) => {
  // 1. Multi-turn Champions OU battle exercising repeated states across switches
  // (changing `effectOrder`), lone move actions on switch turns, Rain Dance +
  // Swift Swim mid-turn speed changes, Tailwind, paralysis, Grassy Glide
  // priority, and single-handler Residual Speed Boost. Verify under VERIFY_ROWS
  // that `speedCache`, lazy `cachedSpeed`, and priority-only `movePriorities`
  // match live simulator reads identically across passes and nature slices.
  const game = played('gen9championsnationaldex', [
    [
      { species: 'Pelipper', ability: 'Drizzle', nature: 'Bold', evs: { hp: 32, def: 32, spe: 2 }, moves: ['Tailwind', 'Roost', 'Protect'] },
      { species: 'Floatzel', ability: 'Swift Swim', nature: 'Jolly', evs: { atk: 32, spe: 32, hp: 2 }, moves: ['Aqua Jet', 'Wave Crash', 'Protect'] },
      { species: 'Yanmega', ability: 'Speed Boost', nature: 'Timid', evs: { spa: 32, spe: 32, hp: 2 }, moves: ['Protect', 'Air Slash'] },
      ...bench.slice(0, 3),
    ],
    [
      { species: 'Rillaboom', ability: 'Grassy Surge', nature: 'Adamant', evs: { hp: 32, atk: 32, spe: 2 }, moves: ['Grassy Glide', 'Protect', 'Wood Hammer'] },
      { species: 'Weezing', ability: 'Neutralizing Gas', nature: 'Bold', evs: { hp: 32, def: 32, spe: 2 }, moves: ['Protect', 'Sludge Bomb'] },
      { species: 'Sneasler', ability: 'Poison Touch', nature: 'Jolly', evs: { atk: 32, spe: 32, hp: 2 }, moves: ['Protect', 'Close Combat'] },
      ...bench.slice(0, 3),
    ],
  ], ['team 123456', 'team 123456'], [
    ['move 1', 'move 1'],     // Pelipper Tailwind vs Rillaboom Grassy Glide (priority + terrain)
    ['switch 2', 'move 2'],   // Floatzel switches in vs Rillaboom Protect (lone move action)
    ['move 3', 'switch 2'],   // Floatzel Protect vs Weezing Neutralizing Gas (suppresses Swift Swim)
    ['switch 3', 'move 1'],   // Yanmega switches in (sole Residual Speed Boost handler!)
    ['move 1', 'switch 3'],   // Yanmega Protect vs Sneasler (hidden Unburden -> null speed table)
    ['move 1', 'move 1'],     // Yanmega Protect vs Sneasler Protect (repeated null speed table)
    ['switch 3', 'switch 2'], // Floatzel returns (new effectOrder) vs Rillaboom returns
    ['move 1', 'move 2'],     // Aqua Jet vs Protect priority race
    ['move 3', 'move 1'],     // Floatzel Protect vs Grassy Glide (priority + terrain)
    ['move 2', 'move 2'],     // Repeated state (Wave Crash into Protect)
  ], 0);

  const prevRows = process.env.ENCOREABLE_VERIFY_ROWS;
  process.env.ENCOREABLE_VERIFY_ROWS = '1';
  try {
    const makeKn = (pinId = null, pinNature = null) => {
      const m = new Map();
      for (const [s, team] of game.sets.entries()) {
        for (const [i, set] of team.entries()) {
          const id = `p${s + 1}:${i}`;
          m.set(id, freshKnowledge(id === pinId ? { ...set, nature: pinNature } : null, false));
        }
      }
      return m;
    };

    const hidden = {
      'p1:1': { items: ['choicescarf', 'laggingtail', 'ironball', ''], abilities: ['swiftswim', 'waterveil'] },
      'p2:0': { items: ['choicescarf', 'laggingtail', ''], abilities: ['grassysurge', 'overgrow'] },
      'p2:1': { items: ['choicescarf', ''], abilities: ['neutralizinggas', 'levitate'] },
      'p2:2': { items: ['choicescarf', ''], abilities: ['poisontouch', 'unburden'] },
    };

    const sharedCache = new Map();
    const sharedSim = new Map();
    const p1 = await evidencePass({
      inputLog: game.inputLog, observed: game.observed, channel: 0,
      knowledge: makeKn(), cache: sharedCache, simCache: sharedSim,
      record: false, joints: false, hidden,
    });
    assert(sharedSim.__speedTables?.size > 0, 'state-keyed speed cache should populate on pureCache');
    assert([...sharedSim.__speedTables.values()].includes(null),
      'state-keyed speed cache should cache null results from stateful hidden speed abilities');

    // Second pass with a fixed nature must slice cached multi-nature tables and
    // match a fresh uncached pass identically under VERIFY_ROWS.
    const knNat = makeKn('p1:1', 'Jolly');
    const pNat = await evidencePass({
      inputLog: game.inputLog, observed: game.observed, channel: 0,
      knowledge: knNat, cache: sharedCache, simCache: sharedSim,
      record: false, joints: false, hidden, natureOf: 'p1:1',
    });
    const knRef = makeKn('p1:1', 'Jolly');
    const pRef = await evidencePass({
      inputLog: game.inputLog, observed: game.observed, channel: 0,
      knowledge: knRef, cache: new Map(), simCache: new Map(),
      record: false, joints: false, hidden, natureOf: 'p1:1',
    });
    const rNat = pNat.recs.find(r => r.id === 'p1:1');
    const rRef = pRef.recs.find(r => r.id === 'p1:1');
    intersectKnowledge(knNat.get('p1:1'), rNat.keys, rNat.flat, rNat.ties);
    intersectKnowledge(knRef.get('p1:1'), rRef.keys, rRef.flat, rRef.ties);
    assert.equal(spreadsLeft(knNat.get('p1:1')), spreadsLeft(knRef.get('p1:1')),
      'cached speed-table slice must match fresh uncached pass');
    assert(containsSpread(knNat.get('p1:1'), game.sets[0][1].evs, 'Jolly'),
      'real Floatzel spread must survive');
    assert(p1.recs.length === 12, 'expected all 12 Pokemon in pass');

    // 2. Full closed-sheet spectator inference must keep every real spread.
    const full = await inferSpreads({ ...game, known: [false, false], battleDate: '2026-12-20' });
    assert(full.complete, `expected complete closed spectator rebuild, got ${full.stop}`);
    for (const [s, idx] of [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1]]) {
      const p = full.pokemon.find(x => x.id === `p${s + 1}:${idx}`);
      const real = game.sets[s][idx];
      assert(p.contains(real.evs, real.nature), `real spread for p${s + 1}:${idx} must survive`);
    }
  } finally {
    if (prevRows === undefined) delete process.env.ENCOREABLE_VERIFY_ROWS;
    else process.env.ENCOREABLE_VERIFY_ROWS = prevRows;
  }
};
