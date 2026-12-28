import assert from 'node:assert/strict';
import { learnShares, unshownBy } from '../inference/replay-search.mjs';

export default ({ played }) => {
  // The announcement stays the same, but the percentage of one HP
  // distinguishes two possible maxima. The shared log alone gives no guess.
  for (const [species, ability, item, level] of [
    ['Rattata', 'Run Away', 'Focus Sash', 50], ['Onix', 'Sturdy', '', 45],
  ]) {
    const play = (hp, channel) => played('gen9nationaldex', [
      [{ species: 'Lucario', ability: 'Inner Focus', moves: ['Close Combat'] }],
      [{ species, ability, item, level, evs: { atk: 5 }, ivs: { hp }, moves: ['Tackle'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], channel);
    const { observed, sets, formatid } = play(0, 0), shares = new Map();
    const [low, high] = [0, 31].map(iv => play(iv, -1).observed);
    const maximum = log => Number(log.find(l => l.startsWith('|switch|p2a:')).split('/').at(-1));
    const rank = () => {
      const wrong = unshownBy(formatid, sets[1][0], shares, { side: 'p2', name: species }, [observed]);
      return [low, high].map(log => wrong(maximum(log)));
    };
    assert(observed.includes(`|-damage|p2a: ${species}|2/100`));
    assert.deepEqual(rank(), [0, 0]);
    learnShares(shares, high);
    assert.deepEqual(rank(), [0, 1]);
  }
};
