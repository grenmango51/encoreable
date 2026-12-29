import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The same item's callbacks read a flag during preparation and
  // again at BasePower. One attack needs them, the other does not.
  const play = (move, item, atk, seed, ability) => played('gen9ou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Conkeldurr', ability, item, moves: [move], evs: { hp: 4, atk }, nature: 'Adamant' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
  // A second ability also receives the move. Its presence still
  // lets us group the inert item if Showdown returns the same move.
  for (const [ability, attack] of [['Guts', 136], ['Sheer Force', 120]]) {
    const inactive = [];
    for (const [move, atk] of [['Ice Punch', attack], ['Rock Slide', 0]]) {
      const game = play(move, 'Punching Glove', 4, 4, ability), other = play(move, 'Loaded Dice', atk, 1, ability);
      assert(verifiedReplay(game.observed, other.observed).match);
      const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
      const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
      assert(r.complete && !r.warnings.length);
      assert(r.events.some(e => e.damage));
      const key = ability === 'Guts' ? 'EV inactive move fields' : 'EV inactive move relay listeners';
      inactive.push(r.census.counts[key]);
      const attacker = r.pokemon.find(p => p.id === 'p2:0');
      for (const { sets } of [game, other]) {
        const [s] = sets[1];
        assert(attacker.contains(s.evs, s.nature, s.ivs));
        assert(r.equipment.get(attacker.id).items.includes(s.item));
      }
    }
    assert(inactive[0] > 0 && inactive[1] > inactive[0]);
  }
};
