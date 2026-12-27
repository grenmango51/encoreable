import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { evidencePass } from '../inference/evidence.mjs';
import { eventsNow } from '../inference/census.mjs';
import { setsFromLog } from '../replay-source.mjs';
import { containsSpread, freshKnowledge, intersectKnowledge, spreadsLeft } from '../inference/knowledge.mjs';

export default async ({ played, bench, spare }) => {
  // 1. EV format: unshown Supreme Overlord (0 fainted allies -> unannounced)
  // and multi-turn Metronome must still allow reading Move 2+ hits while
  // keeping both real Metronome and real plain sets sound.
  for (const item of ['', 'Metronome']) {
    const game = played('gen9ou', [
      [{ species: 'Dondozo', ability: 'Unaware', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Rain Dance'] }],
      [{ species: 'Kingambit', ability: 'Supreme Overlord', item, nature: 'Modest', evs: { hp: 252 }, ivs: { atk: 0 }, moves: ['Iron Head', 'X-Scissor'] }],
    ], ['team 1', 'team 1'], [
      ['move 1', 'move 1'],
      ['move 1', 'move 1'],
      ['move 1', 'move 2'],
    ], 1);
    const p2Read = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 }).sets;
    const r = await inferSpreads({ ...game, sets: [game.sets[0], p2Read], known: [true, false], battleDate: '2026-12-20' });
    assert(r.complete, `expected complete rebuild for item=${item}, got ${r.stop}`);
    const mon = r.pokemon.find(p => p.id === 'p2:0');
    const { evs, nature, ivs } = game.sets[1][0];
    assert(mon.contains(evs, nature, ivs), `real spread must survive for item=${item}`);
    assert(mon.spreads < mon.from || Object.keys(r.knowledge.get('p2:0').initialStats || {}).length > 0,
      `expected Kingambit to narrow on Move 2+ hits (item=${item})`);
  }

  // 2. Champions format: multi-turn Metronome in preparedMoveChange must
  // unlock Move 2+ hits and preserve real Metronome spreads under VERIFY_HIDDEN=1.
  const prev = process.env.ENCOREABLE_VERIFY_HIDDEN;
  process.env.ENCOREABLE_VERIFY_HIDDEN = '1';
  try {
    const extra = [...bench, spare];
    for (const item of ['', 'Metronome']) {
      const game = played('gen9championsou', [
        [{ species: 'Dondozo', ability: 'Unaware', nature: 'Impish', evs: { hp: 32, def: 32, spd: 2 }, moves: ['Rain Dance'] }, ...extra],
        [{ species: 'Kingambit', ability: 'Defiant', item, nature: 'Modest', evs: { hp: 32, spd: 32, spe: 2 }, moves: ['Iron Head', 'Kowtow Cleave'] }, ...extra],
      ], ['team 123456', 'team 123456'], [
        ['move 1', 'move 1'],
        ['move 1', 'move 1'],
        ['move 1', 'move 2'],
      ], 1);
      const knowledge = new Map();
      for (const [s, team] of game.sets.entries()) {
        for (const [i] of team.entries()) knowledge.set(`p${s + 1}:${i}`, freshKnowledge(s === 0));
      }
      const pass = await evidencePass({
        inputLog: game.inputLog, observed: game.observed, channel: 1, knowledge, cache: new Map(),
        record: true, natureHits: { project: true },
        hidden: { 'p2:0': { items: ['', 'Metronome', 'Black Glasses', 'Life Orb'], abilities: ['Defiant', 'Supreme Overlord'] } },
      });
      const rec = pass.recs.find(r => r.id === 'p2:0');
      const kn = knowledge.get('p2:0');
      const before = spreadsLeft(kn);
      intersectKnowledge(kn, rec.keys, rec.flat, rec.ties, null, rec.natureSupport);
      assert(spreadsLeft(kn) < before, `expected Champions Kingambit to narrow with hidden Metronome (item=${item})`);
      assert(containsSpread(kn, game.sets[1][0].evs, game.sets[1][0].nature),
        `real champions spread must survive for item=${item}`);
    }

    // 3. Repeated passes sharing `cache` under VERIFY_HIDDEN=1 + VERIFY_ROWS=1
    // must match fresh uncached passes identically on both prepared hits and
    // regular hits with `hit.liveAt`, reuse verified checks on identical passes,
    // and still re-verify when `hidden` adds a new candidate.
    const prevRows = process.env.ENCOREABLE_VERIFY_ROWS;
    process.env.ENCOREABLE_VERIFY_ROWS = '1';
    try {
      const vhGame = played('gen9championsou', [
        [{ species: 'Dondozo', ability: 'Unaware', nature: 'Impish', evs: { hp: 32, def: 32, spd: 2 }, moves: ['Rain Dance', 'Waterfall'] }, ...extra],
        [{ species: 'Kingambit', ability: 'Defiant', item: 'Metronome', nature: 'Modest', evs: { hp: 32, spd: 32, spe: 2 }, moves: ['Iron Head', 'Kowtow Cleave'] }, ...extra],
      ], ['team 123456', 'team 123456'], [
        ['move 2', 'move 1'],
        ['move 1', 'move 1'],
      ], 1);
      const makeVhKn = (nat = null) => {
        const m = new Map();
        for (const [s, team] of vhGame.sets.entries()) {
          for (const [i, set] of team.entries()) {
            m.set(`p${s + 1}:${i}`, freshKnowledge(s === 0 ? set : (i === 0 && nat ? { ...set, nature: nat } : null), s === 0));
          }
        }
        return m;
      };
      const hiddenBase = {
        'p2:0': { items: ['', 'Metronome', 'Black Glasses', 'Safety Goggles', 'Heavy-Duty Boots'], abilities: ['Defiant', 'Supreme Overlord', 'Pressure'] },
      };
      const sharedCache = new Map();
      const sharedSim = new Map();
      const kn1 = makeVhKn();
      const ev1Start = eventsNow();
      const p1 = await evidencePass({
        inputLog: vhGame.inputLog, observed: vhGame.observed, channel: 1, knowledge: kn1,
        cache: sharedCache, simCache: sharedSim, record: false, natureHits: { project: true }, hidden: hiddenBase,
      });
      const ev1 = eventsNow() - ev1Start;
      // Second pass on the exact same cache/state must produce identical bounds
      // and reuse verified checks (strictly fewer simulator events).
      const kn2 = makeVhKn();
      const ev2Start = eventsNow();
      const p2 = await evidencePass({
        inputLog: vhGame.inputLog, observed: vhGame.observed, channel: 1, knowledge: kn2,
        cache: sharedCache, simCache: sharedSim, record: false, natureHits: { project: true }, hidden: hiddenBase,
      });
      const ev2 = eventsNow() - ev2Start;
      const r1 = p1.recs.find(r => r.id === 'p2:0');
      const r2 = p2.recs.find(r => r.id === 'p2:0');
      intersectKnowledge(kn1.get('p2:0'), r1.keys, r1.flat, r1.ties, null, r1.natureSupport);
      intersectKnowledge(kn2.get('p2:0'), r2.keys, r2.flat, r2.ties, null, r2.natureSupport);
      assert.equal(spreadsLeft(kn2.get('p2:0')), spreadsLeft(kn1.get('p2:0')),
        'cached VERIFY_HIDDEN pass must match initial pass identically');
      assert(ev2 < ev1, `expected VERIFY_HIDDEN cache reuse on repeat pass (ev2=${ev2}, ev1=${ev1})`);

      // Adding a new hidden candidate (Choice Band) on the same shared cache
      // must not be masked by cached verification and must match a fresh pass.
      const hiddenWider = {
        'p2:0': { items: [...hiddenBase['p2:0'].items, 'Choice Band'], abilities: hiddenBase['p2:0'].abilities },
      };
      const knW = makeVhKn();
      const knWFresh = makeVhKn();
      const pW = await evidencePass({
        inputLog: vhGame.inputLog, observed: vhGame.observed, channel: 1, knowledge: knW,
        cache: sharedCache, simCache: sharedSim, record: false, natureHits: { project: true }, hidden: hiddenWider,
      });
      const pWFresh = await evidencePass({
        inputLog: vhGame.inputLog, observed: vhGame.observed, channel: 1, knowledge: knWFresh,
        cache: new Map(), simCache: new Map(), record: false, natureHits: { project: true }, hidden: hiddenWider,
      });
      const rW = pW.recs.find(r => r.id === 'p2:0');
      const rWF = pWFresh.recs.find(r => r.id === 'p2:0');
      intersectKnowledge(knW.get('p2:0'), rW.keys, rW.flat, rW.ties, null, rW.natureSupport);
      intersectKnowledge(knWFresh.get('p2:0'), rWF.keys, rWF.flat, rWF.ties, null, rWF.natureSupport);
      assert.equal(spreadsLeft(knW.get('p2:0')), spreadsLeft(knWFresh.get('p2:0')),
        'widened hidden list on shared cache must match fresh VERIFY_HIDDEN pass identically');
    } finally {
      if (prevRows === undefined) delete process.env.ENCOREABLE_VERIFY_ROWS;
      else process.env.ENCOREABLE_VERIFY_ROWS = prevRows;
    }
  } finally {
    if (prev === undefined) delete process.env.ENCOREABLE_VERIFY_HIDDEN;
    else process.env.ENCOREABLE_VERIFY_HIDDEN = prev;
  }
};
