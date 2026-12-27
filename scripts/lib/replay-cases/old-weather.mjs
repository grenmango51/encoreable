import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  // Some servers give the source on residual losses and keep the
  // status beside a zero on the knockout.
  for (const [weather, species, ability] of [['Sandstorm', 'Flygon', 'Levitate'], ['Hail', 'Swampert', 'Torrent']]) {
    const { observed } = played('gen3ou', [
      [{ species, ability, moves: [weather, 'Toxic', 'Earthquake'] }],
      [{ species: 'Pikachu', evs: { hp: 4 }, ability: 'Static', moves: ['Agility'] }],
    ], ['move 1', 'move 1'], [['move 2', 'move 1'], ['move 3', 'move 1']], 0);
    const old = observed.map(l => {
      if (l.endsWith('|[from] ' + weather) || l.endsWith('|[from] psn')) return l + '|[of] p1a: ' + species;
      return l.replace('|0 fnt', '|0 tox');
    });
    assert(old.includes('|-damage|p2a: Pikachu|0 tox') && old.some(l => l.includes(weather + '|[of]')));
    assert.deepEqual(inTodaysLines(observed), observed);
    assert.deepEqual(inTodaysLines(old), observed);
  }
};
