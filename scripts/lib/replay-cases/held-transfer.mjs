import assert from 'node:assert/strict';
import { learnShares, unshownBy } from '../inference/replay-search.mjs';

export default ({ played }) => {
  const run = (hp, view) => played('gen9ou', [
    [{ species: 'Gardevoir', ability: 'Synchronize', moves: ['Psychic'], nature: 'Timid', evs: { spa: 252, spe: 252 } }],
    [{ species: 'Breloom', ability: 'Technician', item: 'Focus Sash', moves: ['Leech Seed'], nature: 'Adamant',
      evs: { atk: 252, spe: 252 }, ivs: { hp } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], view, '2,2,3,4');
  const actual = run(10, 0), other = run(20, 0);
  assert(actual.observed.includes('|-heal|p2a: Breloom|15/100|[silent]'));
  assert(other.observed.includes('|-heal|p2a: Breloom|14/100|[silent]'));
  const exact = run(10, -1).observed, shares = new Map();
  learnShares(shares, exact);
  const read = (lines, kind) => lines.find(l => l.startsWith(`|-${kind}|p2a: Breloom|`)).split('|')[3].split('/').map(Number);
  const [left, max] = read(exact, 'damage'), [, alternative] = read(run(20, -1).observed, 'damage');
  const given = new Map([['p1 Gardevoir', { amount: read(exact, 'heal')[0] - left }]]);
  const wrong = unshownBy(actual.formatid, actual.sets[1][0], shares, { side: 'p2', name: 'Breloom' }, [actual.observed]);
  // The item left one HP. Starting with two also displays 1%, but only
  // that extra point could make the other maximum match the later heal.
  assert.deepEqual([wrong(max, given), wrong(alternative, given)], [0, 1]);
};
