import assert from 'node:assert/strict';
import { verifiedReplay } from '../reconstruct.mjs';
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

  // The damage on a knockout is clipped. Both investments have
  // witnesses separately, but no roll covers them together.
  const knockout = (hp, def, seed) => played('gen3ou', [
    [{ species: 'Slaking', gender: 'M', ability: 'Truant', nature: 'Adamant',
      moves: ['Strength'], evs: { atk: 252, spe: 252 } }],
    [{ species: 'Heracross', gender: 'M', ability: 'Guts', nature: 'Lonely',
      moves: ['Rest'], evs: { hp, def, spe: 4 }, ivs: { hp: 0, def: 0 } }],
  ], ['move 1', 'move 1'], [], 0, '1,2,3,' + seed);
  const clipped = knockout(0, 0, 3);
  const reading = await inferSpreads({ ...clipped, known: [false, false] });
  assert(reading.complete);
  assert.deepEqual(reading.warnings, []);
  const kn = reading.knowledge.get('p2:0');
  for (const witness of [clipped, knockout(64, 0, 1), knockout(0, 128, 4)]) {
    assert(verifiedReplay(clipped.observed, witness.observed).match);
    const [set] = witness.sets[1];
    assert(acceptsEVs(kn, set.evs, set.nature, set.ivs));
  }
  const [mix] = knockout(64, 128, 4).sets[1];
  assert(acceptsEVs({ ...kn, link: null }, mix.evs, mix.nature, mix.ivs));
  assert(!acceptsEVs(kn, mix.evs, mix.nature, mix.ivs));

  // With both sets hidden, the hits have to agree on the exact HP
  // printed as 81%. The two mixed inputs work separately, never
  // together, even though each hit fits that spread in isolation.
  const twice = (hp, def, seed, item) => played('gen3ou', [
    [{ species: 'Nidoking', gender: 'M', level: 51, ability: 'Poison Point', moves: ['Earthquake'],
      nature: 'Timid', ivs: { atk: 0 }, evs: { spa: 252, spe: 252 } }],
    [{ species: 'Snorlax', gender: 'M', level: 47, item, ability: 'Immunity', moves: ['Amnesia'], nature: 'Bold', evs: { hp, def } }],
  ], ['move 1', 'move 1'], [['move 1', 'move 1']], 0, '1,2,3,' + seed);
  // With a heal between hits the second must start at the exact
  // result of the callback, not just anywhere on the new HP bar.
  for (const [item, hp, def, first, second] of [
    ['', 0, 200, 147, 28],
    ['Leftovers', 52, 176, 31, 40],
  ]) {
    const two = twice(252, 252, 23, item);
    const both = await inferSpreads({ ...two, known: [false, false] });
    assert(both.complete);
    assert.deepEqual(both.warnings, []);
    const linked = JSON.parse(JSON.stringify(both.knowledge.get('p2:0')));
    for (const witness of [two, twice(hp, 252, first, item), twice(252, def, second, item)]) {
      assert(verifiedReplay(two.observed, witness.observed).match);
      assert(acceptsEVs(linked, witness.sets[1][0].evs, 'Bold', {}));
    }
    assert(!acceptsEVs(linked, { hp, def }, 'Bold', {}));
  }
};
