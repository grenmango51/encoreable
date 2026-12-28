import assert from 'node:assert/strict';
import { abilitiesByStatus } from '../replay-teams.mjs';

export default ({ played }) => {
  for (const item of ['Toxic Orb', 'Flame Orb']) {
    const { observed, formatid, sets } = played('gen9ou', [
      [{ species: 'Clefable', ability: 'Unaware', name: 'Moon', item, moves: ['Calm Mind'] }],
      [{ species: 'Slowking', ability: 'Regenerator', moves: ['Calm Mind'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0);
    // Both abilities allow the status. Only the later loss tells
    // them apart, and an ability change could still explain that.
    const order = lines => abilitiesByStatus(formatid, sets[0][0], ['Magic Guard', 'Unaware'], lines, 'p1');
    assert.deepEqual(order(observed), ['Unaware', 'Magic Guard']);
    assert.deepEqual(order(observed.slice(0, observed.indexOf('|turn|2'))), ['Magic Guard', 'Unaware']);
  }
};
