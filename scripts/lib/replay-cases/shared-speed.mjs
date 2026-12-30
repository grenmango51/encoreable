import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { orderedSpeeds } from '../inference/replay-search.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default () => {
  const team = (name, species, ability) => ({ name, team: Teams.pack([{ species, ability, moves: ['Protect'] }]) });
  const battle = new Battle({ formatid: 'gen9ou', seed: '1,2,3,4',
    p1: team('A', 'Sneasler', 'Poison Touch'), p2: team('B', 'Scovillain', 'Moody') });
  battle.makeChoices('team 1', 'team 1');
  const first = battle.p1.active[0], second = battle.p2.active[0];
  second.boosts.spe = 2;
  const speeds = (p, start, n) => Array.from({ length: n }, (_, i) => {
    p.storedStats.spe = start + i;
    return { value: start + i, speed: p.getActionSpeed() };
  });
  const a = speeds(first, 284, 11), b = speeds(second, 142, 6);
  battle.destroy();
  const x = a.map(v => v.speed), y = b.map(v => v.speed);
  const pairs = [{ first, second, tables: [x, y] }, { first: second, second: first, tables: [y, x] }];
  // Their effects interleave, so the two have to tie. Some of
  // the first holder's Speeds fall in gaps in the second table.
  assert(x.some(speed => y.includes(speed)) && x.some(speed => !y.includes(speed)));
  for (const one of a) for (const two of b) {
    const known = new Map([[first, { now: one.value, speeds: a }], [second, { now: two.value, speeds: b }]]);
    const fit = orderedSpeeds(pairs, known, true);
    assert(fit && fit.get(first).speed === fit.get(second).speed);
    if (!y.includes(one.speed)) assert(!orderedSpeeds(pairs, known, true, first));
  }
};
