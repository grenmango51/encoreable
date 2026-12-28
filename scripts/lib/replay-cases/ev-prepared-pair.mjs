import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // Both stored stats are hidden. The same displayed loss must have
  // a witness under some ability and some maximum, not every ability.
  const play = (ability, hp, spa) => played('gen9ou', [
    [{ species: 'Hariyama', ability, moves: ['Bulk Up'], evs: { hp }, nature: 'Calm' }],
    [{ species: 'Infernape', ability: 'Iron Fist', moves: ['Flamethrower'], evs: { spa }, nature: 'Modest' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const game = play('Guts', 4, 252), other = play('Sheer Force', 12, 248);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[0].map(s => ({ ...s, boxes: { ability: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [hidden, game.sets[1]], known: [false, false] });
  assert(r.complete && !r.warnings.length);
  const target = r.pokemon.find(p => p.id === 'p1:0');
  const source = r.pokemon.find(p => p.id === 'p2:0');
  for (const { sets } of [game, other]) {
    const [[t], [s]] = sets;
    assert(target.contains(t.evs, t.nature, t.ivs));
    assert(source.contains(s.evs, s.nature, s.ivs));
    assert(r.equipment.get(target.id).abilities.includes(t.ability));
  }
  assert(!target.contains({ hp: 252, spd: 252 }, 'Calm', { spd: 31 }));
};
