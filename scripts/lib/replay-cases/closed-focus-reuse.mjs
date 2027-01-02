import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { evidencePass } from '../inference/evidence.mjs';
import { setsFromLog } from '../replay-source.mjs';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { containsSpread, freshKnowledge, intersectKnowledge, spreadsLeft } from '../inference/knowledge.mjs';

export default async ({ played, bench, spare }) => {
  const extra = [...bench, spare];

  // 1. Focus-scoped evidence pass in Champions Doubles matches full pass on the
  // focused Pokemon while skipping hits on disjoint unknown teammates.
  const doublesGame = played('gen9championsdoublesou', [
    [
      { species: 'Dondozo', ability: 'Unaware', nature: 'Impish', evs: { hp: 32, def: 32, spd: 2 }, moves: ['Waterfall', 'Protect'] },
      { species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { atk: 32, spe: 32, hp: 2 }, moves: ['Dragon Claw', 'Protect'] },
      ...bench,
    ],
    [
      { species: 'Incineroar', ability: 'Intimidate', nature: 'Careful', evs: { hp: 32, spd: 32, def: 2 }, moves: ['Protect', 'Flare Blitz'] },
      { species: 'Rillaboom', ability: 'Overgrow', nature: 'Adamant', evs: { hp: 32, atk: 32, spe: 2 }, moves: ['Wood Hammer', 'Protect'] },
      ...bench,
    ],
  ], ['team 1234', 'team 1234'], [
    ['move 1 1, move 1 2', 'move 2 1, move 1 1'],
  ], 1);

  const hiddenDoubles = {
    'p2:0': { items: ['', 'Sitrus Berry', 'Assault Vest', 'Safety Goggles'], abilities: ['Intimidate', 'Blaze'] },
    'p2:1': { items: ['', 'Assault Vest', 'Miracle Seed', 'Choice Band'], abilities: ['Overgrow', 'Grassy Surge'] },
  };
  const makeKn = () => {
    const m = new Map();
    for (const [s, team] of doublesGame.sets.entries()) {
      for (const [i, set] of team.entries()) m.set(`p${s + 1}:${i}`, freshKnowledge(s === 0 ? set : null, s === 0));
    }
    return m;
  };
  const knFull = makeKn(), knFocus = makeKn();
  const fullPass = await evidencePass({
    inputLog: doublesGame.inputLog, observed: doublesGame.observed, channel: 1,
    knowledge: knFull, cache: new Map(), simCache: new Map(), record: false, joints: false,
    hidden: hiddenDoubles, natureHits: { project: 'p2:0' },
  });
  const focusPass = await evidencePass({
    inputLog: doublesGame.inputLog, observed: doublesGame.observed, channel: 1,
    knowledge: knFocus, cache: new Map(), simCache: new Map(), record: false, joints: false,
    hidden: hiddenDoubles, natureHits: { project: 'p2:0' }, focusSet: new Set(['p2:0']),
  });
  const rfFull = fullPass.recs.find(r => r.id === 'p2:0');
  const rfFocus = focusPass.recs.find(r => r.id === 'p2:0');
  intersectKnowledge(knFull.get('p2:0'), rfFull.keys, rfFull.flat, rfFull.ties, null, rfFull.natureSupport);
  intersectKnowledge(knFocus.get('p2:0'), rfFocus.keys, rfFocus.flat, rfFocus.ties, null, rfFocus.natureSupport);
  assert.equal(spreadsLeft(knFocus.get('p2:0')), spreadsLeft(knFull.get('p2:0')),
    'focusSet pass must match full pass on focused Pokemon');
  assert(containsSpread(knFocus.get('p2:0'), doublesGame.sets[1][0].evs, doublesGame.sets[1][0].nature),
    'real spread must survive focusSet pass');

  // 2. Cross-cache pureCache reuse for hidden/prepared rows must hit across
  // distinct pass caches sharing simCache and pass VERIFY_ROWS=1.
  const prevVerify = process.env.ENCOREABLE_VERIFY_ROWS;
  process.env.ENCOREABLE_VERIFY_ROWS = '1';
  try {
    const simCache = new Map();
    await evidencePass({
      inputLog: doublesGame.inputLog, observed: doublesGame.observed, channel: 1,
      knowledge: makeKn(), cache: new Map(), simCache, record: false, joints: false,
      hidden: hiddenDoubles, natureHits: { project: 'p2:0' }, focusSet: new Set(['p2:0']),
    });
    // Second pass with a brand-new per-inputLog cache AND a different hidden
    // equipment set (distinct closedCache sub-map), sharing only simCache.
    const hiddenAlt = {
      'p2:0': { items: ['', 'Assault Vest', 'Choice Band'], abilities: ['Intimidate', 'Blaze'] },
      'p2:1': hiddenDoubles['p2:1'],
    };
    await evidencePass({
      inputLog: doublesGame.inputLog, observed: doublesGame.observed, channel: 1,
      knowledge: makeKn(), cache: new Map(), simCache, record: false, joints: false,
      hidden: hiddenAlt, natureHits: { project: 'p2:0' }, focusSet: new Set(['p2:0']),
    });
  } finally {
    if (prevVerify === undefined) delete process.env.ENCOREABLE_VERIFY_ROWS;
    else process.env.ENCOREABLE_VERIFY_ROWS = prevVerify;
  }

  // Without VERIFY_ROWS, verify the second pass actually reuses cached rows.
  const simCache2 = new Map();
  await evidencePass({
    inputLog: doublesGame.inputLog, observed: doublesGame.observed, channel: 1,
    knowledge: makeKn(), cache: new Map(), simCache: simCache2, record: false, joints: false,
    hidden: hiddenDoubles, natureHits: { project: 'p2:0' }, focusSet: new Set(['p2:0']),
  });
  clearCensus();
  await evidencePass({
    inputLog: doublesGame.inputLog, observed: doublesGame.observed, channel: 1,
    knowledge: makeKn(), cache: new Map(), simCache: simCache2, record: false, joints: false,
    hidden: hiddenDoubles, natureHits: { project: 'p2:0' }, focusSet: new Set(['p2:0']),
  });
  const reused = (takeCensus().counts['hidden class rows reused'] || 0)
    + (takeCensus().counts['prepared class rows reused'] || 0);
  assert(reused > 0, `expected cross-cache pureCache row reuse, got ${reused}`);

  // 3. Champions OU: a Pokemon already slightly narrowed by Speed order with
  // many surviving items must still have them read and narrow further while
  // preserving its real spread. Its replacement plays another turn
  // that the first holder's item groups can leave out.
  const singlesGame = played('gen9championsou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { atk: 32, spe: 32, hp: 2 }, moves: ['Earthquake', 'Protect'] }, ...extra],
    [{ species: 'Kingambit', ability: 'Defiant', item: 'Assault Vest', nature: 'Adamant', evs: { hp: 32, def: 32, spd: 2 }, moves: ['Kowtow Cleave'] }, ...extra],
  ], ['team 123456', 'team 123456'], [
    ['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 1', 'move 1'],
  ], 1);
  const p2Read = setsFromLog(singlesGame.observed, 'p2', singlesGame.formatid, { standIn: true, channel: 1 }).sets;
  const r = await inferSpreads({ ...singlesGame, sets: [singlesGame.sets[0], p2Read], known: [true, false], battleDate: '2026-12-20' });
  assert(r.complete, `expected complete rebuild, got ${r.stop}`);
  assert(r.census.counts['closed item classes read through the last active turn'] > 0);
  assert(r.census.counts['closed holders narrowed class by class'] > 0);
  const holder = r.pokemon.find(p => p.id === 'p2:0');
  assert(holder.contains(singlesGame.sets[1][0].evs, singlesGame.sets[1][0].nature),
    'real Kingambit spread must survive');
  assert(holder.spreads < holder.from, 'Kingambit must narrow');
};
