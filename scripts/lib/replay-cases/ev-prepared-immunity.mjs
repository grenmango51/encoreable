import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // With the ordinary empty item the simulator returns before getDamage.
  // An item that lets the hit land must keep all compatible defences,
  // both when the HP bar remains and when the hit is lethal.
  for (const level of [100, 40]) {
    const play = (item, def, seed) => played('gen9ou', [
      [{ species: 'Donphan', ability: 'Sturdy', moves: ['Earthquake'], evs: { hp: 4, atk: 252, spe: 252 } }],
      [{ species: 'Corviknight', level, ability: 'Pressure', moves: ['Roost'], item, nature: 'Bold', evs: { hp: 252, def } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
    const game = play('Iron Ball', 252, 4), other = play('Iron Ball', 240, 1);
    assert(verifiedReplay(game.observed, other.observed).match);
    assert(play('', 252, 4).observed.some(l => l.startsWith('|-immune|')));
    assert.equal(game.observed.some(l => l.startsWith('|-damage|') && l.endsWith('|0 fnt')), level === 40);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    assert(r.events.some(e => e.damage && e.turn === 1));
    const target = r.pokemon.find(p => p.id === 'p2:0');
    for (const { sets } of [game, other]) {
      const [set] = sets[1];
      assert(r.equipment.get(target.id).items.includes(set.item));
      assert(target.contains(set.evs, set.nature, set.ivs));
    }
    if (level === 100) assert(!target.contains({ hp: 252, def: 120 }, 'Bold'));
  }
};
