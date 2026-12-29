import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // A hidden ability asks about the defender's HP inside ModifyDamage.
  // Showdown gives the same answer across every possible starting maximum.
  const play = (item, spd, seed, gear = '') => played('gen9ou', [
    [{ species: 'Jolteon', ability: 'Volt Absorb', item: gear, moves: ['Thunderbolt'], evs: { spa: 252, spe: 252 } }],
    [{ species: 'Dragonite', ability: 'Multiscale', moves: ['Haze'], item, nature: 'Calm', evs: { hp: 252, spd } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
  // A second item can tie the defending item's callback at
  // equal Speed. Keep every assignment in that case.
  for (const gear of ['', 'Life Orb']) {
    const game = play('', 252, 4, gear), other = play('Focus Sash', gear ? 220 : 240, 1, gear);
    assert(verifiedReplay(game.observed, other.observed).match);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed', ability: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    assert(r.events.some(e => e.damage && e.turn === 1));
    assert.equal(!!r.census.counts['EV inactive defence listeners'], !gear);
    const target = r.pokemon.find(p => p.id === 'p2:0');
    for (const { sets } of [game, other]) {
      const [set] = sets[1];
      assert(r.equipment.get(target.id).items.includes(set.item || ''));
      assert(r.equipment.get(target.id).abilities.includes(set.ability));
      assert(target.contains(set.evs, set.nature, set.ivs));
    }
    assert(!target.contains({ hp: 252, spd: 128 }, 'Calm'));
  }
};
