import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { containsSpread, freshKnowledge, uniteKnowledge } from '../inference/knowledge.mjs';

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

  // The same log plays under either item. With only these two
  // readings, low Speed needs the Scarf and low bulk needs the Vest.
  const read = async item => {
    const sets = [ours, [{ ...lead, item, evs: {} }, ...others]];
    const result = await inferSpreads({ ...game, sets, known: [true, false], battleDate: '2026-12-10' });
    assert(result.complete);
    return result.knowledge.get('p2:0');
  };
  const vest = await read(lead.item), scarf = await read('Choice Scarf');
  const slow = { spa: 4, spd: 32 }, mixed = { spa: 4 };
  assert(containsSpread(vest, planted) && containsSpread(scarf, slow));
  assert(!containsSpread(vest, mixed) && !containsSpread(scarf, mixed));
  uniteKnowledge(vest, scarf);
  assert(containsSpread(vest, planted) && containsSpread(vest, slow));
  assert(!containsSpread(vest, mixed));
  // An unread class has to keep the missing combination possible.
  uniteKnowledge(vest, freshKnowledge(lead, false));
  assert(containsSpread(vest, mixed));
};
