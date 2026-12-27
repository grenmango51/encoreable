import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';

export default async ({ played }) => {
  const race = async (formatid, first, second, again = false) => {
    const both = ['move 1', 'move 1'];
    const game = played(formatid, [[first], [second]], both, again ? [both] : [], 1, '1,2,3,4');
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete);
    assert.deepEqual(r.warnings, []);
    const real = game.sets[1][0];
    assert(r.pokemon.find(p => p.id === 'p2:0').contains(real.evs, real.nature, real.ivs || {}));
    assert(r.equipment.get('p2:0').items.includes(real.item || ''));
    return { items: r.equipment.get('p2:0').items, moves: game.observed.filter(l => l.startsWith('|move|')) };
  };
  const heavy = { species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'], evs: { hp: 4, spe: 252 } };
  const light = { species: 'Jolteon', ability: 'Volt Absorb', moves: ['Agility'], evs: { hp: 4 }, nature: 'Quiet', ivs: { spe: 0 } };

  // No item changes the queued fraction. The simulator still reads
  // the hidden item when sorting, and only one permits this order.
  const slow = await race('gen3ou', heavy, { ...light, item: 'Macho Brace' });
  assert.match(slow.moves[0], /Snorlax/);
  assert.deepEqual(slow.items, ['Macho Brace']);

  // In an older ruleset the same order has a different explanation.
  // The unannounced draw can also go the other way with the same item.
  const earlier = again => race('gen3ou@@@+item:quickclaw', light, { ...heavy, item: 'Quick Claw' }, again);
  assert((await earlier(false)).items.includes(''));
  const reversed = await earlier(true);
  assert.match(reversed.moves[0], /Jolteon/);
  assert.match(reversed.moves[2], /Snorlax/);
  assert.deepEqual(reversed.items, ['Quick Claw']);
};
