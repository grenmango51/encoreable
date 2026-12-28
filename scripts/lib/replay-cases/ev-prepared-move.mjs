import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const read = async (game, other) => {
    assert(verifiedReplay(game.observed, other.observed).match);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    assert(r.events.some(e => e.damage && e.turn === 1));
    const mon = r.pokemon.find(p => p.id === 'p2:0');
    for (const { sets } of [game, other]) {
      const s = sets[1][0];
      assert(mon.contains(s.evs, s.nature, s.ivs));
      assert(r.equipment.get(mon.id).items.includes(s.item));
    }
    return mon;
  };
  // Preparation consults the field. Even with the item hidden,
  // both observed rolls require substantial Special Attack.
  const strike = (spa, seed) => played('gen9ou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], evs: { hp: 252, spd: 252 }, nature: 'Calm' }],
    [{ species: 'Jolteon', ability: 'Volt Absorb', item: 'Choice Specs', moves: ['Thunder'], evs: { spa }, nature: 'Modest' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
  const attacker = await read(strike(252, 4), strike(224, 26));
  assert(!attacker.contains({ spe: 4 }, 'Adamant', { spa: 0 }));

  // Here the type, category and power are prepared from a known set.
  const defend = (hp, item) => played('gen3ou', [
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Hidden Power Ice'], evs: { spa: 252 }, nature: 'Modest' }],
    [{ species: 'Celebi', ability: 'Natural Cure', item, moves: ['Swords Dance'], evs: { hp, spd: 252 }, nature: 'Calm' }],
  ], ['move 1', 'move 1'], [], 1);
  const target = await read(defend(252, ''), defend(248, 'Lum Berry'));
  assert(!target.contains({ spe: 4 }, 'Naive', { hp: 0, spd: 0 }));
};
