import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The simulator's power callback asks both weights. One answer
  // depends on the unshown ability, even before the BasePower event.
  const play = (ability, atk, hits = 1) => played('gen9ou', [
    [{ species: 'Dondozo', ability: 'Unaware', moves: ['Rain Dance'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Copperajah', ability, item: 'Leftovers', moves: ['Heavy Slam'], evs: { hp: 4, atk }, nature: 'Adamant' }],
  ], ['team 1', 'team 1'], Array(hits).fill(['move 1', 'move 1']), 1);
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

  // The next hit can skip stat inputs excluded for a named ability
  // on the first hit. It must still read the other ability's rows.
  const twice = play('Heavy Metal', 252, 2);
  assert(verifiedReplay(twice.observed, play('Heavy Metal', 240, 2).observed).match);
  const repeat = await inferSpreads({ ...twice, sets: [twice.sets[0], hidden], known: [true, false] });
  assert(repeat.complete && !repeat.warnings.length);
  assert(repeat.census.counts['EV stat rows already excluded by equipment'] > 0);
  const after = repeat.pokemon.find(p => p.id === 'p2:0');
  assert(after.contains({ hp: 4, atk: 252 }, 'Adamant'));
  assert(after.contains({ hp: 4, atk: 240 }, 'Adamant'));
  assert(attacker.contains({ hp: 4, atk: 120 }, 'Adamant'));
  assert(!after.contains({ hp: 4, atk: 120 }, 'Adamant'));
};
