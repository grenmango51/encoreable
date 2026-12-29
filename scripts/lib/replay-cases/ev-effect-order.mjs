import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // Replaying the second attack without its item temporarily removes
  // an earlier volatile. Showdown must still see it before Encore.
  const play = spa => played('gen9ou', [
    [{ species: 'Clefable', ability: 'Magic Guard', moves: ['Encore', 'Moonlight'], nature: 'Calm', evs: { hp: 252, spd: 252 } }],
    [{ species: 'Infernape', ability: 'Blaze', moves: ['Flamethrower'], nature: 'Modest', evs: { spa, spe: 252 }, item: 'Metronome' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 1);
  const game = play(252), other = play(240);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  assert(r.census.counts['dry runs restoring key order'] > 0);
  const attacker = r.pokemon.find(p => p.id === 'p2:0');
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(attacker.contains(set.evs, set.nature, set.ivs));
    assert(r.equipment.get(attacker.id).items.includes(set.item));
  }
};
