import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played, bench, spare }) => {
  const formatid = 'gen9championsvgc2026regmd', evs = { hp: 32 };
  const attacker = { species: 'Charizard', ability: 'Blaze', evs, moves: ['Heat Wave'] };
  const mate = { species: 'Talonflame', ability: 'Flame Body', evs, moves: ['Swords Dance'] };
  const holder = { species: 'Heatran', ability: 'Flash Fire', evs, moves: ['Iron Defense'] };
  const foe = { species: 'Garchomp', ability: 'Rough Skin', evs, moves: ['Swords Dance'] };
  const both = ['move 1, move 1', 'move 1, move 1'];
  const { observed } = played(formatid, [[attacker, mate, ...bench.slice(0, 1), spare, ...bench.slice(2)], [foe, holder, ...bench]],
    ['team 1234', 'team 1234'], [both, both], 0);
  const old = observed.map(l => l.startsWith('|t:|') ? '|t:|1796244386' : l);
  const silent = old.filter(l => !l.startsWith('|-start|p2b: Heatran|ability: Flash Fire'));
  assert.equal(old.length, silent.length + 1);
  assert.deepEqual(inTodaysLines(silent), old);
  assert.deepEqual(inTodaysLines(old), old);
  // Neither a silent first attack on its own nor two possible starts
  // prove a place for the announcement.
  const once = silent.slice(0, silent.indexOf('|turn|2'));
  assert.deepEqual(inTodaysLines(once), once);
  const twice = silent.toSpliced(once.length, 0, ...once.slice(once.indexOf('|turn|1')));
  assert.deepEqual(inTodaysLines(twice), twice);
  const again = silent.toSpliced(once.length, 0, silent.find(l => l.startsWith('|switch|p2b: ')));
  assert.deepEqual(inTodaysLines(again), again);
  const recent = silent.map(l => l.startsWith('|t:|') ? '|t:|1796500000' : l);
  assert.deepEqual(inTodaysLines(recent), recent);
};
