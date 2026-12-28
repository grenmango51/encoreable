import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // Each attacker has unannounced ability alternatives. The opening
  // hit needs too many assignments before isolating inert items. Its
  // cheaper table must still leave room for the two later attackers.
  const play = (first, second) => played('gen9ou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Primarina', ability: 'Liquid Voice', moves: ['Moonblast'], evs: { spa: 252 }, nature: 'Modest' },
      { species: 'Dragonite', ability: first, item: 'Choice Band', moves: ['Earthquake'], evs: { atk: 252 }, nature: 'Brave' },
      { species: 'Dragapult', ability: second, item: 'Choice Band', moves: ['U-turn'], evs: { atk: 252 }, nature: 'Brave' }],
  ], ['team 1', 'team 123'], ['move 1', 'switch 2', 'move 1', 'switch 3', 'move 1'].map(m => ['move 1', m]), 1);
  const game = play('Inner Focus', 'Infiltrator'), other = play('Multiscale', 'Clear Body');
  assert(verifiedReplay(game.observed, other.observed).match);
  const read = async game => {
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed', ability: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    return r;
  };
  const r = await read(game);
  for (const battle of [game, other]) for (const [i, set] of battle.sets[1].entries()) {
    const id = 'p2:' + i, equipment = r.equipment.get(id);
    assert(equipment.abilities.includes(set.ability));
    assert(equipment.items.includes(set.item || ''));
    assert(r.pokemon.find(p => p.id === id).contains(set.evs, set.nature, set.ivs));
  }
  assert.deepEqual(r.events.filter(e => e.damage).map(e => e.turn), [1, 3, 5]);
  assert(!r.pokemon.find(p => p.id === 'p2:2').contains({ hp: 4 }, 'Modest', { atk: 0 }));

  // The actual ability changes the type. The initial type alone
  // would miss a power item needed by this replay witness.
  const changed = played('gen9ou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], evs: { hp: 252, spd: 252 }, nature: 'Calm' }],
    [{ species: 'Sylveon', ability: 'Pixilate', item: 'Pixie Plate', moves: ['Hyper Voice'], evs: { spa: 252 }, nature: 'Modest' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const typed = await read(changed);
  const [real] = changed.sets[1], holder = typed.pokemon.find(p => p.id === 'p2:0');
  assert(typed.equipment.get(holder.id).items.includes(real.item));
  assert(holder.contains(real.evs, real.nature, real.ivs));
  assert(!holder.contains({ hp: 4 }, 'Adamant', { spa: 0 }));
};
