import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played, readOff }) => {
  const team = ['Celebi', 'Blissey', 'Jirachi', 'Suicune', 'Zapdos', 'Raikou', 'Moltres'].map(species =>
    ({ species, ability: ['Celebi', 'Blissey'].includes(species) ? 'Natural Cure' : species === 'Jirachi' ? 'Serene Grace' : 'Pressure', moves: ['Protect'] }));
  const game = played('gen3ou@@@maxteamsize=7', [team, team.slice(0, 5)], ['move 1', 'move 1'], [], 0);
  const formatid = formatWhenPlayed('gen3ou', game.observed);
  assert.deepEqual(readOff({ ...game, formatid }).map(team => team.length), [7, 5]);
};
