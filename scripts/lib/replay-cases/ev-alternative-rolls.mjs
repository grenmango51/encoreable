import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The unshown ability adds a callback during getDamage. Every
  // alternative answers alike here, each with a fresh set of rolls.
  const play = (ability, spa) => played('gen9ou', [
    [{ species: 'Primarina', ability: 'Torrent', moves: ['Calm Mind'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Gastrodon', ability, item: 'Leftovers', moves: ['Surf'], evs: { hp: 4, spa }, nature: 'Modest' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const game = play('Storm Drain', 252), other = play('Sand Force', 244);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { ability: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  assert(r.events.some(e => e.damage && e.turn === 1));
  assert(r.census.counts['EV alternate damage rows checked'] > 0);
  const attacker = r.pokemon.find(p => p.id === 'p2:0');
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(r.equipment.get(attacker.id).abilities.includes(set.ability));
    assert(attacker.contains(set.evs, set.nature, set.ivs));
  }
  assert(!attacker.contains({ hp: 4, spa: 40 }, 'Modest'));
};
