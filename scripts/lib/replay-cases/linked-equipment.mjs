import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { containsSpread } from '../inference/knowledge.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played, bench, spare }) => {
  // Charcoal can explain the damage at low SpA. A Choice Scarf can
  // explain the order at low Speed. No single item can do both.
  const planted = { spe: 32, spa: 4 };
  const last = [spare, { species: 'Milotic', ability: 'Competitive', evs: { hp: 32 }, moves: ['Protect'] },
    { species: 'Primarina', ability: 'Liquid Voice', evs: { hp: 32 }, moves: ['Protect'] }];
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: { hp: 32, spe: 23 }, moves: ['Swords Dance'] },
      { ...bench[0], evs: { spe: 32 } }, bench[2], ...last],
    [{ species: 'Typhlosion', ability: 'Blaze', item: 'Charcoal', nature: 'Modest', evs: planted, moves: ['Flamethrower'] },
      bench[0], bench[2], ...last],
  ], ['team 1234', 'team 1234'], [['move 1, move 1', 'move 1 +1, move 1']], 1);
  const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 }).sets;
  const inf = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false], battleDate: '2026-12-10' });
  assert(inf.complete);
  const kept = evs => containsSpread(inf.knowledge.get('p2:0'), evs, 'Modest');
  const low = { spa: 4, spe: 0 };
  assert(kept(planted));
  assert(kept({ spa: 32, spe: 0 }));
  assert(!inf.equipment.get('p2:0').classes.some(c => containsSpread(c.knowledge, low, 'Modest')));
  assert(!kept(low));
};
