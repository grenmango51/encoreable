import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, readOff }) => {
  const play = (first, second) => played('gen9ou', [
    [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Calm Mind'], evs: { hp: 4, spe: first } }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Calm Mind'], evs: { hp: 4, spe: second } }],
  ], ['team 1', 'team 1'], Array.from({ length: 24 }, () => ['move 1', 'move 1']), 0, '1,2,3,2');
  const game = play(4, 244), other = play(8, 248);
  assert(verifiedReplay(game.observed, other.observed).match);
  const r = await inferSpreads({ ...game, sets: readOff(game), known: [false, false] });
  assert(r.complete && !r.warnings.length);
  for (const { sets } of [game, other]) {
    for (const [s, [set]] of sets.entries()) {
      const target = r.pokemon.find(p => p.id === `p${s + 1}:0`);
      assert(target.contains(set.evs, set.nature, set.ivs || {}));
      assert(r.equipment.get(target.id).items.includes(set.item || ''));
    }
  }
  // Both orders occur in the first two turns. Repeating them must
  // not exhaust the pair budget and reopen gaps between legal Speeds.
  const target = r.pokemon.find(p => p.id === 'p1:0');
  assert(!target.contains({ hp: 4, spe: 252 }, 'Serious', { spe: 31 }));
};
