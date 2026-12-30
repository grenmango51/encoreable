import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The simulator reads the item directly while preparing each hit.
  // The alternate item and the defence that also match the hit
  // must survive together.
  clearCensus();
  for (const [species, ability, move, stat] of [
    ['Donphan', 'Sturdy', 'Earthquake', 'def'],
    ['Gastrodon', 'Storm Drain', 'Earth Power', 'spd'],
  ]) {
    const play = (item, value, seed) => played('gen9ou', [
      [{ species, ability, moves: [move], evs: { hp: 4, atk: 252, spa: 252 } }],
      [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], nature: 'Bold',
        item, evs: { hp: 252, [stat]: value } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
    const game = play('', 252, 4), other = play('Focus Sash', 224, 1);
    assert(verifiedReplay(game.observed, other.observed).match);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    assert(r.events.some(e => e.damage && e.turn === 1));
    const target = r.pokemon.find(p => p.id === 'p2:0');
    for (const { sets } of [game, other]) {
      const [set] = sets[1];
      assert(r.equipment.get(target.id).items.includes(set.item || ''));
      assert(target.contains(set.evs, set.nature, set.ivs));
    }
    assert(!target.contains({ hp: 252, [stat]: 120 }, 'Bold'));
  }
  // Following the earlier hit reaches the same unsuccessful edit
  // as the first order. Its result still leads to a complete rebuild.
  assert(takeCensus().counts['repeated edits reused'] > 0);
};
