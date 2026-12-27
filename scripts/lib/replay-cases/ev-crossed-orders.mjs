import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';

export default async ({ played, readOff }) => {
  const game = played('gen9ou', [
    [{ species: 'Jolteon', ability: 'Volt Absorb', item: 'Iron Ball', moves: ['Calm Mind'], evs: { hp: 4, spe: 4 } }],
    [{ species: 'Torkoal', ability: 'Shell Armor', moves: ['Iron Defense'], nature: 'Timid', evs: { hp: 4, spe: 236 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0, '1,2,3,2');
  // Neither item is announced. Each order on its own admits both
  // extremes. Together they need one pair of Speeds and items.
  assert.deepEqual(game.observed.filter(l => l.startsWith('|move|')).map(l => l.split('|')[2]), [
    'p2a: Torkoal', 'p1a: Jolteon', 'p1a: Jolteon', 'p2a: Torkoal',
  ]);
  const sets = readOff(game);
  Object.assign(sets[0][0], { item: 'Iron Ball' });
  Object.assign(sets[1][0], { ability: 'Shell Armor' });
  const result = await inferSpreads({ ...game, sets, known: [false, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const [fast, slow] = ['p1:0', 'p2:0'].map(id => result.knowledge.get(id));
  for (const [s, kn] of [fast, slow].entries()) {
    const [set] = game.sets[s];
    assert(acceptsEVs(kn, set.evs, set.nature, set.ivs || {}));
  }
  assert(!acceptsEVs(fast, { spe: 252 }, 'Serious', {}));
  assert(!acceptsEVs(slow, { spe: 0 }, 'Serious', {}));
};
