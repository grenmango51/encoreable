import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The second hit starts from a rounded bar with many possible
  // exact HPs. Only running the Damage event on new inputs leaves
  // enough probes to read every hidden item through this hit.
  const play = (item, def) => played('gen9ou', [
    [{ species: 'Dragonite', ability: 'Inner Focus', moves: ['Extreme Speed'],
      evs: { hp: 252, atk: 252 }, nature: 'Adamant' }],
    [{ species: 'Blissey', ability: 'Natural Cure', item, moves: ['Soft-Boiled', 'Calm Mind'],
      evs: { hp: 252, def }, nature: 'Bold' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 2'], ['move 1', 'move 1']], 1);
  const game = play('', 252), other = play('Focus Sash', 248);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  assert(r.census.counts['EV Damage events shared by HP order'] > 0);
  assert(r.events.some(e => e.damage && e.turn === 2));
  const target = r.pokemon.find(p => p.id === 'p2:0');
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(r.equipment.get(target.id).items.includes(set.item || ''));
    assert(target.contains(set.evs, set.nature, set.ivs));
  }
  assert(!target.contains({ hp: 252, def: 192 }, 'Bold'));
};
