import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // Either the move or the terrain has the only other callback.
  // With both, the intermediate move is observed as well.
  for (const [species, ability, move, atk, isolated] of [
    ['Umbreon', 'Synchronize', 'Knock Off', 8, true],
    ['Indeedee', 'Psychic Surge', 'Rock Slide', 0, true],
    ['Indeedee', 'Psychic Surge', 'Knock Off', 0, false],
  ]) {
    const play = (item, atk) => played('gen9ou', [
      [{ species, ability, item: 'Leftovers', moves: ['Calm Mind'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
      [{ species: 'Conkeldurr', ability: 'Guts', item, moves: [move], evs: { hp: 4, atk }, nature: 'Adamant' }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
    const game = play('', 4), other = play('Loaded Dice', atk);
    assert(verifiedReplay(game.observed, other.observed).match);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    assert(r.events.some(e => e.damage));
    assert.equal(!!r.census.counts['EV isolated field or move listeners'], isolated);
    assert.equal(!!r.census.counts['EV intermediate listener inputs'], !isolated);
    const attacker = r.pokemon.find(p => p.id === 'p2:0');
    for (const { sets } of [game, other]) {
      const [s] = sets[1];
      assert(attacker.contains(s.evs, s.nature, s.ivs));
      assert(r.equipment.get(attacker.id).items.includes(s.item || ''));
    }
  }
};
