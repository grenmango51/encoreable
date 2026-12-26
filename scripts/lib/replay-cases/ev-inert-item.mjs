import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // A listener that ignores this move cannot spend a full damage
  // table on every hit. The last hit concerns a different defender.
  const play = item => played('gen9ou', [
    [{ species: 'Donphan', ability: 'Sturdy', nature: 'Adamant', evs: { atk: 252 }, moves: ['Ice Shard'] }],
    [{ species: 'Dondozo', ability: 'Water Veil', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Rain Dance'] },
      { species: 'Skarmory', ability: 'Sturdy', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Roost'], item }],
  ], ['team 1', 'team 12'], [...Array(5).fill(['move 1', 'move 1']), ['move 1', 'switch 2']], 1);
  const game = play('');
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  assert(r.events.some(e => e.damage && e.turn === 6));
  const later = r.pokemon.find(p => p.id === 'p2:1');
  for (const item of ['Occa Berry', 'Yache Berry']) {
    const other = play(item);
    assert(verifiedReplay(game.observed, other.observed).match);
    assert(r.equipment.get(later.id).items.includes(item));
    const { evs, nature, ivs } = other.sets[1][1];
    assert(later.contains(evs, nature, ivs));
  }
  assert(!later.contains({}, 'Mild', { def: 0 }));
};
