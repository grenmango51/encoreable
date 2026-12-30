import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { evSummary } from '../inference/evs.mjs';

// The hit on Zapdos links HP and defence. Its own attack then
// constrains IVs before the next reader starts from those links.
export default async ({ played }) => {
  const game = played('gen3ou', [
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Hidden Power Fighting'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Ice Beam'] }],
  ], ['move 1', 'move 1'], [], 2);
  const previous = process.env.ENCOREABLE_VERIFY_ROWS;
  try {
    process.env.ENCOREABLE_VERIFY_ROWS = '1';
    const result = await inferSpreads({ ...game, known: [false, true] });
    assert(result.complete);
    const user = result.pokemon.find(p => p.id === 'p1:0');
    const [set] = game.sets[0];
    assert(user.contains(set.evs, set.nature, set.ivs));
    assert(user.ivs.spa.count < 32);
    assert.deepEqual(user.ivs, evSummary(result.knowledge.get(user.id)).ivs);
  } finally {
    if (previous === undefined) delete process.env.ENCOREABLE_VERIFY_ROWS;
    else process.env.ENCOREABLE_VERIFY_ROWS = previous;
  }
};
