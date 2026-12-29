import assert from 'node:assert/strict';
import { inTodaysLines, oldDamageTurn } from '../older-logs.mjs';

export default async ({ played }) => {
  const { observed } = played('gen9ou@@@+move:shedtail', [
    [{ species: 'Cyclizar', ability: 'Regenerator', evs: { hp: 252, spe: 252 }, moves: ['Shed Tail'] },
      { species: 'Magikarp', ability: 'Swift Swim', moves: ['Splash'] }],
    [{ species: 'Slowking', ability: 'Regenerator', moves: ['Slack Off'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', '']], 0);
  // A rounded hit can still match on a different maximum.
  assert(observed.includes('|-damage|p1a: Cyclizar|50/100'));
  const old = observed.map(l => l.replace('|Substitute|[from] move: Shed Tail', '|Substitute'));
  const dated = time => inTodaysLines(['|t:|' + Date.parse(time) / 1000, ...old]);
  assert.equal(oldDamageTurn(dated('2022-12-16T03:46:27Z')), 1);
  assert.equal(oldDamageTurn(dated('2022-12-16T03:46:28Z')), Infinity);
  assert.equal(oldDamageTurn(observed), Infinity);
};
