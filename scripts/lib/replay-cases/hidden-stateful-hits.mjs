import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { evidencePass } from '../inference/evidence.mjs';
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
  } finally {
    if (prev === undefined) delete process.env.ENCOREABLE_VERIFY_HIDDEN;
    else process.env.ENCOREABLE_VERIFY_HIDDEN = prev;
  }
};
