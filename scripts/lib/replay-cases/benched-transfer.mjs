import assert from 'node:assert/strict';
import { statHints } from '../inference/replay-search.mjs';

export default async ({ played }) => {
  // The pivot with an empty slot takes the item silently. It has
  // already left the field by the time the damage goes missing.
  const play = item => played('gen9ou', [
    [{ species: 'Mew', ability: 'Synchronize', item, moves: ['U-turn'] },
      { species: 'Slowbro', ability: 'Oblivious', moves: ['Calm Mind'] }],
    [{ species: 'Snorlax', ability: 'Thick Fat', item: 'Sticky Barb', moves: ['Curse'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', '']], 0);
  const real = play('Heavy-Duty Boots'), trial = play('');
  const expected = real.observed.find(l => l.endsWith('|[from] item: Sticky Barb'));
  assert(expected.startsWith('|-damage|p2a: Snorlax|'));
  assert(!trial.observed.includes(expected));
  const slots = real.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const holders = async built => (await statHints({ built, score: [1, 0, -Infinity] }, slots, 0,
    { turn: 1, expected, actual: '|upkeep' })).received;
  assert.deepEqual(await holders(trial), [slots[0]]);
  assert.deepEqual(await holders(real), [slots[2]]);
};
