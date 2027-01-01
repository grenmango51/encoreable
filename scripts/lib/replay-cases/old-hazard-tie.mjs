import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played }) => {
  // Both replacements are tied. The two seeds give opposite
  // hazard orders. Older logs could break the tie a second time.
  for (const seed of [1, 2]) for (const hazard of ['Sticky Web', 'Stealth Rock', 'Spikes']) {
    const game = played('gen9ou', [100, 1].map(level => [
      { species: 'Smeargle', ability: 'Own Tempo', level, moves: [level === 1 ? hazard : 'Sticky Web', 'Explosion'] },
      { species: 'Great Tusk', item: 'Booster Energy', ability: 'Protosynthesis', evs: { atk: 252 }, moves: ['Rapid Spin'] },
    ]), ['team 12', 'team 12'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'switch 2']], 0, '1,2,3,' + seed);
    const today = battleLines(game.observed), old = today.slice();
    const i = old.findIndex(l => l.endsWith('|Booster Energy'));
    old.splice(i, 0, ...old.splice(i + 3, 3));
    const read = lines => battleLines(inTodaysLines(lines));
    assert.deepEqual(read(['|t:|1708267708', ...old]), today);
    assert.deepEqual(read(['|t:|1798256081', ...old]), old);
    assert.deepEqual(read(['|t:|1708267708', ...today]), today);
  }
};
