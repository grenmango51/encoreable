import assert from '../soft-assert.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs, evSummary } from '../inference/evs.mjs';

// Both participants have unknown spreads. Some maxima and defences
// work separately but no Attack joins them in this hit.
export default async ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Earthquake'], nature: 'Timid',
      evs: { spe: 1 }, ivs: { atk: 0 } }],
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Recover'], nature: 'Bold',
      evs: { spe: 1, hp: 252, def: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const result = await inferSpreads({ ...game, known: [false, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  for (const [s, [set]] of game.sets.entries()) {
    const kn = JSON.parse(JSON.stringify(result.knowledge.get('p' + (s + 1) + ':0')));
    assert(acceptsEVs(kn, set.evs, set.nature, set.ivs || {}));
    if (s === 1) {
      assert.equal(kn.link?.stat, 'def');
      assert(evSummary(kn).spreads < evSummary({ ...kn, link: null }).spreads);
    }
  }
};
