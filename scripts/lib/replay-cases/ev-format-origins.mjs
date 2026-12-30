import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';
import { legalSet } from '../replay-teams.mjs';

const { TeamValidator } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Identical IVs need not have the same possible origins on
  // different ladders. Regional formes can have their own sources,
  // and a changed forme can inherit a transfer from its base.
  const readings = [];
  for (const [format, species, ability] of [
    ['gen9ou', 'Articuno', 'Pressure'],
    ['gen9nationaldex', 'Articuno', 'Pressure'],
    ['gen9nationaldex', 'Articuno-Galar', 'Competitive'],
    ['gen9ou', 'Landorus-Therian', 'Intimidate'],
    ['gen9nationaldex', 'Landorus-Therian', 'Intimidate'],
  ]) {
    const play = ivs => played(format, [
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
      [{ species, ability, moves: ['Rest'], ivs }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
    const game = play({});
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
    const r = await inferSpreads({ ...game, battleDate: '2026-03-08', sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    const target = r.pokemon.find(p => p.id === 'p2:0');
    const validator = TeamValidator.get(format), [set] = game.sets[1];
    for (const n of [29, 30, 31]) {
      const ivs = TeamValidator.fillStats(null, n);
      const legal = legalSet(validator, { ...set, ivs });
      if (legal) assert(verifiedReplay(game.observed, play(ivs).observed).match);
      const kept = target.contains(set.evs, set.nature, ivs);
      assert.equal(kept, legal);
      if (n === 30) readings.push(kept);
    }
  }
  assert.deepEqual(readings, [false, true, false, false, true]);
};
