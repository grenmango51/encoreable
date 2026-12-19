/** Replay regressions run separately so loading another mod cannot disturb
 * the oracle's audit of the VGC simulator.
 * node scripts/lib/check-formats.mjs [--players] [--format=<id>]
 * --players also infers both exact player views of each witness. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import examples from '../fixtures/replay-examples.js';
import { inferSpreads, inferenceRecord } from './inference/infer.mjs';
import { REPLAY_FORMATS, replayFormat, replayFormatId } from './formats.mjs';
import { searchReplay } from './inference/replay-search.mjs';
import { closedPlayerView, closedUsageFor, formatAbilities, formatGuesses, requiredItems } from './inference/usage.mjs';
import { alignedTeam, loadSource, setsFromLog, unreplayableChoices } from './replay-source.mjs';
import { checkedTeam, hpGuess, replayMovePool } from './replay-teams.mjs';
import { reconstruct, verifiedReplay } from './reconstruct.mjs';
import { truncateAtTurn } from './truncate.mjs';
import { armLine, parseSpec, snapshot } from './rng-control.mjs';
import { battleLines } from './protocol.mjs';

const require = createRequire(import.meta.url);
const { Battle, BattleStream, Teams, TeamValidator, toID } = require('pokemon-showdown');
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

const doubles = TeamValidator.get('gen9championsdoublesou');
assert.equal(doubles.format.gameType, 'doubles');
assert.equal(doubles.ruleTable.pickedTeamSize, null);
assert.equal(doubles.ruleTable.minTeamSize, 6);
assert(!closedUsageFor(doubles.format.id, '2026-12-19'));
assert.deepEqual(formatAbilities(doubles, { species: 'Garchomp' }), ['Rough Skin']);

const national = TeamValidator.get('gen9championsnationaldex');
assert(national.ruleTable.has('levelclausemod'));
assert(national.ruleTable.has('natdexmod'));
assert(!national.ruleTable.has('itemclause'));
assert(replayMovePool(national.dex, national.format.id, 'togetic').size);
assert(requiredItems(national, 'Genesect-Chill').has('Chill Drive'));
const stats = new Battle({ formatid: national.format.id });
const planted = { species: 'Togetic', nature: 'Calm', level: 100, evs: { hp: 17 } };
const max = stats.statModify(stats.dex.species.get(planted.species).baseStats, planted, 'hp');
assert.equal(hpGuess(stats, planted, max), planted.evs.hp);
stats.destroy();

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

// Public replays, no fixture teams, seed or choices. A fresh stream has
// to agree on the original channel at the requested turn and at the end.
async function checkReplay(example) {
  const { id, turn, active, brought } = example;
  const src = loadSource(`recordings/showdown/others-closed/${id}.json`);
  const { lines, formatid, players, battleDate } = src;
  assert.equal(replayFormatId(id), formatid);
  assert(replayFormat(formatid));
  const read = (log, channel) => sides.map(side => setsFromLog(log, side, formatid, { standIn: true, channel }).sets);
  const options = {
    formatid, sets: read(lines, 0), playerNames: players, known: [false, false], observed: lines, channel: 0, battleDate,
    threads: 1, sampleSeed: 1,
  };
  const hidden = await searchReplay(options);
  const { built } = hidden;
  assert(built.report.complete, `${id} ${JSON.stringify(built.report.diffs)}`);
  const replay = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of replay) void chunk; })();
  try {
    for (const line of built.inputLog) await replay.write(line);
    const views = extractChannelMessages(replay.battle.log.join('\n'), [0, 1, 2]);
    assert.deepEqual(verifiedReplay(lines, views[0]), { match: true, opening: replay.battle.turn });
    const cut = await truncateAtTurn(built.inputLog, turn);
    assert(cut.awaitingChoice && !cut.errors.length && cut.turn === turn, id);
    const truth = replay.battle.sides.map((side, i) => {
      assert.equal(side.active.length, active);
      assert.equal(side.pokemon.length, Array.isArray(brought) ? brought[i] : brought);
      const team = Teams.unpack(Teams.pack(side.team));
      checkedTeam(formatid, team, side.id);
      const mine = alignedTeam(src, Teams.pack([...team].reverse()), i);
      assert.deepEqual(Teams.unpack(mine).slice(0, 1).map(s => s.species), [team[0].species]);
      return team;
    });
    console.log(`PASS: ${id} reconstructed with both teams hidden, ${replay.battle.turn} turns, legal teams, turn ${turn} cut.`);
    if (process.argv.includes('--players')) {
      for (const channel of [1, 2]) {
        const observed = views[channel];
        const sets = read(observed, channel);
        const known = [channel === 1, channel === 2];
        sets[channel - 1] = truth[channel - 1];
        const inputs = { ...options, observed, sets, known, channel };
        const result = await inferSpreads(inputs);
        const saved = inferenceRecord(result, [sides[2 - channel]], null, inputs);
        for (const p of result.pokemon) {
          if (p.known) continue;
          const i = Number(p.id.split(':')[1]);
          const planted = truth[2 - channel][i];
          const stored = saved.pokemon.find(o => o.id === p.id);
          assert(p.contains(planted.evs, planted.nature, planted.ivs), `${id} p${channel} lost ${p.id}'s spread`);
          for (const [field, values] of [['item', stored.items], ['ability', stored.abilities]]) {
            if (values) assert(values.map(toID).includes(toID(planted[field])), `${id} p${channel} lost ${p.id}'s ${field}`);
          }
        }
        console.log(`PASS: ${id} as p${channel}, planted sets retained (${result.complete ? 'full' : 'partial'} replay).`);
      }
    }
  } finally { replay.destroy(); await drain; }
}
const selection = process.argv.find(a => a.startsWith('--format='))?.split('=')[1];
assert.deepEqual(new Set(examples.map(({ id }) => replayFormatId(id))), new Set(Object.keys(REPLAY_FORMATS)));
const chosen = examples.filter(e => !selection || replayFormatId(e.id) === selection);
assert(chosen.length, 'no example matched the selected format');
for (const example of chosen) await checkReplay(example);
// Champions National Dex permits a smaller roster on either side. Both
// leads Mega Evolve, and the five hits include a critical hit.
if (!selection || selection === national.format.id) {
  await checkReplay({ id: 'gen9championsnationaldex-2731521587', turn: 2, active: 1, brought: [1, 6] });
}
