/** Replay regressions run separately so loading another mod cannot disturb
 * the oracle's audit of the VGC simulator. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { replayFormat, replayFormatId } from './formats.mjs';
import { searchReplay } from './inference/replay-search.mjs';
import { closedPlayerView, closedUsageFor, formatGuesses } from './inference/usage.mjs';
import { alignedTeam, loadSource, setsFromLog, unreplayableChoices } from './replay-source.mjs';
import { checkedTeam } from './replay-teams.mjs';
import { reconstruct, verifiedReplay } from './reconstruct.mjs';
import { truncateAtTurn } from './truncate.mjs';
import { armLine, parseSpec, snapshot } from './rng-control.mjs';
import { battleLines } from './protocol.mjs';

const require = createRequire(import.meta.url);
const { Battle, BattleStream, Teams, TeamValidator } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const sides = ['p1', 'p2'];

assert(!replayFormat('gen9randombattle'));
assert(!replayFormat('gen9vgc2026regi'));
assert(!replayFormat('gen9championscustomgame'));
assert.equal(replayFormatId('server-gen9championsbssregmd-123-123abcpw'), 'gen9championsbssregmd');

const ou = TeamValidator.get('gen9championsou');
assert(replayFormat(ou.format.id));
assert.equal(ou.ruleTable.maxTeamSize, 6);
assert.equal(ou.ruleTable.pickedTeamSize, null);
assert.equal(ou.ruleTable.evLimit, 66);
assert.equal(ou.ruleTable.adjustLevel, 50);
assert(!closedUsageFor(ou.format.id, '2026-12-19'));
assert.equal(formatGuesses(ou.format.id, '2026-12-19')?.format, ou.format.id);

const bss = loadSource('recordings/showdown/others-closed/gen9championsbssregmd-2731460388.json');
assert.equal(replayFormatId(bss.replayId), bss.formatid);
assert(replayFormat(bss.formatid));
assert(closedPlayerView(bss.formatid, 1));
assert(!closedPlayerView(bss.formatid, 0));
assert(!closedUsageFor(bss.formatid, bss.battleDate));
assert(!formatGuesses(bss.formatid, null));
assert(!formatGuesses(bss.formatid, '2026-11-30'));
assert(formatGuesses(bss.formatid, bss.battleDate)?.sets.Metagross);
const packedTeams = sides.map((side, i) => {
  const read = setsFromLog(bss.lines, side, bss.formatid, { standIn: true });
  assert.equal(read.sets.length, 6);
  const team = checkedTeam(bss.formatid, read.sets.map(set => ({
    ...set, nature: 'Serious', evs: { hp: 32, spe: 32, def: 2 },
  })), side);
  const mine = alignedTeam(bss, Teams.pack([...team].reverse()), i);
  assert.deepEqual(Teams.unpack(mine).map(set => set.species), team.map(set => set.species));
  return mine;
});
const battle = new Battle({
  formatid: bss.formatid, seed: '1,2,3,4',
  p1: { name: bss.players[0], team: packedTeams[0] },
  p2: { name: bss.players[1], team: packedTeams[1] },
});
battle.makeChoices('team 514', 'team 625');
assert.equal(battle.p1.active.length, 1);
assert.equal(battle.p1.pokemon.length, 3);
battle.makeChoices('move 1 mega', 'move 1');
assert(battle.p2.activeRequest.forceSwitch);
battle.makeChoices('', 'switch 2');
assert.equal(battle.turn, 2);
assert.deepEqual(unreplayableChoices(battle.inputLog, battle.dex, bss.formatid), []);
const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
battle.destroy();
const built = await reconstruct({
  formatid: bss.formatid, playerNames: bss.players, packedTeams, observed, channel: 0, threads: 1,
});
assert(built.report.complete, JSON.stringify(built.report.diffs));
assert.deepEqual(verifiedReplay(observed, observed), { match: true, opening: 2 });
assert.deepEqual(verifiedReplay([...observed, '|move|additional'], observed), { match: false, opening: 2 });
assert.deepEqual(verifiedReplay(['|switch|earlier', ...observed], observed), { match: false, opening: 0 });
const prefix = await truncateAtTurn(built.inputLog, 2, { reseed: '2,3,4,5' });
assert(prefix.awaitingChoice && prefix.turn === 2);
const stream = new BattleStream({ keepAlive: true });
await stream.write(prefix.inputLog.trim());
const live = stream.battle;
assert.deepEqual(battleLines(extractChannelMessages(live.log.join('\n'), [0])[0]), battleLines(observed));
await stream.write([armLine(parseSpec('crit any')), '>p1 move 2', '>p2 move 1'].join('\n'));
assert(live.turn > 2 || live.sides.some(side => side.activeRequest?.forceSwitch));
assert(live.getDebugLog().includes('|-crit|'));
assert(snapshot(live).draws > 0);
stream.destroy();
console.log('PASS: BSS team import, preview, singles targets, pivot, turn cut and controlled continuation.');

// Public replay, no fixture teams, seed or choices. A fresh stream has
// to agree with the replay at the requested turn and at the end.
const hidden = await searchReplay({
  formatid: bss.formatid, sets: sides.map(side => setsFromLog(bss.lines, side, bss.formatid, { standIn: true }).sets),
  known: [false, false], playerNames: bss.players, observed: bss.lines, channel: 0, battleDate: bss.battleDate,
});
assert(hidden.built.report.complete, JSON.stringify(hidden.built.report.diffs));
const replay = new BattleStream({ keepAlive: true });
for (const line of hidden.built.inputLog) await replay.write(line);
assert.equal(replay.battle.turn, 5);
for (const side of replay.battle.sides) checkedTeam(bss.formatid, side.team, side.id);
const afterStart = lines => battleLines(lines).slice(battleLines(lines).indexOf('|start'));
assert.deepEqual(afterStart(extractChannelMessages(replay.battle.log.join('\n'), [0])[0]), afterStart(bss.lines));
replay.destroy();
console.log('PASS: both hidden BSS teams replay all five turns in a fresh simulator.');
