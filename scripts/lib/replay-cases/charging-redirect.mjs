import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';
import { battleLines } from '../protocol.mjs';
import { battles } from './redirected-release.mjs';

export default async ({ played, searchReplay }) => {
  const { formatid, teams, lead, choices } = battles[0];
  const play = format => played(format, teams, lead, choices, 0);
  const now = battleLines(play(formatid).observed);
  const activation = '|-activate|p2a: Pikachu|ability: Lightning Rod';
  assert.equal(now.filter(line => line === activation).length, 2);
  const old = now.toSpliced(now.indexOf(activation), 1);
  const then = formatWhenPlayed('gen9doublesou', ['|t:|1720000000', ...old]);
  assert(then.includes('silentchargemod'));
  assert(!formatWhenPlayed('gen9doublesou', ['|t:|1798256081', ...old]).includes('silentchargemod'));
  assert(!formatWhenPlayed('gen9doublesou', ['|t:|1720000000', ...now]).includes('silentchargemod'));
  // The same move with no wait announced the redirection even then.
  const instant = structuredClone(teams);
  instant[0][0].item = 'Power Herb';
  const first = format => battleLines(played(format, instant, lead, choices.slice(0, 1), 0).observed);
  assert(first(then).includes(activation));
  assert.deepEqual(first(then), first(formatid));
  const game = play(then);
  assert.deepEqual(battleLines(game.observed), old);
  const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
