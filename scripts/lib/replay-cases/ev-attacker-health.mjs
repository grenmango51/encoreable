import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const read = async (game, other) => {
    assert(verifiedReplay(game.observed, other.observed).match);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    const attacker = r.pokemon.find(p => p.id === 'p2:0');
    for (const { sets } of [game, other]) {
      const s = sets[1][0];
      assert(attacker.contains(s.evs, s.nature, s.ivs));
      assert(r.equipment.get(attacker.id).items.includes(s.item));
    }
    return { attacker, events: r.events };
  };
  const play = (item, spa) => played('gen9ou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], evs: { hp: 252, spd: 252 }, nature: 'Calm' }],
    [{ species: 'Infernape', ability: 'Blaze', item, moves: ['Flamethrower'], evs: { spa }, nature: 'Modest' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const { attacker } = await read(play('Expert Belt', 252), play('Charcoal', 52));
  assert(!attacker.contains({}, 'Adamant', { spa: 0 }));

  // Two HP maxima print the very same bars through both hits.
  // Showdown gives the ability a different answer at the final bar.
  const hurt = (item, hp, spa) => played('gen9ou', [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss', 'Soft-Boiled'], evs: { hp: 252, spd: 252 }, nature: 'Calm' }],
    [{ species: 'Infernape', ability: 'Blaze', item, moves: ['Swords Dance', 'Flamethrower'], evs: { hp, spa }, nature: 'Modest' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 2', 'move 2']], 1);
  const { events } = await read(hurt('', 28, 24), hurt('Charcoal', 32, 244));
  assert(!events.some(e => e.damage && e.turn === 3));
};
