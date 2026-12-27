import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';
import { battleLines } from '../protocol.mjs';
import { closedPlayerView, closedUsageFor } from '../inference/usage.mjs';

export default async ({ played, bench, spare, searchReplay }) => {
  const formatid = 'gen9championsvgc2026regmd', evs = { hp: 32 };
  const attacker = { species: 'Charizard', ability: 'Blaze', evs, moves: ['Heat Wave'] };
  const mate = { species: 'Talonflame', ability: 'Flame Body', evs, moves: ['Swords Dance'] };
  const holder = { species: 'Heatran', ability: 'Flash Fire', evs, moves: ['Iron Defense'] };
  const foe = { species: 'Garchomp', ability: 'Rough Skin', evs, moves: ['Swords Dance'] };
  const both = ['move 1, move 1', 'move 1, move 1'];
  const play = (id, choices) => played(id, [[attacker, mate, ...bench.slice(0, 1), spare, ...bench.slice(2)], [foe, holder, ...bench]],
    ['team 1234', 'team 1234'], choices, 0);
  const { observed } = play(formatid, [both, both]);
  const old = observed.map(l => l.startsWith('|t:|') ? '|t:|1796244386' : l);
  const silent = old.filter(l => !l.startsWith('|-start|p2b: Heatran|ability: Flash Fire'));
  assert.equal(old.length, silent.length + 1);
  assert.equal(formatWhenPlayed(formatid, old), formatid);
  const recent = silent.map(l => l.startsWith('|t:|') ? '|t:|1796500000' : l);
  assert.equal(formatWhenPlayed(formatid, recent), formatid);
  for (const choices of [[both], [both, both]]) {
    const wanted = choices.length === 1 ? silent.slice(0, silent.indexOf('|turn|2') + 1) : silent;
    const then = formatWhenPlayed(formatid, wanted);
    assert.notEqual(then, formatid);
    assert(closedPlayerView(then, 1));
    assert.deepEqual(closedUsageFor(then, '2026-12-02'), { ...closedUsageFor(formatid, '2026-12-02'), battleFormat: then });
    const game = play(then, choices);
    assert.deepEqual(battleLines(game.observed), battleLines(wanted));
    const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 12 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
