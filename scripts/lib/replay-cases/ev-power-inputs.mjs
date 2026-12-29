import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The simulator's power callback asks both weights. One answer
  // depends on the unshown ability, even before the BasePower event.
  const play = (ability, atk) => played('gen9ou', [
    [{ species: 'Dondozo', ability: 'Unaware', moves: ['Rain Dance'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Copperajah', ability, item: 'Leftovers', moves: ['Heavy Slam'], evs: { hp: 4, atk }, nature: 'Adamant' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const game = play('Heavy Metal', 252), other = play('Heavy Metal', 240);
  assert(verifiedReplay(game.observed, other.observed).match);
  assert(!verifiedReplay(game.observed, play('Sheer Force', 252).observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { ability: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  assert(r.events.some(e => e.damage && e.turn === 1));
  assert(r.census.counts['EV damage rolls saved'] > 0);
  const attacker = r.pokemon.find(p => p.id === 'p2:0');
  assert.deepEqual(r.equipment.get(attacker.id).abilities, ['Heavy Metal']);
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(attacker.contains(set.evs, set.nature, set.ivs));
  }
  assert(!attacker.contains({ hp: 4, atk: 40 }, 'Adamant'));
};
