import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const move of ['Drain Punch', 'Extreme Speed']) {
    const { observed } = played('gen9doublesou', [
      [{ species: 'Lucario', ability: 'Inner Focus', moves: [move] },
       { species: 'Indeedee-F', ability: 'Psychic Surge', moves: ['Protect'] }],
      [{ species: 'Infernape', ability: 'Blaze', moves: ['Upper Hand'] },
       { species: 'Torkoal', ability: 'White Smoke', moves: ['Protect'] }],
    ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1 1, move 1']], 0);
    const now = ['|t:|1706572800', ...observed.slice(observed.indexOf('|turn|1'))];
    const hit = now.findIndex(l => l.startsWith('|move|p2a: Infernape|Upper Hand|'));
    assert(hit > 0);
    const old = now.slice();
    old.splice(hit, 2, '|move|p2a: Infernape|Upper Hand|p1a: Lucario', '|-activate|p1a: Lucario|move: Psychic Terrain');
    assert.equal(old[hit] === now[hit], move === 'Extreme Speed');
    assert.deepEqual(inTodaysLines(old), now);
    assert.deepEqual(inTodaysLines(now), now);
    const hidden = old.slice(0, hit + 2);
    assert.deepEqual(inTodaysLines(hidden), hidden);
  }
};
