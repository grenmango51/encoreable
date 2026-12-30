import assert from 'node:assert/strict';
import { learnShares, unshownBy } from '../inference/replay-search.mjs';

export default ({ played }) => {
  // At both maxima the hit prints 88% again. It took nothing, so
  // the next poison tick distinguishes the two maxima.
  const play = (hp, channel) => played('gen9ou', [
    [{ species: 'Eiscue', ability: 'Ice Face', evs: { hp }, moves: ['Agility'] },
      { species: 'Gengar', ability: 'Cursed Body', moves: ['Protect'] }],
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Toxic', 'Moonlight', 'Foul Play'] }],
  ], ['team 12', 'team 1'], [
    ['move 1', 'move 1'], ['switch 2', 'move 2'], ['switch 2', 'move 2'], ['move 1', 'move 3'], ['move 1', 'move 2'],
  ], channel, '1,2,3,7');
  const shares = new Map();
  learnShares(shares, play(4, -1).observed);
  for (const hp of [4, 52]) {
    const { formatid, sets, observed } = play(hp, 0);
    const wrong = unshownBy(formatid, sets[0][0], shares, { side: 'p1', name: 'Eiscue' }, [observed]);
    assert.deepEqual([wrong(292), wrong(304)], hp === 4 ? [0, 1] : [1, 0]);
  }
};
