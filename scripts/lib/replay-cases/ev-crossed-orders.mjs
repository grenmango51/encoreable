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
  const first = result.equipment.get('p1:0').items, second = result.equipment.get('p2:0').items;
  assert(first.includes('Iron Ball') && first.includes('Power Weight'));
  assert(second.includes('') && second.includes('Choice Scarf'));
  assert(!first.includes('') && !second.includes('Iron Ball'));

  // The same reversal need not require equal Speeds. Check the
  // simulator's changed priority with an item excluded above.
  const changed = played('gen9ou', [
    [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Calm Mind'], evs: { hp: 4, spe: 252 } }],
    [{ species: 'Torkoal', ability: 'Shell Armor', item: 'Iron Ball', moves: ['Protect', 'Iron Defense'], evs: { hp: 4 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0, '1,2,3,2');
  const guesses = readOff(changed);
  guesses[1][0].ability = 'Shell Armor';
  const open = await inferSpreads({ ...changed, sets: guesses, known: [false, false] });
  assert(open.complete);
  assert.deepEqual(open.warnings, []);
  for (const [s, [set]] of changed.sets.entries()) {
    const id = `p${s + 1}:0`;
    assert(acceptsEVs(open.knowledge.get(id), set.evs, set.nature, set.ivs || {}));
    assert(open.equipment.get(id).items.includes(set.item || ''));
  }
};
