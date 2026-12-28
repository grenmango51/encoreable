import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played }) => {
  const game = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Snorlax', ability: 'Thick Fat', item: 'Quick Claw', moves: ['Seismic Toss', 'Counter'] }],
    [{ species: 'Aerodactyl', ability: 'Rock Head', moves: ['Rest', 'Sleep Talk', 'Roar', 'Substitute'] }],
  ], ['move 2', 'move 4'], [['move 2', 'move 1'], ['move 1', 'move 2']], 0, '8,2,3,4');
  const log = game.observed.filter(line => !line.startsWith('|t:|'));
  assert.match(log[log.indexOf('|turn|3') + 2], /p1a: Snorlax\|/);
  assert(log.includes('|cant|p2a: Aerodactyl|slp'));
  assert.match(formatWhenPlayed('gen3ou', ['|t:|1735689600', ...log]), /\+item:quickclaw/);
};
