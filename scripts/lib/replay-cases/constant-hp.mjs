import assert from '../soft-assert.mjs';
import { learnShares, unshownBy } from '../inference/replay-search.mjs';

export default ({ played }) => {
  // A named heal gave the same number of HP at two different maxima.
  // Its printed percentage distinguishes their possible starting HP.
  const play = (hp, channel) => played('gen3ou', [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] }],
    [{ species: 'Breloom', gender: 'M', ability: 'Effect Spore', item: 'Sitrus Berry', moves: ['Bulk Up'], evs: { hp } }],
  ], ['move 1', 'move 1'], [['move 1', 'move 1']], channel);
  const shares = new Map(), maxima = [];
  for (const hp of [4, 252]) {
    const { observed } = play(hp, -1);
    learnShares(shares, observed);
    maxima.push(Number(observed.find(l => l.startsWith('|switch|p2a:')).split('/').at(-1)));
  }
  const { observed, sets, formatid } = play(252, 0);
  const wrong = unshownBy(formatid, sets[1][0], shares, { side: 'p2', name: 'Breloom' }, [observed]);
  assert.deepEqual(maxima.map(max => wrong(max)), [1, 0]);
};
