import assert from 'node:assert/strict';
import { verifiedReplay } from '../reconstruct.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';

// The same Pokémon supplies both stored stats. Each alternative
// produces the recorded hit, but no roll covers their combination.
export default async ({ played }) => {
  const match = (atk, def, seed) => played('gen9ou', [
    [{ species: 'Umbreon', gender: 'M', level: 26, ability: 'Synchronize', moves: ['Foul Play'],
      nature: 'Timid', evs: { spe: 252 } }],
    [{ species: 'Snorlax', gender: 'M', level: 25, ability: 'Immunity', moves: ['Amnesia'],
      nature: 'Bold', evs: { hp: 252, def }, ivs: { atk } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
  const game = match(0, 252, 3);
  const result = await inferSpreads({ ...game, known: [true, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const kn = JSON.parse(JSON.stringify(result.knowledge.get('p2:0')));
  for (const witness of [game, match(31, 252, 51), match(0, 160, 51)]) {
    assert(verifiedReplay(game.observed, witness.observed).match);
    const [set] = witness.sets[1];
    assert(acceptsEVs(kn, set.evs, set.nature, set.ivs || {}));
  }
  const [mix] = match(31, 160, 51).sets[1];
  assert(acceptsEVs({ ...kn, axes: [] }, mix.evs, mix.nature, mix.ivs || {}));
  assert(!acceptsEVs(kn, mix.evs, mix.nature, mix.ivs || {}));
};
