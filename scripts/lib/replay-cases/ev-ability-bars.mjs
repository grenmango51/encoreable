import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const play = (ability, hp, boost = false) => played('gen9ou', [
    [{ species: 'Snorlax', ability, moves: ['Belly Drum', 'Amnesia'], evs: { hp }, nature: 'Calm' }],
    [{ species: 'Infernape', ability: 'Iron Fist', moves: ['Flamethrower', 'Nasty Plot'], evs: { spa: 252 }, nature: 'Modest' }],
  ], ['team 1', 'team 1'], boost ? [['move 1', 'move 2'], ['move 2', 'move 1']] : [['move 2', 'move 1']], 2);
  const read = async (game, other) => {
    assert(verifiedReplay(game.observed, other.observed).match);
    const hidden = game.sets[0].map(s => ({ ...s, boxes: { ability: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [hidden, game.sets[1]], known: [false, true] });
    assert(r.complete && !r.warnings.length);
    const target = r.pokemon.find(p => p.id === 'p1:0');
    const { abilities } = r.equipment.get(target.id);
    for (const { sets } of [game, other]) {
      const s = sets[0][0];
      assert(target.contains(s.evs, s.nature, s.ivs));
      assert(abilities.includes(s.ability));
    }
    return abilities;
  };
  // Two maxima can print the same loss. A different loss requires
  // the ability that no maximum supported on the first hit.
  const high = await read(play('Immunity', 4), play('Gluttony', 8));
  assert(!high.includes('Thick Fat'));
  const low = await read(play('Thick Fat', 4), play('Thick Fat', 8));
  assert.deepEqual(low, ['Thick Fat']);
  // A roll that already proved the knockout for one ability cannot
  // stand in for the other ability's rolls at the same investment.
  const faint = await read(play('Immunity', 4, true), play('Gluttony', 12, true));
  assert(!faint.includes('Thick Fat'));
};
