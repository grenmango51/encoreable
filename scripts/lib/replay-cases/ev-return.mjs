import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const match = (item, seed, ivs, nature = 'Jolly', evs = { hp: 4 }) => played('gen9ou', [
    [{ species: 'Minior', ability: 'Shields Down', item: 'Focus Sash', nature: 'Adamant',
      evs: { hp: 4, atk: 252, spe: 252 }, moves: ['Shell Smash', 'Power Gem'] }],
    [{ species: 'Snorlax', ability: 'Immunity', moves: ['Ice Punch'] },
      { species: 'Lilligant-Hisui', ability: 'Chlorophyll', moves: ['Close Combat'], nature, item, evs, ivs }],
  ], ['team 1', 'team 12'], [
    ['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 1', 'switch 2'], ['move 2', 'switch 2'],
  ], 1, '1,2,3,' + seed);
  const game = match('', 158);
  const vest = match('Assault Vest', 964, { hp: 0, spd: 0 }, 'Rash', { atk: 252 });
  assert(verifiedReplay(game.observed, vest.observed).match);
  const hidden = game.sets[1].map((s, i) => i ? { ...s, boxes: { item: 'assumed' } } : s);
  const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const kn = JSON.parse(JSON.stringify(result.knowledge.get('p2:1')));
  const kept = set => acceptsEVs(kn, set.evs, set.nature, set.ivs || {});
  for (const { sets } of [game, vest]) {
    assert(kept(sets[1][1]));
    assert(result.equipment.get('p2:1').items.includes(sets[1][1].item));
  }
  // The target only switches in. No Speed order is needed to require
  // the same starting item at this maximum on both visits.
  assert(!acceptsEVs(kn, { atk: 252 }, 'Rash', { hp: 25, spd: 2 }));
};
