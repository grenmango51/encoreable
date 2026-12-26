import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { containsSpread } from '../inference/knowledge.mjs';

export default async ({ played, bench, spare }) => {
  // A partial sheet gives the nature but leaves the item unresolved.
  const back = [bench[2], spare, { species: 'Milotic', ability: 'Competitive', evs: { hp: 32 }, moves: ['Protect'] },
    { species: 'Primarina', ability: 'Liquid Voice', evs: { hp: 32 }, moves: ['Protect'] }];
  const planted = { spe: 32, spa: 4 };
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: { hp: 32, spe: 23 }, moves: ['Swords Dance'] },
      { species: 'Lucario', ability: 'Inner Focus', evs: { spa: 32 }, moves: ['Vacuum Wave'] }, ...back],
    [{ species: 'Typhlosion', ability: 'Blaze', item: 'Assault Vest', nature: 'Modest', evs: planted, moves: ['Shadow Ball'] },
      bench[0], ...back],
  ], ['team 1234', 'team 1234'], [['move 1, move 1 +1', 'move 1 +1, move 1']], 1);
  const [ours, [lead, ...others]] = game.sets;
  const guess = { ...lead, item: 'Charcoal', boxes: { item: 'assumed' } };
  const inf = await inferSpreads({ ...game, sets: [ours, [guess, ...others]], known: [true, false], battleDate: '2026-12-10' });
  assert(inf.complete);
  assert(inf.equipment.get('p2:0').classes.some(c => c.items.includes(lead.item) && containsSpread(c.knowledge, planted, lead.nature)));
};
