import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // Both the maximum and the stored Defence change on entry.
  // Showdown reads the relation between the two HP fields on
  // both hits. A single initial investment has to fit both bars.
  const play = (item, def) => played('gen9nationaldex', [
    [{ species: 'Haxorus', ability: 'Rivalry', moves: ['Dragon Claw'], gender: 'M',
      nature: 'Adamant', evs: { atk: 252, spe: 252 } }],
    [{ species: 'Terapagos', ability: 'Tera Shift', moves: ['Calm Mind'], gender: 'M',
      nature: 'Bold', item, evs: { hp: 252, def } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 1, '1,2,3,4');
  const game = play('', 220);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  assert.deepEqual(r.events.filter(e => e.damage).map(e => e.turn), [1, 2]);
  const target = r.pokemon.find(p => p.id === 'p2:0');
  for (const match of [game, play('Focus Sash', 216), play('Scope Lens', 216)]) {
    assert(verifiedReplay(game.observed, match.observed).match);
    const [set] = match.sets[1];
    assert(r.equipment.get(target.id).items.includes(set.item));
    assert(target.contains(set.evs, set.nature, set.ivs));
  }
  assert(!target.contains({ hp: 252 }, 'Bold', { def: 31 }));
};
