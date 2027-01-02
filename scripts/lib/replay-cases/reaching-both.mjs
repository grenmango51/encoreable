// Whom a spread move reached is told in one line. Where the ability a trial gave the one that came in has to go and the
// dice have to miss both of them, either die alone leaves another line than the replay has, but one nearer to it.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { playFuzz } from '../fuzz.mjs';
import { battleLines } from '../protocol.mjs';
import { plantOf, plantRecipe } from '../replay-plants.mjs';

const require = createRequire(import.meta.url), { Battle } = require('pokemon-showdown'), { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

export default async ({ readOff, searchReplay }) => {
  const formatid = 'gen9championsdoublesou', id = `fuzz:${formatid}:dev:3935`, { inputLog } = await playFuzz(plantRecipe({ formatid, n: id, varied: true, cap: plantOf(id).cap }));
  const battle = new Battle(JSON.parse(inputLog[0].slice('>start '.length))), playerNames = [];
  for (const line of inputLog) {
    const [, side, rest] = /^>(p[12]|player) (.*)$/.exec(line) || [];
    if (side !== 'player') { if (side) battle.choose(side, rest); continue; }
    const options = JSON.parse(rest.slice(3));
    battle.setPlayer(rest.slice(0, 2), options);
    playerNames.push(options.name);
  }
  const all = battleLines(extractChannelMessages(battle.log.join('\n'), [0])[0]), observed = all.slice(0, all.indexOf('|turn|4') + 1);
  const game = { formatid, known: [false, false], playerNames, observed, channel: 0, battleDate: '2026-12-10', sampleSeed: 7, threads: 1 };
  const { built, work } = await searchReplay({ ...game, sets: readOff(game), maxTrials: 4 });
  assert(built.report.complete, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
};
