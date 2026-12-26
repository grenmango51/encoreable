import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';
import { containsSpread } from '../inference/knowledge.mjs';

const { toID } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, bench }) => {
  // Stage 2A refutes contradictory equipment BEFORE the single final reading,
  // and caches (raw log, hidden alternatives, per-assignment damage rows) are
  // reused across the final reading's nature passes and Stage 2B.
  const extra = bench.slice(0, 2);
  const p1 = [
    { species: 'Incineroar', ability: 'Intimidate', item: 'Sitrus Berry', nature: 'Adamant', evs: { hp: 32, atk: 32, def: 2 }, moves: ['Flare Blitz', 'Protect'] },
    { species: 'Gholdengo', ability: 'Good as Gold', item: 'Leftovers', nature: 'Modest', evs: { hp: 32, spa: 32, spe: 2 }, moves: ['Shadow Ball', 'Protect'] },
    { species: 'Politoed', ability: 'Drizzle', item: 'Chesto Berry', nature: 'Bold', evs: { hp: 32, def: 32, spd: 2 }, moves: ['Protect'] },
    { species: 'Sableye', ability: 'Prankster', item: 'Roseli Berry', nature: 'Calm', evs: { hp: 32, spd: 32, def: 2 }, moves: ['Protect'] },
    ...extra,
  ];
  const p2 = [
    { species: 'Kingambit', ability: 'Defiant', item: 'Black Glasses', nature: 'Adamant', evs: { hp: 32, atk: 32, def: 2 }, moves: ['Kowtow Cleave', 'Protect'] },
    { species: 'Archaludon', ability: 'Stamina', item: 'Sitrus Berry', nature: 'Modest', evs: { hp: 32, spa: 32, def: 2 }, moves: ['Flash Cannon', 'Protect'] },
    { species: 'Whimsicott', ability: 'Prankster', item: 'Focus Sash', nature: 'Timid', evs: { hp: 32, spe: 32, def: 2 }, moves: ['Protect'] },
    { species: 'Basculegion', ability: 'Swift Swim', item: 'Mystic Water', nature: 'Adamant', evs: { hp: 32, atk: 32, spe: 2 }, moves: ['Protect'] },
    ...extra,
  ];
  const game = played('gen9championsvgc2026regmd', [p1, p2], ['team 1234', 'team 1234'], [
    ['move 2, move 1 2', 'move 2, move 1 1'],
    ['move 2, move 2', 'move 2, move 2'],
  ], 1, '1,2,3,4');
  const p2Read = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 }).sets;
  const prevTrace = process.env.ENCOREABLE_VERIFY_TRACE;
  process.env.ENCOREABLE_VERIFY_TRACE = '1';
  let res;
  try {
    res = await inferSpreads({
      ...game,
      battleDate: '2026-12-20',
      sets: [game.sets[0], p2Read],
      known: [true, false],
      truth: Object.fromEntries(game.sets[1].map((s, i) => [`p2:${i}`, s.evs])),
    });
  } finally {
    if (prevTrace === undefined) delete process.env.ENCOREABLE_VERIFY_TRACE;
    else process.env.ENCOREABLE_VERIFY_TRACE = prevTrace;
  }
  assert(res.complete, `expected complete rebuild, got ${res.stop}`);
  const kn = res.knowledge.get('p2:1');
  assert(containsSpread(kn, game.sets[1][1].evs, game.sets[1][1].nature), 'real spread and nature must survive');
  const eq = res.equipment?.get('p2:1');
  assert(eq?.items.some(it => toID(it) === toID('Sitrus Berry')), 'real in-cut item must survive');
  assert(!eq?.items.some(it => toID(it) === toID('Life Orb')), 'Life Orb must be refuted');
  assert(!eq?.items.some(it => toID(it) === toID('Assault Vest')), 'Assault Vest must be refuted after Protect');
  assert.equal(res.census.counts['settle final'], 1, 'only one final reading should run');
  assert((res.census.counts['raw logs reused from a rebuild'] || 0) >= 1, 'closed final reading should reuse rebuilt raw log');
  assert((res.census.counts['closed stage 2A events'] || 0) > 0, 'Stage 2A must run and refute equipment');
};
