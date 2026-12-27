import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // 1. EV Stage 2A refutes HP-reading residual items after a damaging move with
  // a secondary effect (Shadow Ball) and keeps items valid under an unshown
  // ability (Flame Orb with Water Veil).
  const game = played('gen9ou', [
    [{ species: 'Gholdengo', ability: 'Good as Gold', nature: 'Modest', evs: { spa: 252 }, moves: ['Shadow Ball'] }],
    [{ species: 'Dondozo', ability: 'Unaware', nature: 'Impish', evs: { hp: 252, spd: 252 }, moves: ['Rain Dance'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const p2Read = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 }).sets;
  const r = await inferSpreads({ ...game, sets: [game.sets[0], p2Read], known: [true, false], battleDate: '2026-12-20' });
  assert(r.complete, `expected complete rebuild, got ${r.stop}`);
  const eq = r.equipment.get('p2:0');
  for (const refuted of ['Leftovers', 'Black Sludge', 'Sticky Barb', 'Toxic Orb', 'Air Balloon', 'Assault Vest']) {
    assert(!eq.items.includes(refuted), `expected ${refuted} to be refuted on EV Dondozo`);
  }
  assert(eq.items.includes('Flame Orb'), 'Flame Orb must remain possible with unshown Water Veil');
  const mon = r.pokemon.find(p => p.id === 'p2:0');
  const { evs, nature, ivs } = game.sets[1][0];
  assert(mon.contains(evs, nature, ivs), 'real EV spread must survive');

  // 2. High-HP percentage boundary soundness: on a high-HP Pokemon in a
  // rounded-down format (where 50/100 allows h > M/2 across a wider window
  // than est +- 3), Sitrus Berry must NOT be falsely refuted when it does not
  // activate at 50/100.
  const game2 = played('gen9ou', [
    [{ species: 'Great Tusk', ability: 'Protosynthesis', nature: 'Adamant', evs: { atk: 252 }, moves: ['Earthquake'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', item: 'Sitrus Berry', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Rain Dance'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const bRead = setsFromLog(game2.observed, 'p2', game2.formatid, { standIn: true, channel: 1 }).sets;
  const br = await inferSpreads({ ...game2, sets: [game2.sets[0], bRead], known: [true, false], battleDate: '2026-12-20' });
  assert(br.complete);
  assert(br.equipment.get('p2:0').items.includes('Sitrus Berry'), 'real Sitrus Berry above 50% on Blissey must survive');
  assert(!br.equipment.get('p2:0').items.includes('Leftovers'), 'Leftovers must be refuted on damaged Blissey');
  const bMon = br.pokemon.find(p => p.id === 'p2:0');
  assert(bMon.contains(game2.sets[1][0].evs, game2.sets[1][0].nature, game2.sets[1][0].ivs), 'real Blissey spread must survive');
  const noItem = played('gen9ou', [
    [{ species: 'Great Tusk', ability: 'Protosynthesis', nature: 'Adamant', evs: { atk: 252 }, moves: ['Earthquake'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', item: '', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Rain Dance'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  assert(verifiedReplay(game2.observed, noItem.observed).match);
};
