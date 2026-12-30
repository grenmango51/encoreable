import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The faster item on one partner needs the other partner's
  // snow ability. The damage can rule that ability out.
  const play = (hit, fast) => played('gen9doublesou', [
    [{ species: 'Weavile', ability: 'Pressure', item: 'Choice Band', moves: ['Ice Shard', 'Protect'],
       nature: 'Adamant', evs: { atk: 252, spe: 252 } },
     { species: 'Ninetales-Alola', ability: 'Snow Warning', moves: ['Protect'], evs: { spe: 252 }, nature: 'Timid' }],
    [{ species: 'Cetitan', ability: fast ? 'Slush Rush' : 'Thick Fat', moves: ['Amnesia'],
       nature: 'Impish', evs: { hp: 128, def: 252, spe: 128 } },
     { species: 'Gengar', ability: 'Cursed Body', item: fast ? 'Choice Scarf' : '', moves: ['Nasty Plot'],
       nature: 'Quiet', evs: { hp: 252 }, ivs: { spe: 0 } }],
  ], ['team 12', 'team 12'], [[hit ? 'move 1 1, move 1' : 'move 2, move 1', 'move 1, move 1']], 1);
  for (const hit of [false, true]) {
    const game = play(hit, false), other = play(hit, true);
    assert.equal(verifiedReplay(game.observed, other.observed).match, !hit);
    const hidden = game.sets[1].map((s, i) => ({ ...s, boxes: { [i ? 'item' : 'ability']: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    assert.equal(r.equipment.get('p2:0').abilities.includes('Slush Rush'), !hit);
    const { items } = r.equipment.get('p2:1');
    assert(items.includes('') && items.includes('Lagging Tail'));
    assert.equal(items.includes('Choice Scarf'), !hit);
    for (const [i, set] of hidden.entries()) {
      assert(r.pokemon.find(p => p.id === 'p2:' + i).contains(set.evs, set.nature, set.ivs || {}));
    }
  }
};
