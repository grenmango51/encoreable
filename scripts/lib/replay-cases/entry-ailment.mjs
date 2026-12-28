import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  const play = item => played('gen9doublesou', [
    [{ species: 'Tyranitar', ability: 'Unnerve', item, moves: ['Substitute'] },
      { species: 'Pikachu', ability: 'Static', moves: ['Growl'], level: 5 },
      { species: 'Murkrow', ability: 'Insomnia', moves: ['Haze'], level: 5 },
      { species: 'Sinistcha', ability: 'Hospitality', moves: ['Protect'] }],
    [{ species: 'Glimmora', ability: 'Toxic Debris', moves: ['Toxic Spikes'] },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Protect', 'Eruption'] }],
  ], ['team 1234', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['switch 3, move 1', 'move 1, move 2'],
    ['switch 3, switch 4', '']], 0);
  for (const item of ['', 'Lum Berry']) {
    const { observed } = play(item);
    const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1722223334' : l);
    const old = dated.slice();
    const at = old.findIndex(l => l.includes('[from] ability: Hospitality'));
    const status = old.indexOf('|-status|p1a: Tyranitar|tox');
    assert(0 < status && status < at);
    assert.equal(old[at].includes(' tox|'), !item);
    const [heal] = old.splice(at, 1);
    old.splice(status, 0, heal.replace(' tox|', '|'));
    assert.deepEqual(inTodaysLines(observed), observed);
    assert.deepEqual(inTodaysLines(dated), dated);
    assert.deepEqual(inTodaysLines(old), dated);
  }
};
