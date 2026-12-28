import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The first table exceeds the branch budget. Its partial rows
  // cannot exclude any attack or prevent a later table finishing.
  // The target heals back to full after each hit.
  const play = (item, spa) => played('gen9ou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], evs: { hp: 252, spd: 252 }, nature: 'Calm' }],
    [{ species: 'Talonflame', ability: 'Flame Body', moves: ['Acrobatics'], evs: { atk: 252 }, nature: 'Adamant' },
      { species: 'Infernape', ability: 'Blaze', item, moves: ['Grass Knot'], evs: { hp: 252, spa }, nature: 'Modest' }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1']], 1);
  const game = play('Miracle Seed', 252);
  const other = play('Choice Specs', 8);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  assert(r.census.counts['EV preparations over the branch budget before a batch']);
  const first = r.pokemon.find(p => p.id === 'p2:0');
  assert(first.contains({ atk: 252 }, 'Adamant'));
  assert(first.contains({ hp: 252 }, 'Modest', { atk: 0 }));
  const attacker = r.pokemon.find(p => p.id === 'p2:1');
  for (const { sets } of [game, other]) {
    const s = sets[1][1];
    assert(attacker.contains(s.evs, s.nature, s.ivs));
    assert(r.equipment.get(attacker.id).items.includes(s.item));
  }
  assert(!attacker.contains({ hp: 252 }, 'Adamant', { spa: 0 }));
};
