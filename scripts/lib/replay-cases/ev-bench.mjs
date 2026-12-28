import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const match = (hp, def, seed) => played('gen3ou', [
    [{ species: 'Salamence', ability: 'Intimidate', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Earthquake', 'Protect'] }],
    [{ species: 'Snorlax', ability: 'Immunity', evs: { hp, def }, nature: 'Calm', moves: ['Amnesia'] },
      { species: 'Furret', ability: 'Run Away', moves: ['Protect'] }],
  ], ['move 1', 'move 1'], [['move 2', 'switch 2'], ['move 1', 'switch 2']], 1, '1,2,3,' + seed);
  const game = match(252, 0, 2);
  const result = await inferSpreads({ ...game, known: [true, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const kn = result.knowledge.get('p2:0');
  for (const [hp, def, seed] of [[252, 0, 2], [244, 0, 8], [208, 8, 2]]) {
    const witness = match(hp, def, seed);
    assert(verifiedReplay(game.observed, witness.observed).match);
    assert(acceptsEVs(kn, { hp, def }, 'Calm', {}));
  }
  // With these investments the first hit can leave 342 or 343 HP.
  // Both print 75% again on entry. Neither can reach the final 50%.
  assert(!acceptsEVs(kn, { hp: 4, def: 4 }, 'Calm', {}));
};
