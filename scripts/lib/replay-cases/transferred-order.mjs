import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  const game = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Machamp', ability: 'Guts', moves: ['Thief', 'Bulk Up'], nature: 'Jolly', evs: { spe: 80 } }],
    [{ species: 'Omastar', ability: 'Swift Swim', item: 'Quick Claw', moves: ['Spikes'], evs: { spe: 100 } }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 0, '8,2,3,4');
  // Both actions precede the item donor's. Giving the donor only
  // the activated Speed makes the first order impossible.
  assert(game.observed.some(l => l.startsWith('|-item|p1a: Machamp|Quick Claw|')));
  assert.deepEqual(game.observed.filter(l => l.startsWith('|move|')).map(l => l.slice(6, 8)), ['p1', 'p2', 'p1', 'p2']);
  const result = await inferSpreads({ ...game, sets: readOff(game), known: [false, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  assert(result.events.some(e => e.damage));
  for (const [s, [real]] of game.sets.entries()) {
    const p = result.pokemon.find(p => p.id === `p${s + 1}:0`);
    assert(p.contains(real.evs, real.nature, real.ivs || {}));
  }
};
