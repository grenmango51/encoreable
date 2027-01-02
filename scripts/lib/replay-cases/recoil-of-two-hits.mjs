import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';

// A move that hits twice, with its user's own recoil exact: what both hits took together is known to a few HP. At the end it
// knocks its target out, on the first hit (26) or on the second (2, 11), and the recoil tells how much was left. The nearest
// spread that fits every hit has no rolls that lead to it. In the reading what both took still binds after the target's HP
// has moved on: in the first game that rules out 4 points in HP.
export default async ({ played, spare, bench }) => {
  for (const [seed, evs, most] of [[26, { hp: 2, def: 3 }, 3], [2, { hp: 7, def: 8 }], [11, { hp: 26, def: 27 }]]) {
    const game = played('gen9championsvgc2026regmd', [
      [{ species: 'Kangaskhan', ability: 'Scrappy', item: 'Kangaskhanite', evs: { hp: 32, atk: 20 }, moves: ['Double-Edge', 'Protect'] }, { ...spare, moves: ['Protect', 'Brick Break'] }, ...bench],
      [{ species: 'Hippowdon', ability: 'Sand Force', item: 'Leftovers', evs, moves: ['Protect', 'Stealth Rock'] }, spare, ...bench],
    ], ['team 1234', 'team 1234'], [['move 2 mega, move 2 +1', 'move 2, move 1'], ['move 1 +1, move 1', 'move 2, move 1'],
      ['move 2, move 1', 'move 1, move 1'], ['move 1 +1, move 1', 'move 2, move 1']], 1, `1,2,3,${seed}`);
    const result = await inferSpreads({ ...game, known: [true, false] }), target = result.pokemon.find(p => p.id === 'p2:0');
    assert(result.complete, `${seed}: ${result.stop}`);
    assert(target.contains(evs), `${seed}: lost the real spread`);
    if (most) assert.equal(target.stats.hp.max, most, `${seed}`);
  }
};
