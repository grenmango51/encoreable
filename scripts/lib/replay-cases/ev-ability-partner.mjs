import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // With priority attacks on the known side, the two hidden
  // partners have just one Speed comparison, against each other.
  const play = (hit, fast, single) => played('gen9doublesou', [
    single ?
    [{ species: 'Weavile', ability: 'Pressure', item: 'Choice Band', moves: ['Ice Shard', 'Protect'], nature: 'Adamant', evs: { atk: 252, spe: 252 } },
     { species: 'Ninetales-Alola', ability: 'Snow Warning', moves: ['Protect'], evs: { spe: 252 }, nature: 'Timid' }] :
    [{ species: 'Infernape', ability: 'Iron Fist', moves: ['Flamethrower', 'Nasty Plot'], nature: 'Timid', evs: { spa: 252, spe: 252 } },
     { species: 'Ninetales-Alola', ability: 'Snow Warning', moves: ['Nasty Plot'], evs: { spe: 252 }, nature: 'Timid' }],
    [{ species: 'Cetitan', ability: fast ? 'Slush Rush' : 'Thick Fat', moves: ['Amnesia'],
       nature: single ? (fast ? 'Relaxed' : 'Impish') : (fast ? 'Sassy' : 'Careful'),
       evs: { hp: 252, [single ? 'def' : 'spd']: 252, spe: 4 } },
     { species: 'Gardevoir', ability: 'Synchronize', moves: ['Calm Mind'], nature: fast ? 'Timid' : 'Quiet',
       evs: { hp: 252, spe: fast ? 252 : 0 }, ivs: { spe: fast ? 31 : 0 } }],
  ], ['team 12', 'team 12'], [[hit ? 'move 1 1, move 1' : 'move 2, move 1', 'move 1, move 1']], 1);

  // The faster partner can still go second in snow, but only with
  // an ability the damage to the first partner rules out.
  for (const single of [false, true]) for (const hit of [false, true]) {
    const game = play(hit, false, single), other = play(hit, true, single);
    assert.equal(verifiedReplay(game.observed, other.observed).match, !hit);
    const hidden = game.sets[1].map((s, i) => i ? s : { ...s, boxes: { ability: 'assumed' } });
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    const { abilities } = r.equipment.get('p2:0');
    assert(abilities.includes('Thick Fat'));
    assert.equal(abilities.includes('Slush Rush'), !hit);
    for (const [i, set] of game.sets[1].entries()) {
      const mon = r.pokemon.find(p => p.id === 'p2:' + i);
      assert(mon.contains(set.evs, set.nature, set.ivs || {}));
      const alt = other.sets[1][i];
      if (!hit || i === 1) assert.equal(mon.contains(alt.evs, alt.nature, alt.ivs || {}), !hit);
    }
  }
};
