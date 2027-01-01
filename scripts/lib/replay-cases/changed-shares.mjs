import assert from 'node:assert/strict';
import { learnShares, unshownBy } from '../inference/replay-search.mjs';

export default ({ played }) => {
  // The same switch-in shows the same percentage on the first visit
  // under both maxima. A second layer separates them on the next visit.
  const play = (hp, channel) => played('gen9ou', [
    [{ species: 'Skarmory', ability: 'Sturdy', moves: ['Spikes', 'Iron Defense'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
      { species: 'Raichu', ability: 'Static', moves: ['Agility'], evs: { hp } }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2'],
    ['move 1', 'switch 2'], ['move 2', 'switch 2']], channel);
  const shares = new Map(), investments = [4, 252];
  const maxima = investments.map(hp => {
    const { observed } = play(hp, -1);
    learnShares(shares, observed);
    return parseInt(observed.find(l => l.startsWith('|switch|p2a: Raichu|')).split('|')[4]);
  });
  for (const [i, hp] of investments.entries()) {
    const { formatid, sets, observed } = play(hp, 0);
    const wrong = unshownBy(formatid, sets[1][1], shares, { side: 'p2', name: 'Raichu' }, [observed]);
    assert.equal(wrong(maxima[i]), 0);
    assert.equal(wrong(maxima[1 - i]), 1);
  }
};
