import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';

// Both losses display 97%. Only some of the exact HPs the physical
// hit can leave still display that number after the special hit.
export default async ({ played }) => {
  const game = played('gen3ou', [
    [{ species: 'Charizard', level: 36, ability: 'Blaze', moves: ['Earthquake', 'Ember'], evs: { atk: 252 } }],
    [{ species: 'Kingdra', ability: 'Swift Swim', moves: ['Rain Dance'], evs: { hp: 252, def: 144 } }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 1);
  assert.equal(game.observed.filter(l => l.startsWith('|-damage|p2a: Kingdra|97/100')).length, 2);
  const result = await inferSpreads({ ...game, known: [true, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const mon = result.pokemon.find(p => p.id === 'p2:0');
  assert(mon.contains({ hp: 252, def: 144 }, 'Serious', {}));
  assert(!mon.contains({ hp: 0, def: 72 }, 'Serious', {}));
};
