import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played }) => {
  const game = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Snorlax', gender: 'M', ability: 'Thick Fat', item: 'Quick Claw', moves: ['Seismic Toss'] }],
    [{ species: 'Aerodactyl', gender: 'M', ability: 'Rock Head', moves: ['Pursuit'] }],
  ], ['move 1', 'move 1'], [], 0, '2,2,3,4');
  assert.match(game.observed.find(line => line.startsWith('|move|')), /p1a: Snorlax\|/);
  const dated = ['|t:|1735689600', ...game.observed.filter(line => !line.startsWith('|t:|'))];
  assert.match(formatWhenPlayed('gen3ou', dated), /\+item:quickclaw/);
};
