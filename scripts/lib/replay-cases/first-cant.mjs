import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played }) => {
  const { observed } = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Snorlax', item: 'Quick Claw', ability: 'Thick Fat', moves: ['Rest', 'Amnesia', 'Defense Curl', 'Belly Drum'] }],
    [{ species: 'Aerodactyl', ability: 'Rock Head', moves: ['Wing Attack', 'Agility'] }],
  ], ['move 1', 'move 1'], [2, 2, 2, 3, 4].map(i => ['move ' + i, 'move 2']), 0, '10,2,3,4');
  const log = ['|t:|1735689600', ...observed.filter(line => !line.startsWith('|t:|'))];
  assert(log.some((line, i) => line === '|cant|p1a: Snorlax|slp' && log[i + 1].startsWith('|move|p2a:')));
  assert.doesNotMatch(formatWhenPlayed('gen3ou', log.slice(0, log.indexOf('|turn|6'))), /\+item:quickclaw/);
  assert.match(formatWhenPlayed('gen3ou', log), /\+item:quickclaw/);
};
