/** Replay regressions run separately so loading another mod cannot disturb
 * the oracle's audit of the VGC simulator.
 * node scripts/lib/check-formats.mjs [--players] [--format=<id>] [--share=<i>/<n>]
 * --players also infers both exact player views of each witness.
 * --share runs the i-th of n shares of the checks that stand on their own, for processes side by side.
 * What later checks build on runs in every share. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { auditOutcomes } from './replay-metrics.mjs';
import { decode, readAudit, unitRows } from './replay-batches.mjs';
import { collectHistory, collectPanel, corpusRows, gzipRows, hash, historyBlocks, historyStatus, readRows, replayIndex, splitPanel } from './replay-corpus.mjs';
import { createRequire } from 'node:module';
import examples from '../fixtures/replay-examples.js';
import { inferSpreads, inferenceRecord, searchReadings } from './inference/infer.mjs';
import { evidencePass } from './inference/evidence.mjs';
import { containsSpread, freshKnowledge, fullEvs, intersectKnowledge } from './inference/knowledge.mjs';
import { REPLAY_FORMATS, expandedFormat, replayFormat, replayFormatId } from './formats.mjs';
import { fixture, gradeReplay, playInput, sourceGame } from './replay-grade.mjs';
import { PLANT_DATE, plantOf, plantRecipe } from './replay-plants.mjs';
import { playFuzz } from './fuzz.mjs';
import { clearCensus, takeCensus } from './inference/census.mjs';
import { heldSpread, itemTimes, itemWeights, learnShares, orderedSpeeds, searchReplay, speedsOf, splitOff, statHints, typedSpread, unshownBy } from './inference/replay-search.mjs';
import { acceptsEVs, evKnowledge, evProposals, evReach, evSeeds, evSummary, evValues, moveEV } from './inference/evs.mjs';
import { closedPlayerView, closedUsageFor, formatAbilities, formatGuesses, requiredItems } from './inference/usage.mjs';
import { alignedTeam, channelOf, chosenMovesMissing, crossCheckLog, formatFromTier, formatWhenPlayed, loadSource, maxHpFromLog, replaySource, setsFromLog, settledEntrances, teamEvidence, teamsForSides, unreplayableChoices } from './replay-source.mjs';
import { inTodaysLines } from './older-logs.mjs';
import { played, readOff, runCases } from './replay-cases.mjs';
import { fitHits, fittingRolls, readHits, rollsFor } from './inference/hit-fit.mjs';
import { checkedTeam, guessTeam, happinessFor, hpAt, hpGuess, ivsLeftOpen, legalIvs, replayMovePool, trainingFor, variantsByHits, zMoveOptions } from './replay-teams.mjs';
import { opensMoveAct, partyMatchesDisguises, reconstruct, splitTurns, suppliedHpProblems, verifiedReplay } from './reconstruct.mjs';
import { truncateAtTurn } from './truncate.mjs';
import { armLine, atLine, parseSpec, snapshot } from './rng-control.mjs';
import { battleLines, beatUpOff } from './protocol.mjs';

const require = createRequire(import.meta.url);
const { Battle, BattleStream, Dex, Teams, TeamValidator, toID } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const sides = ['p1', 'p2'];
const [share, shares] = (process.argv.find(a => a.startsWith('--share='))?.slice(8) || '1/1').split('/').map(Number);
assert(share >= 1 && share <= shares, 'no such share');
let turnsTaken = 0;
const mine = () => turnsTaken++ % shares === share - 1;

// A failed reading can lose a true set. Neither a missing reading nor
// a rejected start says anything about what the solver would retain.
if (mine()) {
  const ok = {
    kind: 'planted', result: 'PASS', battle: 'first', outside: [], removed: [], misread: [],
    stats: { seen: 1, narrower: 1, bits: 3 },
  };
  const rows = [
    ok, { ...ok, channel: 2 },
    { ...ok, battle: 'second', stats: { seen: 2, narrower: 0, bits: 0 } },
    { ...ok, result: 'REMOVED', removed: ['nature'] },
    { ...ok, result: 'INCOMPLETE', outside: ['item'], removedOutside: ['spread'] },
    { ...ok, result: 'CRASH', error: 'command exited with 124' }, { kind: 'planted', result: 'NO_START' },
    { kind: 'planted', result: 'MISSING' }, { kind: 'planted', result: 'EXCLUDED' },
  ];
  const sample = auditOutcomes(rows);
  assert.deepEqual([sample.pending, sample.finished, sample.failed], [1, 7, 4]);
  assert.equal(sample.timeouts, 1);
  assert.equal(auditOutcomes(['timeout after 1800s stderr', 'exit 124', 'exit 1240', 'unrelated timeout']
    .map(error => ({ result: 'CRASH', error }))).timeouts, 2);
  assert.equal(sample.wilson95[0], 0.42857);
  const { assessed, eligible, retained, outside, retainedOutside } = sample.truth;
  assert.deepEqual([assessed, eligible, retained, outside, retainedOutside], [5, 4, 3, 1, 0]);
  assert.deepEqual(sample.truth.passNarrowing, {
    games: 2, seen: 4, narrower: 2, fraction: { mean: 0.5, se: 0.5 }, bits: { mean: 1.5, se: 1.5 },
  });
  const spectator = auditOutcomes([{ ...ok, kind: 'public' }]);
  assert.equal(spectator.truth, undefined);
  assert.equal(spectator.passNarrowing.fraction.se, null);
  assert.equal(auditOutcomes([]).wilson95, null);
  console.log('PASS: replay reports separate pending, failed, independently known and successfully narrowed cases.');
}


// Public samples persist the ordering and do not refetch a completed
// batch, even when extending from a non-multiple of the batch size.
if (mine()) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'encoreable-panel-'));
  try {
    let calls = 0;
    const ids = [], sample = limit => collectPanel({
      out, limit, formats: ['gen9championsbssregmd'], days: 2, windows: 1, until: '2026-12-01',
      search: async (format, before) => {
        calls++;
        return [...Array.from({ length: 10 }, (_, i) => ({ id: format + '-' + (before - i), uploadtime: before - 1 })),
          { id: format + '-1', password: 'private', uploadtime: before - 1 }];
      },
      download: async id => { ids.push(id); return ids.length === 2 ? null : { id, log: '|start' }; },
      log() {},
    });
    await sample(5);
    await sample(5);
    assert.equal(ids.length, 5);
    await sample(24);
    assert.equal(calls, 2);
    assert.equal(ids.length, 20);
    assert.equal(new Set(ids).size, 20);
    assert(!ids.some(id => id.endsWith('-1')));
    const dir = path.join(out, 'panel-2026-12-01-2d-1w', 'gen9championsbssregmd');
    const first = readRows(path.join(dir, '00000000.jsonl.gz'));
    assert.equal(first[1].unavailable, 'not found');
    assert.notEqual(first[0].uploadtime, first[1].uploadtime);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'index.json'))).privateRows, 2);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
}
if (mine()) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'encoreable-cursor-'));
  try {
    const format = 'gen9championsbssregmd', until = '2026-12-01';
    const end = Date.parse(until + 'T00:00:00Z') / 1000;
    const pool = [1, 4, 5, 5, 7, 11, 12, 12, 12, 13, 86401].map((age, i) =>
      ({ id: format + '-' + (i + 1), uploadtime: end - age, private: i === 4 }));
    const ids = [], requests = [];
    const sample = fill => collectPanel({
      out, limit: 32, formats: [format], days: 1, windows: 1, until, fill,
      search: async (_, before) => {
        requests.push(before);
        return pool.filter(row => row.uploadtime < before).slice(0, 3);
      },
      download: async id => { ids.push(id); return { id, log: '|start' }; },
      log() {},
    });
    await sample();
    const first = ids.slice();
    assert.equal(first.length, 3);
    await sample([format]);
    assert.deepEqual(ids.slice(0, 3), first);
    assert.deepEqual(ids.slice().sort(), pool.slice(0, -1).filter(r => !r.private).map(r => r.id).sort());
    assert.equal(requests.length, new Set(requests).size);
    const dir = path.join(out, 'panel-2026-12-01-1d-1w', format);
    const extra = JSON.parse(fs.readFileSync(path.join(dir, 'supplement.json')));
    assert(extra.boundaries.some(b => b.oldest === end - 12));
    const total = requests.length;
    await sample([format]);
    await sample();
    assert.equal(requests.length, total);
    assert.equal(ids.length, 9);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
  console.log('PASS: replay sample resumption, tied cursors, withheld links, unavailable entries and day balance.');
}

if (mine()) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'encoreable-history-'));
  try {
    const format = 'gen9championsvgc2026regmd', until = '2026-12-01', end = Date.parse(until) / 1000;
    const pool = Array.from({ length: 166 }, (_, i) => ({
      id: format + '-' + (1000 + i), uploadtime: end - (i < 52 ? 1 : i < 104 ? 100 : i * 86400),
      ...(i === 114 ? { password: 'withheld' } : i === 115 ? { private: true } : {}),
    }));
    // At 51 uploads with the exact same time the server cannot show
    // whether more exist. Hide one additional id in a prior saved cache.
    const dir = path.join(out, 'prior');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, pool[51].id + '.json'), JSON.stringify({ ...pool[51], log: '|turn|1' }));
    const requested = [], cursors = [], singles = [];
    const recover = pool[112].id, lost = pool[113];
    let fail = true;
    const read = cutoff => collectHistory({
      out, formats: [format], until: cutoff, sources: [dir], log() {},
      search: async (_, before) => {
        cursors.push(before);
        return pool.filter(r => r.uploadtime < before).slice(0, 51);
      },
      batch: async ids => {
        assert(ids.length <= 51);
        if (fail && requested.length) { fail = false; throw new Error('test interruption'); }
        requested.push(...ids);
        return ids.filter(id => id !== lost.id && id !== recover).reverse().map(id => ({ id, log: '|turn|1\n|win|' + id }));
      },
      download: async id => {
        singles.push(id);
        return id === recover ? { id, log: '|turn|1\n|win|' + id } : null;
      },
    });
    await assert.rejects(read(until), /test interruption/);
    assert.equal(historyStatus(out, format).unique, 52);
    await read(until);
    const reached = historyStatus(out, format);
    assert.deepEqual(reached.saturatedSeconds, [end - 1, end - 100]);
    assert.equal(reached.unique, 163);
    assert.equal(reached.unavailable, 1);
    assert.deepEqual(singles, [recover, lost.id]);
    assert.equal(reached.windows[0].reason, 'empty');
    assert.equal(reached.privateRows, 2);
    assert(!requested.includes(pool[51].id) && !requested.includes(pool[114].id) && !requested.includes(pool[115].id));
    const queries = cursors.length;
    await read(until);
    assert.equal(cursors.length, queries);
    pool.unshift({ id: format + '-999', uploadtime: end + 1 });
    await read('2026-12-01T00:00:02Z');
    assert.equal(cursors.length, queries + 1);
    assert.equal(requested.length, new Set(requested).size);
    const rows = [...corpusRows(out, format)];
    assert.equal(rows.length, 164);
    assert.equal(rows.filter(r => r.excluded === 'not found').length, 1);
    for (const { id, file, span, index } of rows) assert.equal(readRows(file, span)[index].id, id);
    assert.equal(historyStatus(out, format).windows.at(-1).reason, 'overlap');
    const pending = (...extra) => {
      const { stdout, stderr, status } = spawnSync(process.execPath, [
        'scripts/lib/check-replays.mjs', '--coverage', '--dir', out, '--format', format, '--units', ...extra,
      ], { encoding: 'utf8' });
      assert.equal(status, 0, stderr);
      return { commands: stdout.trim().split('\n').filter(Boolean), summary: JSON.parse(stderr) };
    };
    const { commands } = pending();
    assert.equal(commands.length, rows.length - 1);
    const cases = commands.map((command, i) => ({ command, unit: i + 1 }));
    const first = JSON.parse(Buffer.from(commands[0].split(' ').at(-1), 'base64url'));
    fs.writeFileSync(path.join(out, 'spec.json'), JSON.stringify({ cases, commit: 'abc1234' }));
    fs.writeFileSync(path.join(out, 'records.jsonl'), JSON.stringify({
      unit: 1, records: [{ ...first, complete: false, result: 'INCOMPLETE', stats: { seen: 1 },
        cpu: 1.25, seconds: 1.375, events: 37, rebuildEvents: 29 }],
    }) + '\n{"unit":');
    const active = pending('--runs', out);
    assert.equal(active.commands.length, 0);
    const audit = pending('--runs', out, '--audit', '2');
    assert.equal(audit.commands.length, commands.length);
    const alternative = decode(audit.commands[0].split(' ').at(-1));
    assert.equal(alternative.audit, 2);
    const sample = path.join(out, 'audit');
    fs.mkdirSync(sample);
    fs.writeFileSync(path.join(sample, 'spec.json'), JSON.stringify({
      cases: [{ command: audit.commands[0], unit: 1 }], commit: 'abc1234',
    }));
    fs.writeFileSync(path.join(sample, 'records.jsonl'), JSON.stringify({
      unit: 1, records: [{ ...alternative, complete: true, result: 'REMOVED', stats: { seen: 1 },
        witnessAlternatives: { bad: [{ slot: 'p1:0' }] } }],
    }) + '\n');
    const tested = pending('--runs', sample, '--audit', '2').summary.channels[0];
    assert.deepEqual([tested.full, tested.failed, tested.removed], [0, 1, 1]);
    assert.deepEqual(pending('--runs', sample).commands, commands);
    assert.equal(active.summary.channels[0].queued, commands.length - 1);
    assert.equal(active.summary.channels[0].partial, 1);
    assert.equal(active.summary.channels[0].full, 0);
    const intake = active.summary.channels[0];
    assert.deepEqual([intake.finished, intake.graded, intake.failed, intake.timed, intake.profiled], [1, 1, 1, 1, 1]);
    assert.deepEqual([intake.cpu, intake.seconds, intake.profiledEvents, intake.rebuildEvents], [1.25, 1.375, 37, 29]);
    fs.writeFileSync(path.join(out, 'cancel'), '');
    assert.deepEqual(pending('--runs', out).commands, commands.slice(1));
    fs.writeFileSync(path.join(dir, '00000000.jsonl.gz'), gzipRows([{ ...lost, log: '|turn|1\n|win|Recovered' }]));
    await read('2026-12-01T00:00:02Z');
    assert.equal(historyStatus(out, format).unavailable, 0);
    assert.equal([...corpusRows(out, format)].length, rows.length);
    const all = pending().commands;
    assert.equal(all.length, rows.length);
    // The full grade must credit each case, even after a preemption.
    // Compare with single commands and exercise an unfinished JSONL tail.
    const stage = path.join(out, 'packed');
    const packed = pending('--pack', '2', '--stage', stage);
    assert(packed.commands.length < rows.length);
    const command = packed.commands[1];
    const token = command.split(' ').at(-1);
    const batch = decode(token);
    const entries = readRows(batch.manifest, batch.span);
    assert.deepEqual(entries, all.slice(1, 3).map(c => decode(c.split(' ').at(-1))));
    const packedOutput = path.join(stage, 'results');
    const execute = () => spawnSync(process.execPath, ['scripts/lib/check-replays.mjs', '--batch', token], {
      encoding: 'utf8', env: { ...process.env, ENCOREABLE_OUT: packedOutput },
    });
    const executed = execute();
    assert.equal(executed.status, 0, executed.stderr);
    const bundle = JSON.parse(fs.readFileSync(packedOutput));
    const { commit } = bundle;
    const record = { unit: 2, records: [bundle] };
    const results = unitRows(command, commit, record);
    assert.deepEqual(results.map(r => r.id), entries.map(r => r.id));
    assert(results.every(r => !r.complete && r.result !== 'PASS' && r.result !== 'MISSING'));
    assert.throws(() => unitRows(command, commit, { records: [{ ...bundle, key: 'wrong' }] }), /wrong history batch/);
    const packedCases = packed.commands.map((command, i) => ({ unit: i + 1, command }));
    fs.writeFileSync(path.join(stage, 'spec.json'), JSON.stringify({ cases: packedCases, commit }));
    const partial = path.join(stage, commit, bundle.key + '.progress');
    fs.writeFileSync(partial, gzipRows(results.slice(0, 1)));
    const interrupted = pending('--runs', stage).summary.channels[0];
    assert.equal(interrupted.finished, 1);
    assert.equal(interrupted.graded, Number(!!results[0].stats));
    assert.equal(interrupted.queued, rows.length - 1);
    fs.writeFileSync(partial, gzipRows([results[1]]));
    assert.throws(() => readAudit(stage), /changed id/);
    fs.writeFileSync(partial, gzipRows(results));
    const resumed = execute();
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.deepEqual(fs.readFileSync(packedOutput, 'utf8').trim().split('\n').map(l => JSON.parse(l)), [bundle, bundle]);
    fs.writeFileSync(path.join(stage, 'records.jsonl'), JSON.stringify(record) + '\n{"unit":');
    const credited = pending('--runs', stage).summary.channels[0];
    assert.equal(credited.finished, entries.length);
    assert.equal(credited.graded, results.filter(r => r.stats).length);
    assert.equal(credited.failed, entries.length);
    assert.equal(credited.queued, rows.length - entries.length);
    assert.equal(credited.full, 0);
    assert.deepEqual(readAudit(stage).rows.slice(1, 3), results);
    fs.writeFileSync(path.join(stage, 'cancel'), '');
    assert.deepEqual(pending('--runs', stage).commands, [all[0], ...all.slice(3)]);
    assert.deepEqual(pending('--runs', stage, '--commit', '0000000').commands, all);
    fs.writeFileSync(path.join(out, 'records.jsonl'), JSON.stringify({
      unit: 2, records: [{ ...entries[0], result: 'PASS', complete: true }],
    }) + '\n');
    const combined = pending('--runs', out + ',' + stage).summary.channels[0];
    assert.equal(combined.earlierGrades, 1);
    assert.equal(combined.finished, 2);
    assert.equal(combined.graded, results.filter(r => r.stats).length);
    assert.equal(combined.lost, 1);
    // Early failures count against coverage even without a range grade.
    const conflicts = [
      { line: '|poke|p1|Spectrier|', species: 'Spectrier', reason: 'banned species' },
      { line: '|move|p2a: T|Yawn|p1a: S', move: 'Yawn', reason: 'banned move' },
    ];
    fs.writeFileSync(path.join(out, 'records.jsonl'), ['CRASH', 'NO_START', 'INCOMPATIBLE', 'INCOMPATIBLE'].map((result, i) =>
      JSON.stringify(i === 0 ? { unit: 1, error: 'command exited with 124' } :
        { unit: i + 1, records: [{ ...decode(commands[i].split(' ').at(-1)), result, conflict: conflicts[i - 2] }] })).join('\n') + '\n');
    const rejected = pending('--runs', out).summary.channels[0];
    assert.deepEqual([rejected.finished, rejected.failed, rejected.graded, rejected.partial], [4, 4, 0, 0]);
    assert.deepEqual(rejected.conflicts, { abc1234: { species: { Spectrier: 1 }, moves: { Yawn: 1 } } });
    assert.equal(rejected.timeouts, 1);
    assert.equal(rejected.pending, all.length - 4);
    // The compressed first pass shares the same membership, including
    // recovered rows. An unreadable log cannot count as a witness.
    const scan = (...extra) => {
      const { stdout, stderr, status } = spawnSync(process.execPath, [
        'scripts/lib/replay-screen.mjs', '--dir', out, '--format', format, '--units', ...extra,
      ], { encoding: 'utf8' });
      assert.equal(status, 0, stderr);
      return { commands: stdout.trim().split('\n').filter(Boolean), summary: JSON.parse(stderr) };
    };
    const chunks = scan();
    assert.equal(chunks.summary.pending, rows.length);
    assert(chunks.commands.length > 1 && chunks.commands.length < commands.length);
    const queue = path.join(out, 'screen');
    fs.mkdirSync(queue);
    const output = path.join(queue, 'output');
    const unit = chunks.commands[0].split(' ').at(-1);
    const run = spawnSync(process.execPath, ['scripts/lib/replay-screen.mjs', '--unit', unit], {
      encoding: 'utf8', env: { ...process.env, ENCOREABLE_OUT: output },
    });
    assert.equal(run.status, 0, run.stderr);
    fs.writeFileSync(path.join(queue, 'spec.json'), JSON.stringify({
      cases: chunks.commands.map((command, i) => ({ command, unit: i + 1 })), commit: 'abc1234',
    }));
    fs.writeFileSync(path.join(queue, 'records.jsonl'), JSON.stringify({
      unit: 1, records: [JSON.parse(fs.readFileSync(output))],
    }) + '\n{"unit":');
    const progress = scan('--runs', queue);
    assert.equal(progress.summary.witnesses, 0);
    assert.equal(progress.summary.result.UNREADABLE, JSON.parse(Buffer.from(unit, 'base64url')).games);
    assert.equal(progress.summary.queued, rows.length - progress.summary.screened);
    assert.equal(progress.commands.length, 0);
    fs.writeFileSync(path.join(queue, 'cancel'), '');
    assert.deepEqual(scan('--runs', queue).commands, chunks.commands.slice(1));
    // A formerly public id can be withdrawn after queue preparation.
    // Neither a stale worker nor another archive can put it back.
    const withheld = path.join(out, format, 'withheld.txt');
    fs.writeFileSync(withheld, first.id + '\n' + lost.id + '\n');
    await read('2026-12-01T00:00:02Z');
    assert.equal(historyStatus(out, format).withheld, 2);
    assert.equal(historyStatus(out, format).unavailable, 2);
    assert.equal(pending().summary.excluded.withheld, 2);
    assert.equal(pending().commands.length, rows.length - 2);
    assert.throws(() => sourceGame(first), /withheld/);
    assert.equal(scan().summary.pending, rows.length - 2);
    const stale = spawnSync(process.execPath, ['scripts/lib/replay-screen.mjs', '--unit', unit], { encoding: 'utf8' });
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /history member changed/);
    assert.equal(readRows(first.file, first.span)[first.index].id, first.id);
    fs.writeFileSync(withheld, 'bad-id');
    assert.throws(() => historyStatus(out, format), /invalid withheld id/);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
  console.log('PASS: full history resumes, records saturated timestamps, catches up and reads exact batch members.');
}

if (mine()) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'encoreable-import-'));
  try {
    const format = 'gen9ou', dir = path.join(out, 'prior', format);
    const stamp = Date.parse('2026-12-01T00:00:00Z') / 1000;
    const game = n => ({ id: format + '-' + n, uploadtime: stamp + n, log: '|turn|1\n|win|' + n });
    const file = n => path.join(dir, String(n).padStart(8, '0') + '.jsonl.gz');
    const read = until => collectHistory({
      out, formats: [format], until, sources: [path.dirname(dir)], log() {},
      search: async () => [], batch: async () => { throw new Error('an imported log was requested again'); },
    });
    const files = () => [...historyBlocks(out, format)].flatMap(b => (b.imported || []).map(([name]) => name));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file(1), gzipRows([game(1)]));
    fs.writeFileSync(file(2), gzipRows([game(2), game(4)]));
    await read('2026-12-01T00:00:03Z');
    assert.deepEqual(files(), [path.basename(file(1))]);
    assert.equal(historyStatus(out, format).unique, 2);
    await read('2026-12-01T00:00:05Z');
    assert.deepEqual(files(), [path.basename(file(1)), path.basename(file(2))]);
    assert.equal(historyStatus(out, format).unique, 3);
    // Replace a synthetic source, never a saved game. A different
    // version of a previously digested batch can supply another log.
    fs.writeFileSync(file(1), gzipRows([game(1), game(3)]));
    await read('2026-12-01T00:00:05Z');
    assert.deepEqual([...corpusRows(out, format)].map(r => r.id).sort(), [1, 2, 3, 4].map(n => game(n).id));
    const before = historyStatus(out, format);
    await read('2026-12-01T00:00:05Z');
    assert.deepEqual(historyStatus(out, format), before);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
  console.log('PASS: archive restarts distinguish imported, future and changed compressed batches.');
}

if (mine()) {
  const log = '|poke|p1|Talonflame, F|\n|poke|p2|Garchomp, M|\n|turn|1\n|win|A';
  const original = replayIndex({ id: 'gen9championsou-1', log });
  const copy = replayIndex({ id: 'gen9championsou-2', log: '|t:|101\n' + log });
  const rematch = replayIndex({ id: 'gen9championsou-3', log: log.replace('p1', 'p2').replace('p2|G', 'p1|G') });
  assert.equal(original.fold, rematch.fold);
  assert.equal(original.group, rematch.group);
  assert.equal(splitPanel([original, copy, rematch]).filter(r => r.excluded === 'duplicate').length, 1);
  assert.equal(splitPanel([rematch], [original])[0].fold, 'dev');
  const games = JSON.parse(fs.readFileSync('scripts/fixtures/replay-regressions.json'));
  assert.equal(new Set(games.map(game => game.id)).size, 172);
  assert.equal(games.filter(game => !game.complete).length, 52);
  assert(games.every(game => /^[a-f0-9]{64}$/.test(game.sha256)));
  assert(examples.every(ex => games.some(game => game.id === ex.id)));
}

assert(!replayFormat('gen9randombattle'));
assert(!replayFormat('gen9vgc2026regi'));
assert(!replayFormat('gen9championscustomgame'));
assert.equal(replayFormatId('server-gen9championsbssregmd-123-123abcpw'), 'gen9championsbssregmd');
assert.deepEqual([...maxHpFromLog([
  '|switch|p1a: Teammate|Regigigas|205/205',
  '|replace|p1a: Disguised|Zoroark-Hisui',
  '|switch|p1a: Changing|Terapagos|280/280',
  '|detailschange|p1a: Changing|Terapagos-Terastal',
  '|switch|p1a: Changing|Terapagos-Terastal|290/330',
  '|switch|p2a: Public|Talonflame|100/100',
])], [['p1 Disguised', 205], ['p1 Changing', 280]]);

if (mine()) {
  const hp = new Map([['p1 Lead', 205]]);
  const lead = { name: 'Lead', species: 'Regigigas', ability: 'Slow Start', moves: ['Protect'] };
  const mask = { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Protect'] };
  const check = team => suppliedHpProblems('gen9ou', Teams.pack(team), 'p1', hp);
  assert.match(check([lead])[0], /log says max HP 205/);
  assert.deepEqual(check([lead, mask]), []);
  assert.deepEqual(check([lead, { ...mask, ability: 'Pressure', name: 'Lead' }]), []);
}

const ou = TeamValidator.get('gen9championsou');
assert(replayFormat(ou.format.id));
assert.equal(ou.ruleTable.maxTeamSize, 6);
assert.equal(ou.ruleTable.pickedTeamSize, null);
assert.equal(ou.ruleTable.evLimit, 66);
assert.equal(ou.ruleTable.adjustLevel, 50);
assert(!closedUsageFor(ou.format.id, '2026-12-19'));
assert.equal(formatGuesses(ou.format.id, '2026-12-19')?.format, ou.format.id);

// Old CND logs predate two sets of bans. The base form alone does not
// establish an incompatible Mega, nor does a move it cannot have.
if (mine()) {
  const formatid = 'gen9championsnationaldex';
  const read = lines => setsFromLog(lines, 'p1', formatid, { standIn: true }).sets;
  const lead = ['|poke|p1|Starmie|', '|switch|p1a: J|Starmie|100/100'];
  assert.equal(read(lead)[0].species, 'Starmie');
  const mega = '|-mega|p1a: J|Starmie|Starminite';
  assert.throws(() => read([...lead, mega]), e => e.conflict?.line === mega && e.conflict.species === 'Starmie-Mega');
  const preview = '|poke|p1|Pheromosa|';
  assert.throws(() => read([preview]), e => e.conflict?.line === preview && /banned/.test(e.conflict.reason));
  // A move it could not have shows only that the moves were not checked, and no ban.
  assert.throws(() => read([...lead, '|move|p1a: J|Behemoth Bash|p2a: T']), e => e.conflict?.rule === '!obtainablemoves' && !e.conflict.line);
  // A forme that the preview names is judged by itself, whatever the other formes are.
  const mask = '|poke|p1|Ogerpon-Hearthflame, F|', then = (formatid, lines) => setsFromLog(lines, 'p1', formatid, { standIn: true });
  assert.throws(() => then('gen9nationaldex', [mask, '|switch|p1a: O|Ogerpon-Hearthflame, F|100/100', '|move|p1a: O|Ivy Cudgel|p2a: T']), e => e.conflict?.species === 'Ogerpon-Hearthflame' && e.conflict.line === mask);
  // A banned move chosen in a disguise that broke later is that of the one behind it.
  assert.throws(() => then('gen9ou', ['|poke|p1|Zoroark-Hisui, F|', '|poke|p1|Clodsire, F|', '|switch|p1a: Clodsire|Clodsire, F|100/100', '|move|p1a: Clodsire|Tera Blast|p2a: T',
    '|replace|p1a: Zoroark|Zoroark-Hisui, F', '|-end|p1a: Zoroark|Illusion', '|-damage|p1a: Zoroark|50/100']), e => e.conflict?.move === 'Tera Blast');
  console.log('PASS: historical bans require a rejected preview or a recorded evolution.');
}

if (mine()) {
  const formatid = 'gen9nationaldex';
  const lines = ['|poke|p1|Urshifu-*, M|'];
  const { sets, boxes } = setsFromLog(lines, 'p1', formatid, { standIn: true });
  assert.equal(sets[0].species, 'Urshifu-Rapid-Strike');
  assert.equal(boxes[0].maskedForm, 'Urshifu-*');
  assert.equal(boxes[0].species, 'assumed');
  assert.equal(boxes[0].entered, false);
  assert(!boxes[0].shownMoves.length);
  const team = checkedTeam(formatid, [{ ...sets[0], nature: 'Serious', evs: { hp: 1 } }], 'p1');
  assert.deepEqual(crossCheckLog(lines, 'p1', formatid, Teams.pack(team)), []);
  // once it has entered, its forme is as public as on any preview, and so is a ban made since
  assert.throws(() => setsFromLog([...lines, '|switch|p1a: J|Urshifu, M|100/100'], 'p1', formatid, { standIn: true }),
    e => e.conflict?.species === 'Urshifu');
  const crowned = ['|poke|p2|Zamazenta-*|', '|switch|p2a: Z|Zamazenta-Crowned|100/100', '|move|p2a: Z|Behemoth Bash|p1a: J'];
  assert.equal(formatWhenPlayed(formatid, crowned), `${formatid}@@@+pokemon:zamazentacrowned`);
  // A preview says how many of a team could come along where that was a rule of its own.
  assert.deepEqual([3, 4, 6].map(n => formatWhenPlayed('gen9ou', [`|teampreview|${n}`])), ['gen9ou@@@pickedteamsize=3', 'gen9ou@@@pickedteamsize=4', 'gen9ou@@@pickedteamsize=6']);
  assert.equal(formatWhenPlayed('gen9ou', ['|teampreview']), 'gen9ou');
  // So can one with everyone at one level, where Showdown lets no Zapdos be that low otherwise.
  const low = (...levels) => formatWhenPlayed('gen9ou', levels.map((level, i) => `|poke|p${i % 2 + 1}|${['Zapdos', 'Blissey', 'Toxapex'][i]}${level}|`));
  assert.deepEqual([low(', L5', ', L5, F', ', L5, M'), low(', L5', ', F', ', L5, M'), low('', ', F', ', M')], ['gen9ou@@@adjustlevel=5', 'gen9ou', 'gen9ou']);
  console.log('PASS: an unseen wildcard keeps its uncertainty when the validator accepts a different forme.');
}
if (mine()) {
  const formatid = 'gen9ou';
  const lead = ['|poke|p1|Dondozo, M|', '|switch|p1a: D|Dondozo, M|100/100'];
  const move = '|move|p1a: D|Yawn|p2a: T';
  const read = line => setsFromLog([...lead, line], 'p1', formatid, { standIn: true });
  assert.throws(() => read(move), e => e.conflict?.line === move && /banned/.test(e.conflict.reason));
  assert(!read(move + '|[from] move: Metronome').boxes[0].shownMoves.length);
  console.log('PASS: a public choice can establish a move ban independently of starting guesses.');
}
// What someone holds beside an Illusion user is its own once it has used a move that one cannot have.
if (mine()) {
  const read = move => setsFromLog(['|poke|p2|Zoroark-Hisui, M|', '|poke|p2|Azumarill, F|', '|switch|p2a: Azumarill|Azumarill, F|100/100',
    `|move|p2a: Azumarill|${move}|p1a: T`, '|-damage|p2a: Azumarill|90/100|[from] item: Life Orb', '|turn|2'], 'p2', 'gen9nationaldex', { standIn: true }).sets
    .find(set => set.species === 'Azumarill').boxes;
  assert.deepEqual(['Aqua Jet', 'Knock Off'].map(move => [read(move).item, read(move).shownMoves]), [['read', ['Aqua Jet']], ['assumed', []]]);
  // So it is once it has shown an ability that one cannot have, unless a Skill Swap gave it that one.
  const orb = (...lines) => setsFromLog(['|poke|p2|Zoroark-Hisui, M|', '|poke|p2|Espathra, F|', '|switch|p2a: Espathra|Espathra, F|100/100', '|turn|1',
    '|move|p2a: Espathra|Trick|p1a: T', '|-activate|p2a: Espathra|move: Trick|[of] p1a: T', '|-item|p1a: T|Toxic Orb|[from] move: Trick',
    '|-item|p2a: Espathra|Smooth Rock|[from] move: Trick', ...lines, '|-ability|p2a: Espathra|Speed Boost|boost', '|turn|2'], 'p2', 'gen9championsnationaldex', { standIn: true })
    .sets.find(set => set.species === 'Espathra').boxes.item;
  assert.deepEqual([orb(), orb('|move|p1a: T|Skill Swap|p2a: Espathra', '|-activate|p1a: T|Skill Swap|Pressure|Speed Boost|[of] p2a: Espathra')], ['read', 'assumed']);
  console.log('PASS: a move or an ability an Illusion user cannot have settles who was there.');
}
// One that comes back with more HP than it left with has the ability that heals it on the way out, or had been given it.
if (mine()) {
  const read = (back, ...lines) => setsFromLog(['|poke|p1|Reuniclus, F|', '|poke|p1|Corviknight, F|', '|poke|p2|Slowbro, M|', '|switch|p1a: Reuniclus|Reuniclus, F|100/100', '|switch|p2a: Slowbro|Slowbro, M|100/100', '|turn|1',
    ...lines, '|-damage|p1a: Reuniclus|43/100', '|turn|2', '|switch|p1a: Corviknight|Corviknight, F|100/100', '|turn|3', `|switch|p1a: Reuniclus|Reuniclus, F|${back}`, '|turn|4'], 'p1', 'gen9nationaldex', { standIn: true })
    .sets.find(set => set.species === 'Reuniclus');
  const swap = ['|move|p1a: Reuniclus|Skill Swap|p2a: Slowbro', '|-activate|p1a: Reuniclus|Skill Swap|||[of] p2a: Slowbro'];
  assert.deepEqual([read('77/100'), read('43/100'), read('77/100', ...swap)].map(set => [set.boxes.ability, set.ability === 'Regenerator']), [['read', true], ['assumed', false], ['assumed', false]]);
  console.log('PASS: HP gained on the way out tells the ability.');
}

// How well a Hidden Power did tells its type, also against a Ditto that has become another Pokemon.
if (mine()) {
  const lines = ['|switch|p1a: Ditto|Ditto|100/100', '|switch|p2a: S|Serperior, M|100/100', '|-transform|p1a: Ditto|p2a: S|[from] ability: Imposter', '|move|p2a: S|Hidden Power|p1a: Ditto', '|-supereffective|p1a: Ditto'];
  const dex = Dex.forFormat('gen9nationaldex'), types = lines => variantsByHits(dex, lines, 'p2', 'S', dex.moves.get('hiddenpower')).filter(x => x.fits === x.all).map(x => x.type).sort();
  assert.deepEqual(types(lines), ['Bug', 'Fire', 'Flying', 'Ice', 'Poison']);
  assert.deepEqual(types(lines.toSpliced(2, 1)), ['Fighting']);
  // A foe that terastallized has that type alone, also once it is back. A Stellar one keeps its own.
  const turned = (type, ...rest) => types([lines[0].replaceAll('Ditto', 'Goodra-Hisui'), lines[1], `|-terastallize|p1a: Goodra-Hisui|${type}`, ...rest, ...lines.slice(3).map(line => line.replace('Ditto', 'Goodra-Hisui'))]);
  const back = '|switch|p1a: Goodra-Hisui|Goodra-Hisui, M, tera:Flying|61/100';
  assert.deepEqual([turned('Flying'), turned('Flying', back), turned('Stellar')], [['Electric', 'Ice', 'Rock'], ['Electric', 'Ice', 'Rock'], ['Fighting', 'Ground']]);
  console.log('PASS: the types of a Hidden Power that its hits allow.');
}

// One that struggles or thaws by its own move opens its turn to act with that, so that its Speed is
// what is asked about where another one should have come first. Others open none.
assert.deepEqual(['|-activate|p2a: Sneasler|move: Struggle', '|-curestatus|p1a: Milotic|frz|[from] move: Scald', '|-curestatus|p1a: Milotic|frz|[msg]', '|move|p1b: Whimsicott|Moonblast|p2b: Salamence',
  '|-activate|p1a: Charizard|move: Protect', '|-curestatus|p1a: Milotic|frz', '|move|p1a: Oricorio|Quiver Dance|p1a: Oricorio|[from] ability: Dancer'].map(opensMoveAct), [true, true, true, true, false, false, false]);

// Older logs print the team sizes above the generation, or above the preview.
if (mine()) {
  const today = ['|gametype|singles', '|gen|9', '|tier|[Gen 9] OU', '|clearpoke', '|poke|p1|Dondozo, M|', '|teampreview', '|teamsize|p1|6', '|teamsize|p2|5', '|start', '|switch|p1a: D|Dondozo, M|100/100'];
  const [type, gen, tier, clear, poke, preview, one, two, ...rest] = today;
  assert.deepEqual(battleLines(today), today);
  assert.deepEqual(battleLines([type, one, two, gen, tier, clear, poke, preview, ...rest]), today);
  assert.deepEqual(battleLines([one, two, type, gen, tier, clear, poke, preview, ...rest]), today);
  // The coins of a Pay Day or a Make It Rain were once told of in every generation.
  const coins = '|-fieldactivate|move: Make It Rain', paid = [...today, '|move|p1a: D|Make It Rain|p2a: E', '|-damage|p2a: E|1/100'];
  assert.deepEqual([[...paid, coins], [...paid, coins.replace('Make It Rain', 'Pay Day')]].map(inTodaysLines), [paid, paid]);
  assert.deepEqual(inTodaysLines(['|gen|4', coins]), ['|gen|4', coins]);
  // They counted the whole team where only some of it was picked.
  assert.deepEqual(battleLines([one, two, type, gen, tier, clear, poke, '|teampreview|3', ...rest]), [type, gen, tier, clear, poke, '|teampreview|3', '|teamsize|p1|3', '|teamsize|p2|3', ...rest]);
  // Versions differ in the silent lines they print for a Pokemon called back or fainted,
  // and in some of their words.
  const back = ['|-start|p1a: K|fallen2|[silent]', '|-end|p1a: G|Protosynthesis|[silent]', '|switch|p1a: D|Dondozo, M|100/100'];
  assert.deepEqual(battleLines([back[0], '|-end|p1a: K|fallen2|[silent]', '|-end|p1a: K|fallenundefined|[silent]',
    '|-end|p1a: A|ability: Flash Fire|[silent]', '|-end|p1a: R|Slow Start|[silent]', '|-ability|p2a: Z|Pressure|[silent]', '|detailschange|p2: Gengar|Gengar, M|[silent]', ...back.slice(1)]), back);
  for (const [old, now] of [
    ['|-weather|Snow|[from] ability: Snow Warning|[of] p1a: N', '|-weather|Snowscape|[from] ability: Snow Warning|[of] p1a: N'],
    ['|-weather|Rain Dance|[upkeep]', '|-weather|RainDance|[upkeep]'],
    ['|-weather|Sunny Day', '|-weather|SunnyDay'],
    ['|-activate|p1b: M|move: Skill Swap|||[of] p1a: U', '|-activate|p1b: M|Skill Swap|||[of] p1a: U'],
    ['|-ability|p2a: G|Unaware|[from] ability: Trace|[of] p1a: S', '|-ability|p2a: G|Unaware|Trace|[from] ability: Trace|[of] p1a: S'],
    ['|-ability|p1a: D|Supersweet Syrup|boost', '|-ability|p1a: D|Supersweet Syrup'],
    ['|-item|p2a: B|Leftovers|[from] ability: Frisk|[of] p1a: D|[identify]', '|-item|p2a: B|Leftovers|[from] ability: Frisk|[of] p1a: D'],
    ['|move|p1a: S|Surf|p2a: B|[from] Sleep Talk', '|move|p1a: S|Surf|p2a: B|[from] move: Sleep Talk'],
    ['|-activate|p1a: B|move: Skill Swap|p2b: M|[ability] Contrary|[ability2] Levitate', '|-activate|p1a: B|Skill Swap|Contrary|Levitate|[of] p2b: M'],
    ['|move|p1a: S|Surf|p2a: B|[from]Assist', '|move|p1a: S|Surf|p2a: B|[from] move: Assist'],
    ["|-hint|Sleep Clause Mod prevents players from putting more than one of their opponent's Pokémon to sleep at a time",
      "|-hint|Sleep Clause Mod prevents players from putting more than one of their opponent's Pokemon to sleep at a time"],
    ['|-damage|p1a: D|75/100|[from] Recoil|[of] p2a: B', '|-damage|p1a: D|75/100|[from] Recoil'],
    ['|-curestatus|p2a: B|tox|[from] ability: Natural Cure', '|-curestatus|p2a: B|tox|[from] ability: Natural Cure|[silent]'],
    ['|move|p1a: E|Thunder Wave|p2a: B|[from]ability: Magic Bounce', '|move|p1a: E|Thunder Wave|p2a: B|[from] ability: Magic Bounce'],
  ]) assert.deepEqual([battleLines([old]), battleLines([now])], [[now], [now]]);
  // Until January 2026 the turn limit was reached before the last turn, not after it.
  const limit = ['|upkeep', '|message|It is turn 1000. You have hit the turn limit!', '|', '|tie'];
  assert.deepEqual(inTodaysLines(['|turn|999', ...limit]), ['|turn|999', '|upkeep', '|turn|1000', ...limit.slice(1)]);
  assert.deepEqual(inTodaysLines(['|turn|1000', ...limit]), ['|turn|1000', ...limit]);
  // What Sleep Talk calls is a move of its user, in the old words as well.
  const told = inTodaysLines(['|switch|p1a: Snorlax|Snorlax, F|100/100', '|move|p1a: Snorlax|Sleep Talk|p1a: Snorlax', '|move|p1a: Snorlax|Curse|p1a: Snorlax|[from]Sleep Talk']);
  assert.deepEqual(setsFromLog(told, 'p1', 'gen3ou', { standIn: true }).boxes[0].shownMoves, ['Sleep Talk', 'Curse']);
  // Mud Sport was named as a move through Gen 4 before, and Water Sport still is.
  assert.deepEqual(inTodaysLines(['|-start|p1a: M|move: Mud Sport', '|-start|p1a: M|move: Water Sport']), ['|-start|p1a: M|Mud Sport', '|-start|p1a: M|move: Water Sport']);
  // A name with blanks around it cannot be given today.
  const spaced = name => [`|switch|p1b: ${name}|Milotic, F|100/100`, `|move|p2a: G|Dragon Tail|p1b: ${name}`, `|-damage|p2a: G|80/100|[from] item: Rocky Helmet|[of] p1b: ${name}`, '|move|p1b:  G |Recover|p1b:  G '];
  assert.deepEqual([' a  > b ', ' '].map(name => inTodaysLines(spaced(name))), [spaced('a > b'), spaced(' ')]);
  // Nor can one that has since become a forme of the species itself; another's name is no such thing.
  const evolved = name => [`|switch|p1a: ${name}|Dragonite, F|100/100`, `|-heal|p2a: G|80/100|[from] drain|[of] p1a: ${name}`];
  assert.deepEqual(['Dragonite-Mega', 'dragonite', 'Garchomp-Mega'].map(name => inTodaysLines(evolved(name))), ['Dragonite', 'Dragonite', 'Garchomp-Mega'].map(evolved));
  // Whoever goes after one that leaves has Pursuit, also where a confusion or paralysis stops it.
  const hunted = by => setsFromLog(['|switch|p1a: Houndoom|Houndoom, F|100/100', '|switch|p2a: Snorlax|Snorlax, F|100/100', '|turn|1', '|-activate|p2a: Snorlax|move: Pursuit', by,
    '|switch|p2a: Zapdos|Zapdos|100/100'], 'p1', 'gen3ou', { standIn: true }).boxes[0].shownMoves;
  assert.deepEqual(['|move|p1a: Houndoom|Pursuit|p2a: Snorlax|[from] Pursuit', '|-activate|p1a: Houndoom|confusion', '|cant|p1a: Houndoom|par', '|-activate|p2a: Snorlax|confusion'].map(hunted), [['Pursuit'], ['Pursuit'], ['Pursuit'], []]);
  const beam = '|move|p2a: Hydrapple|Fickle Beam|p1a: Snorlax', doubled = [`${beam}|[anim] Fickle Beam All Out`, '|-activate|p2a: Hydrapple|move: Fickle Beam', beam];
  assert.deepEqual([[beam, ...doubled.slice(1)], doubled].map(inTodaysLines), [doubled, doubled]);
  // A Psychic Noise no longer says that its target was kept from healing before. A Heal Block does.
  const noise = move => [`|move|p2b: Farigiraf|${move}|p1a: Gastrodon`, '|-damage|p1a: Gastrodon|15/100', '|-fail|p1a: Gastrodon|move: Heal Block'];
  assert.deepEqual(['Psychic Noise', 'Heal Block'].map(move => inTodaysLines(noise(move)).length), [2, 3]);
  // Salt Cure once named its user, and another server names whoever poisoned a Pokemon or laid the Spikes.
  assert.deepEqual(['|-start|p2a: T|move: Salt Cure|[of] p1a: G', '|-damage|p1a: T|16/100|[from] Salt Cure|[of] p2: G', '|-damage|p1a: T|52/100 tox|[from] psn|[of] p2: G', '|-damage|p1a: T|52/100|[from] item: Rocky Helmet|[of] p2a: G'].map(line => inTodaysLines([line])[0]),
    ['|-start|p2a: T|Salt Cure', '|-damage|p1a: T|16/100|[from] Salt Cure', '|-damage|p1a: T|52/100 tox|[from] psn', '|-damage|p1a: T|52/100|[from] item: Rocky Helmet|[of] p2a: G']);
  assert.deepEqual(inTodaysLines(['|-end|p2a: G|move: Disable', '|-end|p2a: G|move: Bide']), ['|-end|p2a: G|Disable', '|-end|p2a: G|move: Bide']);
  // An old White Herb is used once the move is over, which through Gen 4 is before its target faints.
  const herb = gen => [`|gen|${gen}`, '|t:|1700000000', '|move|p2a: Z|Overheat|p1a: J', '|-damage|p1a: J|0 fnt', '|-unboost|p2a: Z|spa|2', '|-enditem|p2a: Z|White Herb', '|-clearnegativeboost|p2a: Z|[silent]', '|faint|p1a: J', '|switch|p1a: N|Ninjask, F|72/100'];
  assert.deepEqual([inTodaysLines(herb(3)), inTodaysLines(herb(9))], [herb(3), herb(9).with(5, '|faint|p1a: J').with(6, '|-enditem|p2a: Z|White Herb').with(7, '|-clearnegativeboost|p2a: Z|[silent]')]);
  // And one that a Pickup found as the turn ended is used before the turn is over.
  const found = ['|gen|9', '|t:|1700000000', '|-item|p2a: Z|White Herb|[from] ability: Pickup', '|upkeep', '|-enditem|p2a: Z|White Herb', '|-clearnegativeboost|p2a: Z|[silent]', '|turn|2'];
  assert.deepEqual(inTodaysLines(found), [...found.slice(0, 3), ...found.slice(4, 6), '|upkeep', '|turn|2']);
  // What a Mind Blown costs comes after the knock-out it made, also where that ends a Mega Evolution.
  const blown = ['|gen|9', '|t:|1763000000', '|move|p2a: Z|Mind Blown|p1a: J', '|-damage|p1a: J|0 fnt', '|-damage|p2a: Z|50/100|[from] mindblown', '|faint|p1a: J', '|detailschange|p1: J|Houndoom, F|[silent]', '|-ability|p2a: Z|Beast Boost|boost', '|-boost|p2a: Z|spa|1', '|turn|6'];
  assert.deepEqual(inTodaysLines(blown), [...blown.slice(0, 4), ...blown.slice(5, 9), blown[4], '|turn|6']);
  // A Sticky Web no longer catches one that the rocks beside it have knocked out.
  const web = left => ['|switch|p2a: Z|Volcarona, F|50/100', `|-damage|p2a: Z|${left}|[from] Stealth Rock`, '|-activate|p2a: Z|move: Sticky Web'];
  assert.deepEqual(['0 fnt', '1/100'].map(left => inTodaysLines(web(left))), [web('0 fnt').slice(0, 2), web('1/100')]);
  // An Air Balloon shows itself after how many of its holder's side have fallen.
  const fell = ['|switch|p2a: Z|Kingambit, M|100/100', '|-activate|p2a: Z|ability: Supreme Overlord', '|-start|p2a: Z|fallen5|[silent]', '|-item|p2a: Z|Air Balloon', '|turn|13'];
  assert.deepEqual([[0, 3, 1, 2, 4].map(i => fell[i]), fell].map(inTodaysLines), [fell, fell]);
  // The Berry that its user eats for that follows it there.
  const ate = ['|-enditem|p2a: Z|Sitrus Berry|[eat]', '|-heal|p2a: Z|75/100|[from] item: Sitrus Berry'];
  assert.deepEqual(inTodaysLines(blown.toSpliced(5, 0, ...ate)), [...blown.slice(0, 4), ...blown.slice(5, 9), blown[4], ...ate, '|turn|6']);
  const puff = ally => [`|move|p1b: Ribombee|Pollen Puff|${ally}: Chandelure`, `|-immune|${ally}: Chandelure`];
  assert.deepEqual([inTodaysLines(puff('p1a')), inTodaysLines(puff('p2a'))], [puff('p1a').slice(0, 1), puff('p2a')]);
  const syrup = '|-ability|p2b: Gala|Supersweet Syrup';
  assert.deepEqual([[syrup, `${syrup}|boost`], [`${syrup}|boost`], [syrup]].map(inTodaysLines), [[syrup], [syrup], [syrup]]);
  // Whoever used a Skill Swap started with its new ability first. Today the other one does.
  const swap = move => ['|move|p1b: Wyrdeer|Skill Swap|p2b: Landorus', `|-activate|p1b: Wyrdeer|${move}|Intimidate|Intimidate|[of] p2b: Landorus`];
  const [mine, theirs] = [['p1b: Wyrdeer', 'p2b: Landorus'], ['p2b: Landorus', 'p1b: Wyrdeer']].map(([who, foe]) => [`|-ability|${who}|Intimidate|boost`, `|-unboost|${foe}|atk|1`]);
  const swapped = [...swap('Skill Swap'), ...theirs, ...mine, '|move|p2b: Landorus|Rock Slide|p1b: Wyrdeer'];
  assert.deepEqual([[...swap('move: Skill Swap'), ...mine, ...theirs, swapped.at(-1)], swapped].map(inTodaysLines), [swapped, swapped]);
  // So does a Slow Start, behind the end of the one that was given away.
  const slowly = move => ['|move|p1a: Sableye|Skill Swap|p2a: Landorus', `|-activate|p1a: Sableye|${move}|Intimidate|Slow Start|[of] p2a: Landorus`, '|-end|p1a: Sableye|Slow Start|[silent]'];
  const [cows, slows] = [['|-ability|p1a: Sableye|Intimidate|boost', '|-unboost|p2a: Landorus|atk|1'], '|-start|p2a: Landorus|ability: Slow Start'];
  assert.deepEqual([[...slowly('move: Skill Swap'), ...cows, slows], [...slowly('Skill Swap'), slows, ...cows]].map(inTodaysLines), Array(2).fill([...slowly('Skill Swap'), slows, ...cows]));
  {
    // Between allies it names neither, and what they start tells which is whose.
    const quiet = '|-hint|Skill Swap does not announce the abilities of the Pokémon when used between allies.';
    const near = ['|move|p1a: Deoxys|Skill Swap|p1b: Regigigas', '|-activate|p1a: Deoxys|Skill Swap|||[of] p1b: Regigigas', quiet, '|-end|p1b: Regigigas|Slow Start|[silent]'];
    const both = ['|-start|p1a: Deoxys|ability: Slow Start', '|-ability|p1b: Regigigas|Pressure'];
    assert.deepEqual(inTodaysLines([near[0], near[1].replace('Skill', 'move: Skill'), near[3], ...both]), [...near, ...both.toReversed()]);
    // An Eject Pack waits for both.
    const pack = '|-enditem|p1b: Wyrdeer|Eject Pack', dropped = [`|-ability|p2b: Landorus|Intimidate|boost`, '|-unboost|p1b: Wyrdeer|atk|1'], ruin = '|-ability|p1b: Wyrdeer|Sword of Ruin';
    const ruined = move => ['|move|p1b: Wyrdeer|Skill Swap|p2b: Landorus', `|-activate|p1b: Wyrdeer|${move}|Sword of Ruin|Intimidate|[of] p2b: Landorus`];
    assert.deepEqual(inTodaysLines([...ruined('move: Skill Swap'), ruin, ...dropped, pack]), [...ruined('Skill Swap'), ...dropped, ruin, pack]);
    // Nor an Entrainment whose ability it gave, which is that of its user.
    const given = ['|move|p1a: Cetitan|Entrainment|p1b: Regigigas', '|-end|p1b: Regigigas|Slow Start|[silent]', '|-ability|p1b: Regigigas|Sheer Force|Slow Start|[from] move: Entrainment'];
    assert.deepEqual(inTodaysLines(given), given.with(2, `${given[2]}|[of] p1a: Cetitan`));
    // A Supreme Overlord did not tell how many had fallen at first.
    const king = ['|faint|p1a: A', '|faint|p2a: B', '|faint|p1a: C', '|switch|p1a: K|Kingambit, M|100/100', '|-activate|p1a: K|ability: Supreme Overlord', '|-start|p1a: K|fallen2|[silent]', '|turn|9'];
    assert.deepEqual([king.toSpliced(5, 1), king].map(inTodaysLines), [king, king]);
  }
  // Another server showed a move only after its user had taken its type.
  const bugged = ['|-start|p1a: M|typechange|Bug|[from] ability: Protean', '|-damage|p2a: S|40/100'];
  assert.deepEqual(inTodaysLines(['|move|p1a: M|U-turn||[still]', bugged[0], '|-anim|p1a: M|U-turn|p2a: S', bugged[1]]), ['|move|p1a: M|U-turn|p2a: S', ...bugged]);
  // One that charges in the sun is shown that way today.
  const charged = ['|move|p1a: M|Solar Beam||[still]', '|-prepare|p1a: M|Solar Beam', '|-anim|p1a: M|Solar Beam|p2a: S', bugged[1]];
  assert.deepEqual(inTodaysLines(charged), charged);
  // A Block failed on a Ghost, which is immune today, as it does on one held already or behind
  // a Substitute. Where neither explains it, a Ghost was there in disguise.
  const blocks = (day, foe, ...after) => ['|gen|9', `|t:|${Date.UTC(2026, 10, day) / 1000}`, `|switch|p2a: X|${foe}|100/100`, '|switch|p1a: P|Pyukumuku, F|100/100', ...after];
  const failed = ['|move|p1a: P|Block||[still]', '|-fail|p1a: P'], immune = ['|move|p1a: P|Block|p2a: X', '|-immune|p2a: X'], tera = '|-terastallize|p2a: X|', held = '|-activate|p2a: X|trapped', behind = '|-start|p2a: X|Substitute';
  for (const [day, foe, before, now] of [[20, 'Aegislash, F', [], immune], [28, 'Aegislash, F', [], failed], [20, 'Snorlax, M', [held], failed], [20, 'Snorlax, M', [behind], failed], [20, 'Slaking, M', [], immune],
    [20, 'Slaking, M', [behind, '|-end|p2a: X|Substitute'], immune], [20, 'Slaking, M', [held, '|switch|p1a: P|Pyukumuku, F|100/100'], immune], [20, 'Aegislash, F', [behind], immune],
    [20, 'Snorlax, M', [held, `${tera}Ghost`], immune], [20, 'Aegislash, F', [`${tera}Fire`, held], failed], [20, 'Snorlax, M, tera:Ghost', [], immune]]) {
    assert.deepEqual(inTodaysLines(blocks(day, foe, ...before, ...failed)), blocks(day, foe, ...before, ...now), `${day} ${foe}`);
  }
  // A Court Change with nothing on either side said both that it swapped and that it failed.
  const court = '|move|p1a: C|Court Change||[still]', crossed = '|-swapsideconditions', nothing = '|-fail|p1a: C';
  assert.deepEqual([[court, crossed, nothing], [court, nothing], [court, crossed, '|-activate|p1a: C|move: Court Change']].map(lines => inTodaysLines(lines).length), [2, 2, 3]);
  // Opportunist copied a boost in the middle of the move that gave it, as a Mirror Herb did, and after that of its own holder.
  const swagger = ['|move|p1a: V|Swagger|p2b: D', '|-boost|p2b: D|atk|2'], dazed = '|-start|p2b: D|confusion', next = ['|-activate|p2b: D|confusion', '|move|p2b: D|Knock Off|p1a: V'];
  const copies = ['|-enditem|p1b: E|Mirror Herb', '|-boost|p1b: E|atk|2|[from] item: Mirror Herb', '|-ability|p1b: E|Opportunist|boost', '|-boost|p1b: E|atk|2'];
  const spring = (month, ...rest) => [`|t:|${Date.UTC(2025, month, 2) / 1000}`, ...swagger, ...rest, ...next];
  assert.deepEqual([0, 1].map(month => inTodaysLines(spring(month, ...copies, dazed))), [spring(0, dazed, ...copies.slice(2), ...copies.slice(0, 2)), spring(1, ...copies, dazed)]);
  // Another server told of Battle Bond before the stats it raises.
  const raised = ['atk', 'spa', 'spe'].map(stat => `|-boost|p1a: N|${stat}|1`), bond = '|-activate|p1a: N|ability: Battle Bond', twice = ['|-ability|p1a: N|Battle Bond|boost', ...raised, bond, '|upkeep'];
  assert.deepEqual([[bond, ...raised, '|upkeep'], twice].map(inTodaysLines), [twice, twice]);
  // A Magic Coat of Gen 3 went up without a word.
  const coat = '|move|p2a: G|Magic Coat|p2a: G', up = '|-singleturn|p2a: G|move: Magic Coat', toxic = '|move|p1a: S|Toxic|p2a: G';
  for (const lines of [[coat, toxic], [coat, up, toxic]]) assert.deepEqual(inTodaysLines(['|gen|3', ...lines]), ['|gen|3', coat, up, toxic]);
  // A Morpeko that was Hangry as it Terastallized came back as it had begun.
  const morpeko = (day, back) => ['|gen|9', `|t:|${Date.UTC(2024, 10, day) / 1000}`, '|switch|p2a: M|Morpeko, F|100/100', '|-formechange|p2a: M|Morpeko-Hangry||[from] ability: Hunger Switch',
    '|-terastallize|p2a: M|Ice', '|switch|p2a: G|Garchomp, M|100/100', `|switch|p2a: M|${back}, F, tera:Ice|58/100`];
  assert.deepEqual(inTodaysLines(morpeko(2, 'Morpeko')), morpeko(2, 'Morpeko-Hangry'));
  assert.deepEqual(inTodaysLines(morpeko(12, 'Morpeko')), morpeko(12, 'Morpeko'));
  // A Jaw Lock held its user alone beside a Ghost.
  const bite = (day, ...held) => ['|gen|9', `|t:|${Date.UTC(2026, 10, day) / 1000}`, '|move|p2b: Moon|Jaw Lock|p1b: Dusclops', '|-damage|p1b: Dusclops|76/100', ...held.map(who => `|-activate|${who}|trapped`), '|upkeep'];
  assert.deepEqual([bite(20, 'p2b: Moon'), bite(20, 'p2b: Moon', 'p1b: Dusclops'), bite(26, 'p2b: Moon')].map(inTodaysLines), [bite(20), bite(20, 'p2b: Moon', 'p1b: Dusclops'), bite(26, 'p2b: Moon')]);
  // Between allies it names neither ability, and says that it does not.
  const among = '|-activate|p1b: Dusclops|Skill Swap|||[of] p1a: Incineroar', hint = '|-hint|Skill Swap does not announce the abilities of the Pokémon when used between allies.';
  const [cowed, frisked] = [['|-ability|p1b: Dusclops|Intimidate|boost', '|-unboost|p2a: Goodra|atk|1'], ['|-item|p2a: Goodra|Leftovers|[from] ability: Frisk|[of] p1a: Incineroar']];
  assert.deepEqual([[among.replace('Skill', 'move: Skill'), ...cowed, ...frisked], [among, hint, ...frisked, ...cowed]].map(inTodaysLines), Array(2).fill([among, hint, ...frisked, ...cowed]));
  // Whoever a move of the one before sent in says so. A switch of a later turn, or of the
  // other side, is nobody's.
  const passed = ['|move|p2a: Zapdos|Baton Pass|p2a: Zapdos', '|', '|t:|1635176244', '|switch|p2a: Celebi|Celebi|363/363'];
  const later = ['|move|p1a: Jirachi|U-turn|p2a: Gengar', '|-immune|p2a: Gengar', '|switch|p2a: Gengar|Gengar, M|100/100', '|turn|3', '|switch|p1a: Swampert|Swampert, F|100/100'];
  const now = [...passed.slice(0, 3), `${passed[3]}|[from] Baton Pass`, ...later];
  assert.deepEqual([[...passed, ...later], now].map(inTodaysLines), [now, now]);
  // A Terastallized Pokemon no longer has its type told in a silent line, but where it comes in.
  const typed = (who, type) => `|-start|${who}|typechange|${type}|[silent]`, grown = ['|-terastallize|p2a: K|Fairy', '|move|p2a: K|Iron Head|p1a: T', '|switch|p2a: K|Kingambit, M|100/100'];
  const stamp = day => `|t:|${Date.parse(day) / 1000}`, posing = [stamp('2024-06-28'), ...grown];
  assert.deepEqual(inTodaysLines([stamp('2022-12-01'), typed('p2a: K', 'Dark'), grown[0], typed('p2a: K', 'Fairy'), grown[1], typed('p1a: K', 'Water'), grown[2], typed('p2a: K', 'Fairy')]),
    [stamp('2022-12-01'), typed('p2a: K', 'Dark'), grown[0], grown[1], typed('p1a: K', 'Water'), grown[2].replace(', M', ', M, tera:Fairy')]);
  // Since then a switch that does not show it is a Zoroark in disguise.
  assert.deepEqual(inTodaysLines(posing), posing);
  // Two that come in at once act by the priority of their effects since 28 January 2025.
  const visit = (day, last, ...effects) => [`|t:|${Date.parse(day) / 1000}`, '|switch|p1b: S|Sinistcha|24/100', ...last, '|switch|p1a: O|Ogerpon-Hearthflame-Tera, F, tera:Fire|36/100', ...effects, '|turn|5'];
  const [tea, embodied] = [['|-heal|p1a: O|61/100|[from] ability: Hospitality|[of] p1b: S'], ['|-ability|p1a: O|Embody Aspect (Hearthflame)|boost', '|-boost|p1a: O|atk|1']];
  for (const day of ['2024-12-01', '2025-02-01']) assert.deepEqual(inTodaysLines(visit(day, [], ...tea, ...embodied)), day < '2025' ? visit(day, [], ...embodied, ...tea) : visit(day, [], ...tea, ...embodied));
  // One that thaws by its own move does so as it moves, not as the other one enters.
  const thawed = visit('2024-05-14', [], '|-enditem|p1a: O|Booster Energy', '|-activate|p1a: O|ability: Protosynthesis|[fromitem]', '|-start|p1a: O|protosynthesisatk', '|-curestatus|p2a: M|frz|[from] move: Scald', '|move|p2a: M|Scald|p1a: O');
  assert.deepEqual(inTodaysLines(thawed), thawed);
  const apart = visit('2024-12-01', [...tea, '|move|p2a: K|Protect|p2a: K'], ...embodied);
  assert.deepEqual(inTodaysLines(apart), apart);
  const [costar, wet] = ['|-copyboost|p1b: S|p1a: O|[from] ability: Costar', '|-weather|RainDance|[from] ability: Drizzle|[of] p1a: O'];
  assert.deepEqual(inTodaysLines(visit('2024-12-01', [], costar, wet)), visit('2024-12-01', [], wet, costar));
  // A weather rouses a Protosynthesis at once, but no Hospitality.
  assert.deepEqual(inTodaysLines(visit('2024-12-01', [], wet, ...tea, ...embodied)), visit('2024-12-01', [], wet, ...embodied, ...tea));
  // A Berry waits for what everyone's entrance does.
  const [bitten, rocks] = [['|-damage|p1b: S|50/100|[from] Stealth Rock', '|-enditem|p1b: S|Sitrus Berry|[eat]', '|-heal|p1b: S|75/100|[from] item: Sitrus Berry'], '|-damage|p1a: O|24/100|[from] Stealth Rock'];
  assert.deepEqual(inTodaysLines(visit('2024-12-01', [], ...bitten, rocks)), visit('2024-12-01', [], bitten[0], rocks, ...bitten.slice(1)));
  // What another one does before the first move is not theirs.
  const crystal = visit('2024-12-01', [], ...tea, '|-terastallize|p2a: K|Fire');
  assert.deepEqual(inTodaysLines(crystal), crystal);
  // One in love with whoever left gets over it after the entrance of the next one, since Gen 3 was written anew.
  const [charmed, threat] = ['|-end|p1a: S|Attract|[silent]', ['|-ability|p2a: D|Intimidate|boost', '|-unboost|p1a: S|atk|1']];
  const dragged = (...lines) => ['|gen|3', '|turn|1', '|move|p1a: S|Roar|p2a: L', '|drag|p2a: D|Salamence, M|63/100', ...lines, '|', '|-heal|p1a: S|73/100|[from] item: Leftovers'];
  assert.deepEqual([[charmed, ...threat], [...threat, charmed]].map(lines => inTodaysLines(dragged(...lines))), Array(2).fill(dragged(...threat, charmed)));
  // The Mega Evolution of whoever used Pursuit came with it, after the switch it caught.
  const [mega, chase] = [['|detailschange|p2a: T|Tyranitar-Mega, M', '|-mega|p2a: T|Tyranitar|Tyranitarite'], '|move|p2a: T|Pursuit|p1a: C|[from] Pursuit'];
  assert.deepEqual(inTodaysLines(['|turn|2', ...mega, chase]), ['|turn|2', '|-activate|p1a: C|move: Pursuit', ...mega, chase]);
  // A Berry that was thrown at a Pokemon did not say who threw it.
  const thrown = (day, ...of) => [stamp(day), '|move|p2a: A|Fling|p1a: D|[from] move: Metronome', '|-damage|p1a: D|5/100', ['|-heal|p1a: D|30/100|[from] item: Sitrus Berry', ...of].join('|'), '|-enditem|p2a: A|Sitrus Berry|[from] move: Fling'];
  assert.deepEqual(['2025-03-11', '2025-10-01'].map(day => inTodaysLines(thrown(day))), [thrown('2025-03-11', '[of] p2a: A'), thrown('2025-10-01')]);
  // One that its own confusion knocks out as it goes after a Pokemon that leaves faints before the next one is in.
  const hunt = (...lines) => [stamp('2024-11-05'), '|turn|9', '|-activate|p2a: P|move: Pursuit', '|-activate|p1a: H|confusion', '|-damage|p1a: H|0 fnt|[from] confusion', ...lines, '|switch|p1a: R|Regice|19/100'];
  const [entrance, falls] = ['|switch|p2a: B|Raging Bolt|100/100', '|faint|p1a: H'];
  assert.deepEqual(inTodaysLines(hunt(entrance, falls)), hunt(falls, entrance));
  // What ends as the next one leaves its place is that one's.
  const gone = visit('2024-05-22', [], '|-activate|p1a: O|ability: Protosynthesis', '|-start|p1a: O|protosynthesisspa', '|-end|p2b: W|Protosynthesis|[silent]', '|switch|p2b: R|Rillaboom, F|100/100');
  assert.deepEqual(inTodaysLines(gone), gone);
  // A Mirror Herb waits for the end of the move, and comes ahead of a Berry that its Berserk or Life Orb kept until then.
  const [copied1, burnt, shaken] = [['|-enditem|p2a: F|Mirror Herb', '|-boost|p2a: F|spa|1|[from] item: Mirror Herb'], '|-damage|p2b: P|40/100|[from] item: Life Orb', ['|-ability|p1b: M|Berserk|boost', '|-boost|p1b: M|spa|1']];
  const eaten = who => [`|-enditem|${who}|Sitrus Berry|[eat]`, `|-heal|${who}|49/100|[from] item: Sitrus Berry`];
  const frozen = (...after) => [`|t:|${Date.parse('2024-05-22') / 1000}`, '|move|p2b: P|Ice Beam|p1b: M', '|-damage|p1b: M|24/100', ...shaken, ...after, '|move|p2a: F|Protect|p2a: F'];
  assert.deepEqual(inTodaysLines(frozen(...copied1, burnt, ...eaten('p1b: M'))), frozen(burnt, ...copied1, ...eaten('p1b: M')));
  assert.deepEqual(inTodaysLines(frozen(...copied1, ...eaten('p1a: G'), burnt, ...eaten('p2b: P'))), frozen(...eaten('p1a: G'), burnt, ...copied1, ...eaten('p2b: P')));
  // So do a Protosynthesis and the seed of a terrain, but not where the weather they came into is what roused them.
  const [bolt, monkey, seeded] = [['|-activate|p1b: S|ability: Protosynthesis', '|-start|p1b: S|protosynthesisspa'], ['|-fieldstart|move: Grassy Terrain|[from] ability: Grassy Surge|[of] p1a: O'],
    ['|-enditem|p1a: O|Grassy Seed', '|-boost|p1a: O|def|1|[from] item: Grassy Seed']];
  assert.deepEqual(inTodaysLines(visit('2024-05-22', [], ...bolt, ...monkey, ...seeded)), visit('2024-05-22', [], ...monkey, ...seeded, ...bolt));
  assert.deepEqual(inTodaysLines(visit('2024-05-22', [], ...bolt, ...seeded, ...embodied)), visit('2024-05-22', [], ...embodied, ...seeded, ...bolt));
  // Nor is what the next one's turn begins with an effect of those who came in.
  const [woke, cold, chilly] = ['|-curestatus|p2a: K|slp|[msg]', '|move|p2a: K|Chilly Reception|p2a: K', '|-prepare|p2a: K|Chilly Reception|[premajor]'];
  assert.deepEqual([[], [woke]].map(first => inTodaysLines(visit('2024-05-22', [], ...bolt, ...first, cold))), [[], [woke]].map(first => visit('2024-05-22', [], ...bolt, chilly, ...first, cold)));
  // A server that calls a Snowscape Snow runs a version from before that move was announced, whatever the day.
  const other = snow => [stamp('2026-06-13'), '|turn|15', cold, `|-weather|${snow}`];
  assert.deepEqual(['Snow', 'Snowscape'].map(snow => inTodaysLines(other(snow))), [other('Snowscape').toSpliced(2, 0, chilly), other('Snowscape')]);
  // Roused by a sun that the next one's rain put out at once, it is not roused at all today, but for a Booster Energy.
  const [rain, dimmed] = [['|-weather|RainDance|[from] ability: Drizzle|[of] p1a: O', '|-end|p2b: W|Protosynthesis'], '|-end|p1b: S|Protosynthesis'];
  const boosted = ['|-enditem|p1b: S|Booster Energy', '|-activate|p1b: S|ability: Protosynthesis|[fromitem]', bolt[1]];
  assert.deepEqual(inTodaysLines(visit('2024-05-22', [], ...bolt, ...rain, dimmed, ...boosted)), visit('2024-05-22', [], ...rain, ...boosted));
  // What an ally hands on comes with the item that made room for it.
  const handed = boosted.toSpliced(1, 0, '|-activate|p1a: O|ability: Symbiosis|Choice Specs|[of] p1b: S');
  assert.deepEqual(inTodaysLines(visit('2024-05-22', [], ...handed, ...embodied)), visit('2024-05-22', [], ...embodied, ...handed));
  // One knocked out along with a Neutralizing Gas has its Slow Start told as the gas ends since 7 September 2025.
  const slid = (day, ...told) => [`|t:|${Date.parse(day) / 1000}`, '|-damage|p2a: W|0 fnt', '|-damage|p2b: R|0 fnt', '|faint|p2a: W', '|-end|p2a: W|ability: Neutralizing Gas', ...told, '|faint|p2b: R', '|-end|p2b: R|Slow Start|[silent]'];
  const slowed = '|-start|p2b: R|ability: Slow Start';
  assert.deepEqual([slid('2025-08-29'), slid('2025-08-29', slowed), slid('2025-10-01')].map(inTodaysLines), [slid('2025-08-29', slowed), slid('2025-08-29', slowed), slid('2025-10-01')]);
  // The Core of a Minior forms after the other abilities as well.
  const [core, scares] = [['|-formechange|p1b: S|Minior-Meteor||[from] ability: Shields Down'], ['|-ability|p1a: O|Intimidate|boost', '|-unboost|p2a: K|atk|1']];
  assert.deepEqual(['2024-05-22', '2025-02-01'].map(day => inTodaysLines(visit(day, [], ...core, ...scares))), [visit('2024-05-22', [], ...scares, ...core), visit('2025-02-01', [], ...core, ...scares)]);
  const sunny = visit('2024-05-22', [], '|-weather|SunnyDay|[from] ability: Drought|[of] p1a: O', ...bolt, ...embodied);
  assert.deepEqual(inTodaysLines(sunny), sunny);
  // A Tera Blast names its type with the move since 18 September 2023, an Ivy Cudgel since 14 November.
  const blasts = (day, blast = '', cudgel = '') => [`|t:|${Date.parse(day) / 1000}`, '|switch|p1a: O|Ogerpon-Wellspring, F|100/100', '|move|p2a: K|Tera Blast|p1a: O', grown[0], `|move|p2a: K|Tera Blast|p1a: O${blast}|[miss]`,
    '|move|p2a: K|Tera Blast||[still]', `|move|p1a: O|Ivy Cudgel|p2a: K${cudgel}`, '|switch|p1a: O|Ogerpon, F|100/100', '|move|p1a: O|Ivy Cudgel|p2a: K'];
  const [fairy, water] = ['|[anim] Tera Blast Fairy', '|[anim] Ivy Cudgel Water'];
  assert.deepEqual(['2023-09-10', '2023-10-10', '2023-12-10'].map(day => inTodaysLines(blasts(day))), [blasts('2023-09-10', fairy, water), blasts('2023-10-10', '', water), blasts('2023-12-10')]);
  assert.deepEqual(inTodaysLines(blasts('2023-09-10', fairy, water)), blasts('2023-09-10', fairy, water));
  // Until 3 February 2026 a Pursuit on the way out ended an Illusion for all to see.
  const chased = (day, told, name, by = '|[from] Pursuit') => [`|t:|${Date.parse(day) / 1000}`, '|-activate|p2a: Monica|move: Pursuit', `|move|p1a: T|Pursuit|p2a: Monica${by}`,
    '|-damage|p2a: Monica|0 fnt', ...told, `|faint|p2a: ${name}`, '|switch|p2a: Zoroark|Zoroark-Hisui, M|100/100'];
  const shown = ['|replace|p2a: Zoroark|Zoroark-Hisui, M', '|-end|p2a: Zoroark|Illusion'], [before, since] = ['2026-02-01', '2026-03-01'];
  assert.deepEqual(inTodaysLines(chased(before, shown, 'Zoroark')), chased(before, [], 'Monica'));
  for (const day of [since, before]) assert.deepEqual(inTodaysLines(chased(day, shown, 'Zoroark', '')), chased(day, shown, 'Zoroark', ''));
  // The breeds of a Paldean Tauros have had their names since 21 January 2023.
  const herd = names => ['|poke|p1|Tauros, M|', ...names.flatMap(name => [`|poke|p1|Tauros-Paldea${name}, M|`, `|switch|p2a: T|Tauros-Paldea${name}, M, shiny|100/100`])];
  const breeds = herd(['-Combat', '-Blaze', '-Aqua']);
  assert.deepEqual([herd(['', '-Fire', '-Water']), breeds].map(inTodaysLines), [breeds, breeds]);
  // Which Greninja one is has been left open since 18 June 2023.
  const frog = (day, name) => [`|t:|${Date.parse(day) / 1000}`, `|poke|p1|${name}, M|`, '|switch|p1a: G|Greninja, M|100/100'];
  assert.deepEqual([frog('2023-04-01', 'Greninja'), frog('2023-04-01', 'Greninja-*'), frog('2023-07-01', 'Greninja')].map(inTodaysLines), [frog('2023-04-01', 'Greninja-*'), frog('2023-04-01', 'Greninja-*'), frog('2023-07-01', 'Greninja')]);
  // Through Gen 5 a Wrap whose user had left ended without a word until 17 April 2025.
  const wrapped = (day, gen = 3) => ['|gen|' + gen, `|t:|${Date.UTC(2025, 3, day) / 1000}`, '|turn|1', '|-activate|p1a: A|move: Wrap|[of] p2a: C', '|-damage|p1a: A|94/100|[from] move: Wrap|[partiallytrapped]', '|upkeep',
    '|turn|2', '|faint|p2a: C', '|switch|p2a: D|Dugtrio, M|100/100', '|-heal|p1a: A|52/100|[from] item: Leftovers', '|-heal|p2a: D|100/100|[from] item: Leftovers', '|upkeep'];
  const over = wrapped(16).toSpliced(-2, 0, '|-end|p1a: A|Wrap|[partiallytrapped]|[silent]');
  assert.deepEqual([wrapped(16), over, wrapped(19), wrapped(16, 9)].map(inTodaysLines), [over, over, wrapped(19), wrapped(16, 9)]);
  // What a Thief takes came after what touching its target did until 11 April 2026, through Gen 4.
  const thief = (day, gen, ...after) => ['|gen|' + gen, `|t:|${Date.parse(day) / 1000}`, '|move|p1a: B|Thief|p2a: N', '|-damage|p2a: N|7/100', ...after.flat(), '|move|p2a: N|Sludge Bomb|p1a: B'];
  const [poisoned, stolen] = ['|-status|p1a: B|psn|[from] ability: Poison Point|[of] p2a: N', ['|-enditem|p2a: N|Leftovers|[silent]|[from] move: Thief|[of] p1a: B', '|-item|p1a: B|Leftovers|[from] move: Thief|[of] p2a: N']];
  assert.deepEqual(inTodaysLines(thief('2024-10-09', 3, poisoned, stolen)), thief('2024-10-09', 3, stolen, poisoned));
  for (const as of [thief('2026-05-01', 3, poisoned, stolen), thief('2024-10-09', 9, poisoned, stolen), thief('2024-10-09', 3, poisoned)]) assert.deepEqual(inTodaysLines(as), as);
  // One server prints a knock-out as 0 HP and no more.
  assert.deepEqual(inTodaysLines(['|-damage|p2a: C|0', '|-damage|p1a: A|0|[from] item: Life Orb', '|-damage|p1a: A|0 fnt', '|-damage|p1a: A|0.4/100']),
    ['|-damage|p2a: C|0 fnt', '|-damage|p1a: A|0 fnt|[from] item: Life Orb', '|-damage|p1a: A|0 fnt', '|-damage|p1a: A|0.4/100']);
  assert.deepEqual(inTodaysLines(['|-damage|p2a: C|0 tox', '|-damage|p1a: A|10/100 tox']), ['|-damage|p2a: C|0 fnt', '|-damage|p1a: A|10/100 tox']);
  // What a Glaive Rush leaves its user open to is told since 30 December 2022.
  const rush = (day, told, hit = '|-damage|p2a: T|96/303') => [`|t:|${Date.parse(day) / 1000}`, '|move|p1a: B|Glaive Rush|p2a: T', hit, ...told, '|-damage|p1a: B|120/371|[from] item: Rocky Helmet|[of] p2a: T', '|move|p2a: T|Recover|p2a: T'];
  const open = ['|-singlemove|p1a: B|Glaive Rush|[silent]'];
  assert.deepEqual(['2022-12-21', '2023-01-21'].map(day => inTodaysLines(rush(day, []))), [rush('2022-12-21', open), rush('2023-01-21', [])]);
  assert.deepEqual(inTodaysLines(rush('2022-12-21', [], '|-immune|p2a: T')), rush('2022-12-21', [], '|-immune|p2a: T'));
  // The substitute of a Shed Tail has said so since 27 December 2022.
  const tail = ['|move|p2a: C|Shed Tail|p2a: C', '|-start|p2a: C|Substitute|[from] move: Shed Tail', '|-damage|p2a: C|140/281', '|-start|p2a: C|Substitute'];
  assert.deepEqual([tail.map(line => line.replace('|[from] move: Shed Tail', '')), tail].map(inTodaysLines), [tail, tail]);
  // A dance copied by a Pokemon locked into another move is no move of its own.
  const dance = ['|-activate|p2a: O|ability: Dancer', '|move|p2a: O|Fiery Dance||[still]', '|-fail|p2a: O', '|move|p2a: O|Taunt||[still]'];
  const copied = dance.with(1, `${dance[1]}|[from] ability: Dancer`);
  assert.deepEqual([dance, copied].flatMap(lines => [inTodaysLines(lines), battleLines(lines)]), [copied, copied, copied, copied]);
  // Its confusion comes between the ability and the move.
  const dizzy = [dance[0], '|-end|p2a: O|confusion', '|move|p2a: O|Revelation Dance||[still]', '|-fail|p2a: O'], spun = dizzy.with(2, `${dizzy[2]}|[from] ability: Dancer`);
  assert.deepEqual([dizzy, spun].flatMap(lines => [inTodaysLines(lines), battleLines(lines)]), [spun, spun, spun, spun]);
  // An Ally Switch beside one that has fallen names itself since 20 February 2024.
  const alone = (day, fell, said) => [`|t:|${Date.parse(day) / 1000}`, '|faint|p2b: U', ...fell, '|move|p2a: C|Ally Switch||[still]', `|-fail|p2a: C${said}`];
  for (const [day, fell, now] of [['2023-12-18', [], '|move: Ally Switch'], ['2023-12-18', ['|switch|p2b: V|Clodsire, F|100/100'], ''], ['2024-03-01', [], '']]) {
    assert.deepEqual(inTodaysLines(alone(day, fell, '')), alone(day, fell, now));
  }
  // A preview said who holds an item.
  assert.deepEqual(inTodaysLines(['|poke|p1|Cacturne, M|item', '|poke|p1|Jirachi|']), ['|poke|p1|Cacturne, M|', '|poke|p1|Jirachi|']);
  // Nor is one that a Taunt kept it from.
  const refused = [dance[0], '|cant|p2a: O|move: Taunt|Dragon Dance', '|move|p2a: O|Air Cutter|p1a: T'], kept = refused.with(1, `${refused[1]}|[from] ability: Dancer`);
  assert.deepEqual([refused, kept].flatMap(lines => [inTodaysLines(lines), battleLines(lines)]), [kept, kept, kept, kept]);
  // What a copied ability did was told before the ability itself until August 2025.
  const copy = ['|switch|p2a: G|Gardevoir, M|100/100', '|-activate|p2a: G|ability: Supreme Overlord', '|-start|p2a: G|fallen2|[silent]', '|-ability|p2a: G|Supreme Overlord|Trace|[from] ability: Trace|[of] p1a: K'];
  assert.deepEqual(inTodaysLines(copy), [copy[0], copy[3], copy[1], copy[2]]);
  // Whoever took over for a player wins under a name that the side did not start with.
  const took = ['|player|p1|Ann|1|', '|player|p2|Ben|2|', '|player|p1|', '|player|p1|Cat|3|', '|-sidestart|p1: Cat|Spikes', '|win|Cat'];
  assert.deepEqual(inTodaysLines(took), [...took.slice(0, 4), '|-sidestart|p1: Ann|Spikes', '|win|Ann']);
  assert.deepEqual(inTodaysLines(took.with(5, '|win|Ben')).at(-1), '|win|Ben');
  // As a fifth move it would hide which Pokemon was banned since.
  const danced = ['|gen|9', '|tier|[Gen 9] Doubles OU', '|poke|p2|Oricorio-Pom-Pom, M|', '|poke|p2|Espathra, M|', '|switch|p2a: O|Oricorio-Pom-Pom, M|100/100',
    ...['Taunt', 'Tailwind', 'Protect', 'Icy Wind'].map(move => `|move|p2a: O|${move}|p1a: T`), ...dance];
  assert.equal(replaySource({ log: danced.join('\n') }).formatid, 'gen9doublesou@@@+pokemon:espathra');
  console.log('PASS: an older log is read as Showdown prints it today.');
}

// Gen 3 tells no more of a Skill Swap than who it was with, and told both abilities until 2025.
if (mine()) {
  const lines = ['|gen|3', '|move|p1a: B|Skill Swap|p2a: C'], ice = '|move|p2a: C|Ice Beam|p1a: B';
  const today = [...lines, '|-activate|p1a: B|Skill Swap|||[of] p2a: C', ice];
  assert.deepEqual(inTodaysLines(today), today);
  assert.deepEqual(inTodaysLines([...lines, '|-activate|p1a: B|move: Skill Swap', '|-endability|p1a: B|Insomnia|[from] move: Skill Swap',
    '|-endability|p2a: C|Natural Cure|[from] move: Skill Swap', ice]), today);

  // For a time, a Mummy told of both the new ability and the old one, a line each.
  const mummy = '|-activate|p2a: C|ability: Mummy|Intimidate|[of] p1a: L';
  assert.deepEqual(inTodaysLines(['|-ability|p1a: L|Mummy|Intimidate|[from] ability: Mummy|[of] p2a: C', mummy]), battleLines([mummy]));

  // A room can be given its tournament's name after the battle began.
  const rated = ['|gen|3', '|rated|', '|start', '|turn|1'];
  assert.deepEqual(inTodaysLines([...rated, '|rated|Smogon Premier League', ice]), [...rated, ice]);
}

// Quick Claw was allowed until 12 June 2026. Only an order that no usual Speeds give tells of one: not two as fast as
// one another, a Swift Swim to the end of the rain's last turn, a paralysis or a move that comes first by itself.
if (mine()) {
  const then = (lines, day) => ['|tier|[Gen 3] OU', `|t:|${Date.parse(day) / 1000}`, ...lines];
  const met = ([one, other], ...rest) => ['|start', `|switch|p1a: A|${one}|100/100`, `|switch|p2a: B|${other}|100/100`, '|turn|1', ...rest.flat()];
  const acts = (...order) => [...order.map(([who, move = 'Toxic']) => `|move|${who}|${move}|`), '|upkeep', '|turn|2'], [first, second] = ['p1a: A', 'p2a: B'];
  const poisoned = ['|-damage|p1a: A|50/100 psn|[from] psn', '|-heal|p2a: B|50/100|[from] item: Leftovers', '|upkeep', '|turn|2'];
  const sung = (...order) => [...order.map(who => `|-start|${who}|perish3|[silent]`), ...order.map(who => `|-start|${who}|perish3`), '|upkeep', '|turn|2'], sped = ['|-ability|p1a: A|Speed Boost|boost', '|-boost|p1a: A|spe|1'];
  const slow = met(['Torkoal', 'Gengar'], acts([first], [second])), allowed = (lines, day = '2026-06-01') => formatWhenPlayed('gen3ou', then(lines, day)).includes('+item:quickclaw');
  assert.equal(formatWhenPlayed('gen3ou', then(slow, '2026-06-01')), 'gen3ou@@@+item:quickclaw');
  assert.deepEqual([
    allowed(slow, '2026-06-20'), allowed(met(['Torkoal', 'Gengar'], acts([second], [first]))), allowed(met(['Torkoal', 'Gengar'], acts([first, 'Quick Attack'], [second]))),
    allowed(met(['Torkoal', 'Gengar'], ['|-status|p2a: B|par', '|upkeep', '|turn|2'], acts([first], [second]))),
    allowed(met(['Swampert', 'Milotic'], acts([first], [second]), acts([second], [first]))), allowed(met(['Swampert', 'Milotic'], acts([first], [second]), acts([second]).slice(0, 1), poisoned)),
    allowed(met(['Swampert', 'Milotic'], acts([second], [first]).slice(0, 2), poisoned)),
    allowed(met(['Ludicolo', 'Starmie'], ['|-weather|RainDance'], acts([first], [second]))), allowed(met(['Ludicolo', 'Starmie'], acts([first], [second]))),
    allowed(met(['Ludicolo', 'Starmie'], ['|-weather|RainDance'], acts([first], [second]).slice(0, 2), ['|-weather|none', '|-heal|p1a: A|50/100|[from] item: Leftovers', '|-heal|p2a: B|50/100|[from] item: Leftovers'])),
    allowed(met(['Torkoal', 'Starmie'], ['|faint|p1a: A', '|faint|p2a: B', '|switch|p1a: C|Zapdos|100/100', '|switch|p2a: D|Zapdos|100/100'])),
    // What the first of the two walks into, or brings, stands between them.
    ...['|-damage|p1a: C|88/100|[from] Spikes', '|-weather|Sandstorm|[from] ability: Sand Stream|[of] p1a: C'].map(line =>
      allowed(met(['Torkoal', 'Starmie'], ['|faint|p1a: A', '|faint|p2a: B', '|switch|p1a: C|Tyranitar, M|100/100', line, '|switch|p2a: D|Zapdos|100/100']))),
    // Without its IV in Speed the slowest Tyranitar would come after the fastest Trapinch, but nobody lowers that.
    allowed(met(['Trapinch', 'Tyranitar'], acts([first], [second]))), allowed(met(['Trapinch', 'Snorlax'], acts([first], [second]))),
    // The count of a Perish Song goes by Speed too, by what it was before a Speed Boost of the same turn's end.
    allowed(met(['Torkoal', 'Gengar'], sung(first, second))), allowed(met(['Torkoal', 'Gengar'], sung(second, first))),
    allowed(met(['Ninjask', 'Aerodactyl'], sped, sung(second, first))), allowed(met(['Ninjask', 'Aerodactyl'], sped, sung(second, first), sped, sung(second, first))),
    // Whatever a Ninjask had chosen before the Encore would have come first. A Gengar can have chosen a Focus Punch.
    ...['Ninjask', 'Gengar'].map(other => allowed(met(['Torkoal', other], acts([first, 'Encore'], [second, 'Protect']).toSpliced(1, 0, '|-start|p2a: B|Encore')))),
    // One that fell before it could act had chosen one of its moves: once all four are known, that has a place too.
    ...[['Surf', 'Recover', 'Psychic', 'Ice Beam'], ['Surf', 'Recover', 'Psychic'], ['Surf', 'Recover', 'Psychic', 'Focus Punch']].map(moves =>
      allowed(met(['Torkoal', 'Starmie'], ...moves.map(move => acts([second, move])), [`|move|${first}|Toxic|`, `|faint|${second}`]))),
  ], [false, false, false, false, false, false, true, false, false, false, true, true, true, true, false, true, false, false, true, true, false, true, false, false]);
  console.log('PASS: an order that no usual Speeds give tells of a Quick Claw where one was allowed.');
}

// HP as it was printed: exactly for both sides until November 2023, and in the spring of
// 2026 rounded down with a half and a fifth marked, for some days in every format.
if (mine()) {
  const packed = species => Teams.pack([{ species, ability: Dex.species.get(species).abilities[0], moves: ['Hidden Power Grass', 'Surf'], nature: 'Hardy', level: 100, evs: { hp: 40 } }]);
  const play = (formatid) => {
    const battle = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: packed('Starmie') }, p2: { name: 'B', team: packed('Swampert') } });
    battle.makeChoices('move 2', 'move 2');
    for (const [{ active: [pokemon] }, parts] of [[battle.p1, [1, 2]], [battle.p2, [1, 5]]]) {
      pokemon.sethp(Math.floor(pokemon.maxhp * parts[0] / parts[1]) + 1);
      battle.add('-damage', pokemon, pokemon.getHealth);
    }
    const shown = extractChannelMessages(battle.log.join('\n'), [0, 1, -1]);
    battle.destroy();
    return shown;
  };
  const then = (lines, day) => ['|tier|[Gen 3] OU', `|t:|${Date.parse(day) / 1000}`, ...lines];
  const views = play('gen3ou');
  assert.deepEqual([0, 1, -1].map(channel => channelOf(views[channel])), [0, 1, -1]);
  const down = formatWhenPlayed('gen3ou', then(views[0], '2026-04-28T09:29:07Z')), marked = play(down)[0];
  assert.equal(formatWhenPlayed('gen3ou', then(views[0], '2026-05-10')), 'gen3ou');
  assert.equal(formatWhenPlayed('gen3ou', then(marked, '2026-05-02')), down);
  assert.equal(formatWhenPlayed('gen3ou', then([...views[0], '|-damage|p1a: A|50/100'], '2026-04-28')), 'gen3ou');
  // Without a mark, what a sixteenth, an eighth or a sixth leaves of full HP shows it.
  const off = (left, day, id) => formatWhenPlayed('gen3ou', then(['|switch|p1a: A|Starmie|100/100', `|-damage|p1a: A|${left}/100|[from] Spikes`], day), id);
  // Where nothing does, it is the minute it was played and the server.
  assert.deepEqual(['2026-04-25T22:37Z', '2026-04-25T22:41Z', '2026-05-01T18:30Z', '2026-05-01T18:35Z'].map(day => off(94, day, 'gen3ou-1')), ['gen3ou', down, down, 'gen3ou']);
  assert.deepEqual([off(94, '2026-04-28', 'smogtours-gen3ou-1'), off(94, '2026-05-03', 'smogtours-gen3ou-1'), off(94, '2026-04-26', 'smogtours-gen3ou-1'), off(94, '2026-04-28', 'rom-gen3ou-1')], [down, down, 'gen3ou', 'gen3ou']);
  // So does the half that a move like Super Fang leaves of it.
  const half = (left, move = 'Super Fang') => formatWhenPlayed('gen3ou', then(['|switch|p1a: A|Starmie|100/100', `|move|p2a: B|${move}|p1a: A`, `|-damage|p1a: A|${left}/100`], '2026-04-28')) === down;
  assert.deepEqual([half(51), half(51, 'Surf')], [false, true]);
  assert.deepEqual([off(93, '2026-05-02'), off(94, '2026-05-02'), off(94, '2026-04-28'), off(88, '2026-04-28'), off(87, '2026-05-10')], [down, 'gen3ou', down, 'gen3ou', 'gen3ou']);
  assert.deepEqual([marked.at(-2), marked.at(-1), views[0].at(-2), views[0].at(-1)].map(line => line.split('|')[3]), ['50/100g', '20/100y', '51/100', '21/100']);
  // Exactly 7% was printed as 8 until 25 June 2025, and a few others like it.
  const whole = (formatid) => {
    const battle = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: packed('Starmie') }, p2: { name: 'B', team: packed('Swampert') } });
    const { active: [pokemon] } = battle.p1, shown = [];
    pokemon.maxhp = 300;
    for (const hp of [21, 22, 84, 87, 165, 168, 300]) { pokemon.hp = hp; shown.push(pokemon.getHealth().shared); }
    battle.destroy();
    return shown.map(token => parseInt(token, 10));
  };
  const one = '|-damage|p1a: A|8/100|[from] Sandstorm', sooner = formatWhenPlayed('gen3ou', then([...views[0], one], '2025-06-20'));
  assert.deepEqual([then([...views[0], one], '2025-06-28'), then([...views[0], one.replace('8/', '9/')], '2025-06-20')].map(lines => formatWhenPlayed('gen3ou', lines)), ['gen3ou', 'gen3ou']);
  assert.deepEqual([whole('gen3ou'), whole(sooner)], [[7, 8, 28, 29, 55, 56, 100], [8, 8, 29, 29, 56, 57, 100]]);
  // Which maxima print a log goes by the same rule. Toxic takes a sixteenth more every time: of these maxima
  // only 300 goes down to 21 HP, shown as 8% then and as 7% now.
  const learnt = new Map(), poisoned = ['|switch|p1a: A|Aerodactyl, F|100/100', '|-damage|p1a: A|25/100', '|-status|p1a: A|tox', '|-damage|p1a: A|19/100 tox|[from] psn', '|-damage|p1a: A|8/100 tox|[from] psn'];
  for (const [max, ...left] of [[315, 315, 296, 258], [361, 361, 339, 295], [388, 388, 364, 316]]) {
    learnShares(learnt, ['|switch|p1a: A|Aerodactyl, F|' + `${max}/${max}`, '|-status|p1a: A|tox', ...left.slice(1).map(hp => `|-damage|p1a: A|${hp}/${max} tox|[from] psn`)]);
  }
  const fits = formatid => {
    const wrong = unshownBy(formatid, { species: 'Aerodactyl', ability: 'Pressure', moves: ['Rest'], evs: {} }, learnt, { side: 'p1', name: 'A' }, [poisoned]);
    return Array.from({ length: 21 }, (_, i) => 284 + 4 * i).filter(max => !wrong(max));
  };
  assert.deepEqual([fits('gen3ou'), fits(sooner)], [[], [300]]);
  console.log('PASS: HP is read exactly, rounded up or rounded down, as the log printed it.');
}

// A Berry that Fling throws works on the one it hits, whose own item stays unknown.
if (mine()) {
  const formatid = 'gen9ou', set = (species, ability, item, move) => Teams.pack([{ species, ability, item, moves: [move], nature: 'Hardy', level: 100, evs: { hp: 252 } }]);
  for (const berry of ['Maranga Berry', 'Sitrus Berry', 'Lum Berry']) {
    const battle = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: set('Politoed', 'Damp', berry, 'Fling') }, p2: { name: 'B', team: set('Blissey', 'Natural Cure', '', 'Seismic Toss') } });
    for (const choice of ['team 1', 'move 1']) battle.makeChoices(choice, choice);
    const lines = extractChannelMessages(battle.log.join('\n'), [0])[0], [thrower, hit] = ['p1', 'p2'].map(side => setsFromLog(lines, side, formatid, { standIn: true }).sets[0]);
    battle.destroy();
    assert(lines.includes(`|-enditem|p1a: Politoed|${berry}|[from] move: Fling`));
    assert.deepEqual([thrower.item, thrower.boxes.item, hit.boxes.item], [berry, 'read', 'assumed']);
  }
  console.log('PASS: a thrown Berry was its thrower\'s.');
}

// What older logs print otherwise around other lines: each part of a battle played by
// the pinned Showdown is written as it was then, and read as it is now.
if (mine()) {
  const team = (...mons) => Teams.pack(mons.map(([species, ability, moves, item = '', level = 100]) => ({ species, ability, moves, level, item, gender: 'M', nature: 'Hardy', evs: { hp: 1 } })));
  const dated = (lines, day) => lines.map(line => line.startsWith('|t:|') ? `|t:|${Date.parse(day) / 1000}` : line);
  const play = (formatid, teams, ...choices) => {
    const battle = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    for (const both of choices) assert(battle.makeChoices(...both) !== false && battle.sides.every(side => !side.choice.error));
    const lines = extractChannelMessages(battle.log.join('\n'), [0])[0];
    battle.destroy();
    return dated(lines, '2025-01-01');
  };
  const read = lines => battleLines(replaySource({ log: lines.join('\n') }).lines);
  const check = (today, changes) => {
    const then = changes.reduce((log, [old, now]) => {
      const parts = `\n${log}\n`.split(`\n${now.join('\n')}\n`);
      assert.equal(parts.length, 2, now.join('\n'));
      return parts.join(`\n${old.join('\n')}\n`).slice(1, -1);
    }, today.join('\n'));
    assert.deepEqual(read(today), battleLines(today));
    assert.deepEqual(read(then.split('\n')), battleLines(today));
  };
  const scares = (user, foes) => [`|-ability|${user}|Intimidate|boost`, ...foes.map(foe => `|-unboost|${foe}|atk|1`)];

  const abilities = play('gen9doublescustomgame', [
    team(['Gallade', 'Trace', ['Skill Swap', 'Steel Beam']], ['Grafaiai', 'Prankster', ['Doodle', 'Splash', 'Night Slash']], ['Slowking', 'Oblivious', ['Chilly Reception']]),
    team(['Salamence', 'Intimidate', ['Entrainment', 'Splash'], '', 2], ['Falinks', 'Defiant', ['No Retreat', 'Splash'], '', 2],
      ['Passimian', 'Receiver', ['Splash'], '', 2], ['Cofagrigus', 'Mummy', ['Swagger'], 'Mirror Herb']),
  ], ['team 123', 'team 1234'], ['move 1 -2, move 1 2', 'move 1 1, move 1'], ['move 2 2, move 2', 'move 2, move 2'], ['', 'switch 3'],
  ['move 2 2, move 3 1', 'move 2, move 1'], ['switch 3', 'switch 4, pass'], ['move 1, move 3 1', 'move 1 2, pass']);
  const [gallade, grafaiai, slowking, salamence, falinks, passimian, cofagrigus] =
    ['p1a: Gallade', 'p1b: Grafaiai', 'p1a: Slowking', 'p2a: Salamence', 'p2b: Falinks', 'p2b: Passimian', 'p2a: Cofagrigus'];
  const doodled = (holder, old) => [
    [`|-endability|${holder}|${old}|[from] move: Doodle`, `|-ability|${holder}|Defiant|[from] move: Doodle`],
    [`|-ability|${holder}|Defiant|${old}|[from] move: Doodle`]];
  const defiant = [...scares(gallade, [salamence, falinks]), `|-ability|${falinks}|Defiant|boost`, `|-boost|${falinks}|atk|2`];
  const received = [...scares(passimian, [gallade, grafaiai]), `|-ability|${grafaiai}|Defiant|boost`, `|-boost|${grafaiai}|atk|2`];
  const cost = hp => `|-damage|${gallade}|${hp}|[from] steelbeam`;
  const herb = [`|-enditem|${cofagrigus}|Mirror Herb`, `|-boost|${cofagrigus}|atk|2|[from] item: Mirror Herb`];
  check(abilities, [
    [[...defiant, `|-ability|${gallade}|Intimidate|[from] ability: Trace|[of] ${salamence}`],
      [`|-ability|${gallade}|Intimidate|Trace|[from] ability: Trace|[of] ${salamence}`, ...defiant]],
    doodled(gallade, 'Intimidate'), doodled(grafaiai, 'Prankster'),
    [[`|-endability|${gallade}|Defiant|[from] move: Entrainment`, ...defiant, `|-ability|${gallade}|Intimidate|[from] move: Entrainment`],
      [`|-ability|${gallade}|Intimidate|Defiant|[from] move: Entrainment|[of] ${salamence}`, ...defiant]],
    [[`|-activate|${gallade}|move: Skill Swap|||[of] ${grafaiai}`],
      [`|-activate|${gallade}|Skill Swap|||[of] ${grafaiai}`, '|-hint|Skill Swap does not announce the abilities of the Pokémon when used between allies.']],
    [[`|-start|${falinks}|move: No Retreat`], [`|-activate|${falinks}|trapped`, `|-start|${falinks}|move: No Retreat`]],
    [[cost('138/277'), `|faint|${falinks}`], [`|faint|${falinks}`, cost('138/277')]],
    [[...received, `|-ability|${passimian}|Intimidate|[from] ability: Receiver|[of] ${salamence}`],
      [`|-ability|${passimian}|Intimidate|Receiver|[from] ability: Receiver|[of] ${salamence}`, ...received]],
    [[cost('0 fnt'), `|faint|${gallade}`, `|faint|${passimian}`], [`|faint|${passimian}`, cost('0 fnt'), `|faint|${gallade}`]],
    [[`|-activate|${cofagrigus}|ability: Mummy|Defiant|[of] ${grafaiai}`], [`|-activate|${cofagrigus}|ability: Mummy|${grafaiai}|[ability] Defiant`]],
    [[...herb, `|-start|${grafaiai}|confusion`], [`|-start|${grafaiai}|confusion`, ...herb]],
    [[`|move|${slowking}|Chilly Reception|${slowking}`, '|-weather|Snow'],
      [`|-prepare|${slowking}|Chilly Reception|[premajor]`, `|move|${slowking}|Chilly Reception|${slowking}`, '|-weather|Snowscape']],
  ]);
  // some of it goes by the day the battle was played
  const unannounced = abilities.filter(line => !line.startsWith('|-prepare|')), later = dated(unannounced, '2025-06-01');
  assert.deepEqual([read(unannounced), read(later)], [battleLines(abilities), battleLines(unannounced)]);

  const items = play('gen9doublescustomgame', [
    team(['Salamence', 'Intimidate', ['Splash']], ['Hitmonlee', 'Limber', ['Fake Out', 'Axe Kick'], 'Normal Gem']),
    team(['Blissey', 'Natural Cure', ['Splash'], 'Eject Pack'], ['Pincurchin', 'Electric Surge', ['Splash'], 'White Herb'], ['Iron Treads', 'Quark Drive', ['Protect'], 'Air Balloon']),
  ], ['team 12', 'team 123'], ['', 'switch 3'], ['move 1, move 1 2', 'move 1, move 1'], ['move 1, move 2 1', 'move 1, move 1']);
  const [blissey, pincurchin, treads, hitmonlee] = ['p2a: Blissey', 'p2b: Pincurchin', 'p2a: Iron Treads', 'p1b: Hitmonlee'];
  const [scare, first, second] = scares('p1a: Salamence', [blissey, pincurchin]), terrain = `|-fieldstart|move: Electric Terrain|[from] ability: Electric Surge|[of] ${pincurchin}`;
  const pack = `|-enditem|${blissey}|Eject Pack`, white = [`|-enditem|${pincurchin}|White Herb`, `|-clearnegativeboost|${pincurchin}|[silent]`];
  const drive = [`|-activate|${treads}|ability: Quark Drive`, `|-start|${treads}|quarkdrivedef`], balloon = `|-item|${treads}|Air Balloon`;
  check(items, [
    [[scare, first, pack, second, ...white, terrain], [scare, first, second, terrain, ...white, pack]],
    [[...drive, balloon], [balloon, ...drive]],
    [[`|-enditem|${hitmonlee}|Normal Gem|[from] gem`], [`|-enditem|${hitmonlee}|Normal Gem|[from] gem|[move] Fake Out`]],
    [[`|-damage|${hitmonlee}|121/241|[from] highjumpkick`], [`|-damage|${hitmonlee}|121/241|[from] axekick`]],
  ]);

  // A Red Card met the Eject Pack first, and the ability of the one that leaves ends after both.
  const [bolt, ace] = ['p1a: Raging Bolt', 'p2a: Cinderace'], card = `|-enditem|${ace}|Red Card|[of] ${bolt}`, packed = `|-enditem|${bolt}|Eject Pack`;
  check(play('gen9customgame', [team(['Raging Bolt', 'Protosynthesis', ['Draco Meteor'], 'Eject Pack'], ['Blissey', 'Natural Cure', ['Splash']]),
    team(['Cinderace', 'Blaze', ['Splash'], 'Red Card'])], ['team 12', 'team 1'], ['move 1', 'move 1']), [[[packed, card], [card, packed]]]);

  const swapped = [['|-activate|p1a: Runerigus|ability: Wandering Spirit|Supreme Overlord|Wandering Spirit|[of] p2a: Kingambit'],
    ['|-activate|p2a: Kingambit|Skill Swap|Wandering Spirit|Supreme Overlord|[of] p1a: Runerigus']];
  const kingambit = team(['Kingambit', 'Supreme Overlord', ['Iron Head']]), runerigus = level => ['Runerigus', 'Wandering Spirit', ['Splash'], '', level];
  const swap = play('gen9customgame', [team(runerigus(100)), kingambit], ['team 1', 'team 1'], ['move 1', 'move 1']);
  check(swap, [swapped]);
  // For a time the ability each of the two got was told of as well.
  check(swap, [[['|-ability|p2a: Kingambit|Wandering Spirit|Supreme Overlord|[from] ability: Wandering Spirit|[of] p1a: Runerigus', ...swapped[0],
    '|-ability|p1a: Runerigus|Supreme Overlord|Wandering Spirit|[from] ability: Wandering Spirit'], swapped[1]]]);
  // Knocked out by that hit, it was told nothing of the fallen it now counts.
  check(play('gen9customgame', [team(['Caterpie', 'Run Away', ['Splash'], '', 1], runerigus(1)), kingambit], ['team 12', 'team 1'], ['move 1', 'move 1'], ['switch 2', ''], ['move 1', 'move 1']),
    [[swapped[0], [...swapped[1], '|-activate|p1a: Runerigus|ability: Supreme Overlord', '|-start|p1a: Runerigus|fallen1|[silent]']]]);

  // A Taunt kept it from the Chilly Reception that is announced all the same today.
  const taunted = '|cant|p1a: Slowking|move: Taunt|Chilly Reception';
  check(play('gen9customgame', [team(['Slowking', 'Own Tempo', ['Chilly Reception', 'Splash']]), team(['Weavile', 'Pressure', ['Taunt']])],
    ['team 1', 'team 1'], ['move 1', 'move 1']), [[[taunted], ['|-prepare|p1a: Slowking|Chilly Reception|[premajor]', taunted]]]);

  const [arcanine, tyranitar, gengar] = ['p1a: Arcanine', 'p2a: Tyranitar', 'p1a: Gengar'];
  const sand = `|-weather|Sandstorm|[from] ability: Sand Stream|[of] ${tyranitar}`, wary = scares(arcanine, [tyranitar]);
  const gen3 = play('gen3customgame', [
    team(['Forretress', 'Sturdy', ['Spikes', 'Explosion']], ['Arcanine', 'Intimidate', ['Knock Off'], '', 5], ['Gengar', 'Levitate', ['Destiny Bond'], '', 70]),
    team(['Skarmory', 'Keen Eye', ['Spikes'], '', 5], ['Tyranitar', 'Sand Stream', ['Light Screen', 'Pursuit', 'Crunch'], 'Leftovers'], ['Celebi', 'Natural Cure', ['Splash']]),
  ], ['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'switch 2'], ['move 1', 'move 1'], ['switch 3', 'move 2'], ['move 1', 'move 3']);
  const [dog, rock] = [[`|switch|${arcanine}|Arcanine, L5, M|25/25`, `|-damage|${arcanine}|22/25|[from] Spikes`],
    [`|switch|${tyranitar}|Tyranitar, M|341/341`, `|-damage|${tyranitar}|299/341|[from] Spikes`]];
  const knocked = `|-enditem|${tyranitar}|Leftovers|[from] move: Knock Off`, late = '|-hint|Previously chosen switches continue in Gen 2-4 after a Pursuit target faints.';
  check(gen3, [
    [[dog[0], rock[0], rock[1], sand, dog[1], ...wary], [...dog, ...rock, sand, ...wary]],
    [['|-sidestart|p2: B|Light Screen'], ['|-sidestart|p2: B|move: Light Screen']],
    [[knocked, "|-hint|In Gens 3-4, Knock Off only makes the target's item unusable; it cannot obtain a new item."], [`${knocked}|[of] ${arcanine}`]],
    [['|upkeep', '|-hint|If you want to tie earlier, consider using `/offertie`.', '|turn|2'], ['|upkeep', '|turn|2']],
    [[late, `|faint|${arcanine}`], [`|faint|${arcanine}`, late]],
    [[`|faint|${gengar}`, `|-activate|${gengar}|move: Destiny Bond`, `|faint|${tyranitar}`],
      [`|-activate|${gengar}|move: Destiny Bond`, `|faint|${gengar}`, `|faint|${tyranitar}`]],
  ]);
  const grudge = '|-activate|p2a: Suicune|move: Grudge|Surf', burnt = '|faint|p1a: Ninetales';
  check(play('gen3customgame', [team(['Ninetales', 'Flash Fire', ['Grudge'], '', 60]), team(['Suicune', 'Pressure', ['Surf'], 'Mystic Water', 67])], ['move 1', 'move 1']),
    [[[burnt, grudge], [grudge, burnt]]]);
  // Where both bring the same weather, the first one to enter now starts it before the other, which could be the faster one.
  const both = ['p2a', 'p1a'].map(at => `|switch|${at}: Tyranitar|Tyranitar, M|341/341`), storm = at => `|-weather|Sandstorm|[from] ability: Sand Stream|[of] ${at}: Tyranitar`;
  check(play('gen3customgame', [team(['Forretress', 'Sturdy', ['Explosion']], ['Tyranitar', 'Sand Stream', ['Splash']]), team(['Abra', 'Synchronize', ['Splash']], ['Tyranitar', 'Sand Stream', ['Splash']])],
    ['move 1', 'move 1'], ['switch 2', 'switch 2']), [[[...both, storm('p1a')], [both[0], storm('p2a'), both[1]]]]);
  // Whoever the Spikes knock out faints before the next one enters, which is too late for that where it was the last one.
  const [ghost, bird] = [['|switch|p2a: Shedinja|Shedinja, M|1/1', '|-damage|p2a: Shedinja|0 fnt|[from] Spikes'], '|switch|p1a: Aerodactyl|Aerodactyl, M|301/301'];
  const spiked = (...third) => play('gen3customgame', [team(['Forretress', 'Sturdy', ['Spikes', 'Explosion']], ['Aerodactyl', 'Rock Head', ['Splash']]),
    team(['Abra', 'Synchronize', ['Splash']], ['Shedinja', 'Wonder Guard', ['Splash']], ...third)], ['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'switch 2'], ...third.map(() => ['', 'switch 3']));
  check(spiked(), [[[ghost[0], bird, ghost[1]], ghost]]);
  const heir = ['|switch|p2a: Chansey|Chansey, M|641/641', '|-damage|p2a: Chansey|561/641|[from] Spikes'], stamp = `|t:|${Date.parse('2025-01-01') / 1000}`;
  check(spiked(['Chansey', 'Natural Cure', ['Splash']]), [[[ghost[0], bird, ghost[1], '|faint|p2a: Shedinja', '|', stamp, ...heir], [...ghost, '|faint|p2a: Shedinja', '|', stamp, ...heir, bird]]]);
  // The Intimidate of whoever takes its place waits for the other one to come in as well.
  const [dragon, feared] = ['|switch|p2a: Salamence|Salamence, M|331/331', scares('p2a: Salamence', ['p1a: Aerodactyl'])];
  check(spiked(['Salamence', 'Intimidate', ['Splash']]), [[[ghost[0], bird, ghost[1], '|faint|p2a: Shedinja', '|', stamp, dragon, ...feared], [...ghost, '|faint|p2a: Shedinja', '|', stamp, dragon, bird, ...feared]]]);
  // A White Herb undid what a Baton Pass brought before the ability of the one that got it.
  const passed = '|switch|p1a: Salamence|Salamence, M|331/331|[from] Baton Pass', undid = ['|-enditem|p1a: Salamence|White Herb', '|-clearnegativeboost|p1a: Salamence|[silent]'], scared = scares('p1a: Salamence', ['p2a: Aerodactyl']);
  check(play('gen3customgame', [team(['Umbreon', 'Synchronize', ['Baton Pass']], ['Salamence', 'Intimidate', ['Splash'], 'White Herb']), team(['Aerodactyl', 'Rock Head', ['Tail Whip']])],
    ['move 1', 'move 1'], ['switch 2', '']), [[[passed, ...undid, ...scared], [passed, ...scared, ...undid]]]);
  const [gone, slept] = [[`|switch|${gengar}|Gengar, L70, M|185/185`], [`|cant|${tyranitar}|slp`]];
  check(play('gen3customgame', [team(['Vileplume', 'Chlorophyll', ['Spore']], ['Gengar', 'Levitate', ['Splash'], '', 70]), team(['Tyranitar', 'Sand Stream', ['Pursuit']])],
    ['move 1', 'move 1'], ['switch 2', 'move 1']), [[['|-activate|p1a: Vileplume|move: Pursuit', ...slept, ...gone], [...gone, ...slept]]]);
  // What a future move knocks out faints when the turn is over, or sooner where an effect still runs.
  const doomed = (...last) => play('gen3customgame', [team(['Jirachi', 'Serene Grace', ['Doom Desire', 'Splash']]), team(['Skarmory', 'Keen Eye', ['Splash', 'Protect'], '', 20], ['Celebi', 'Natural Cure', ['Splash']])],
    ['move 1', 'move 1'], ['move 2', 'move 1'], ...last);
  const ending = ['|upkeep', '|faint|p2a: Skarmory'];
  check(doomed(['move 2', 'move 1']), [[ending.toReversed(), ending]]);
  assert(doomed(['move 2', 'move 2']).join('\n').includes(ending.toReversed().join('\n')));
  check(doomed(['move 2', 'move 2']), []);
  const shiny = ['|tier|[Gen 9 Champions] OU', '|poke|p1|Gyarados, L50, M, shiny|', '|poke|p2|Gyarados, L50, M|', '|start', '|switch|p1a: J|Gyarados, L50, M, shiny|100/100', '|switch|p2a: K|Gyarados, L50, M|100/100'];
  check(dated(['|t:|1', ...shiny], '2026-04-13'), [[[shiny[1].replace(', shiny', '')], [shiny[1]]]]);
  check(play('gen3customgame', [team(['Arcanine', 'Intimidate', ['Splash']]), team(['Tyranitar', 'Sand Stream', ['Splash']])]), [[[...wary, sand], [sand, ...wary]]]);
  console.log('PASS: abilities, items, costs and announcements of older logs are read in the order Showdown prints today.');
}

// A replay is read under today's rules, with only the bans lifted that a
// public line shows were made after it. The battle rebuilt from it is played
// and validated under the same rules.
if (mine()) {
  const cnd = 'gen9championsnationaldex';
  const starmie = ['|poke|p1|Starmie|', '|poke|p2|Garchomp|', '|switch|p1a: J|Starmie|100/100'];
  assert.equal(formatWhenPlayed(cnd, starmie), cnd);
  const mega = formatWhenPlayed(cnd, [...starmie, '|-mega|p1a: J|Starmie|Starminite']);
  assert.equal(mega, cnd + '@@@+pokemon:starmiemega');
  assert.equal(formatWhenPlayed(cnd, ['|poke|p1|Pheromosa|', '|poke|p2|Lugia|']), cnd + '@@@+pokemon:pheromosa,+pokemon:lugia');
  // a forme it cannot turn into says nothing of it
  assert.equal(formatWhenPlayed(cnd, ['|poke|p1|Urshifu, F|', '|switch|p1a: J|Urshifu, F|100/100']), cnd + '@@@+pokemon:urshifu');
  assert.equal(formatWhenPlayed(cnd, ['|poke|p1|Urshifu-Rapid-Strike, F|', '|switch|p1a: J|Urshifu-Rapid-Strike, F|100/100']), cnd);
  // a clause or an item it was played without: rain lasts five turns by itself
  const ended = ['|upkeep', '|turn|2'], ou = 'gen9championsou';
  const rain = turns => ['|-weather|RainDance|[from] ability: Drizzle|[of] p1a: J',
    ...Array(turns).fill(['|-weather|RainDance|[upkeep]', ...ended]).flat(), '|-weather|none'];
  assert.equal(formatWhenPlayed(ou, rain(4)), ou);
  assert.equal(formatWhenPlayed(ou, rain(5)), ou + '@@@+item:damprock');
  const screen = turns => ['|-sidestart|p1: A|Reflect', ...Array(turns).fill(ended).flat(), '|-sideend|p1: A|Reflect'];
  assert.equal(formatWhenPlayed(ou, screen(4)), ou);
  assert.equal(formatWhenPlayed(ou, screen(7)), ou + '@@@+item:lightclay');
  assert.equal(formatWhenPlayed('gen9ou', screen(7)), 'gen9ou');
  // An event gives a male Terapagos. In its first days it could be female.
  const turtle = gender => formatWhenPlayed('gen9ou', [`|poke|p1|Terapagos, ${gender}|`, `|switch|p1a: J|Terapagos, ${gender}|100/100`, '|move|p1a: J|Rapid Spin|p2a: K']);
  assert.deepEqual(['M', 'F'].map(turtle), ['gen9ou@@@+pokemon:terapagos', 'gen9ou@@@+pokemon:terapagos,!obtainablemisc']);
  // Nor was a Latias always female.
  assert.deepEqual(['F', 'M'].map(gender => formatWhenPlayed('gen9nationaldex', [`|poke|p1|Latias, ${gender}|`, '|poke|p2|Blissey, F|'])), ['gen9nationaldex', 'gen9nationaldex@@@!obtainablemisc']);
  // An Iron Boulder could be shiny. It is refused whatever move it is asked about with, so it need not have shown one.
  const boulder = shiny => formatWhenPlayed('gen9nationaldex', ['|poke|p1|Iron Boulder|', '|poke|p2|Blissey, F|', `|switch|p1a: J|Iron Boulder${shiny}|100/100`]);
  assert.deepEqual(['', ', shiny'].map(boulder), ['gen9nationaldex', 'gen9nationaldex@@@!obtainablemisc']);
  // A Ditto that copied one shows its moves as well, a banned one among them.
  assert.equal(formatWhenPlayed('gen9ou', ['|poke|p1|Blissey, F|', '|poke|p2|Ditto|', '|switch|p1a: J|Blissey, F|100/100', '|switch|p2a: K|Ditto|100/100',
    '|-transform|p2a: K|p1a: J|[from] ability: Imposter', '|move|p2a: K|Tera Blast|p1a: J']), 'gen9ou@@@+move:terablast');
  const doubles = 'gen9doublesou', team = Teams.pack([{ species: 'Ditto', ability: 'Limber', moves: ['Transform'] }]);
  const rules = new Battle({ formatid: doubles, p1: { name: 'A', team }, p2: { name: 'B', team } }).log.filter(line => line.startsWith('|rule|'));
  assert.equal(formatWhenPlayed(doubles, rules), doubles);
  assert.equal(formatWhenPlayed(doubles, [...rules.filter(line => !line.includes('Evasion Abilities')), '|rule|Sleep Clause Mod: Limit one foe put to sleep']),
    doubles + '@@@!evasionabilitiesclause,sleepclausemod');
  // One clause can stand for three, of which the log lists two.
  const early = ['Species Clause', 'Item Clause', 'Sleep Moves Clause', 'OHKO Clause', 'Endless Battle Clause', 'Evasion Items Clause', 'Evasion Moves Clause'];
  const lifted = formatWhenPlayed(ou, early.map(rule => `|rule|${rule}: `));
  assert.equal(lifted, ou + '@@@!evasionclause,evasionitemsclause,evasionmovesclause');
  assert.deepEqual(['evasionclause', 'evasionabilitiesclause', 'evasionmovesclause'].map(id =>
    Dex.formats.getRuleTable(Dex.formats.get(lifted)).has(id)), [false, false, true]);
  assert.deepEqual(replaySource({ log: '|tier|[Gen 9] OU\n|turn|1\n|faint|p1a: J\n|win|B\n|upkeep' }).lines.slice(1), ['|turn|1', '|faint|p1a: J', '|win|B']);
  // a banned ability or item it shows, a species with no other ability, and a clause that prints no line
  const shows = (id, mon, ...lines) => formatWhenPlayed(id, ['|poke|p1|' + mon + '|', '|poke|p2|Blissey, F|', '|switch|p1a: J|' + mon + '|100/100', ...lines]);
  assert.equal(shows('gen9ou', 'Glaceon, M', '|-ability|p1a: J|Snow Cloak'), 'gen9ou@@@+ability:snowcloak');
  assert.equal(shows('gen9ou', 'Glaceon, M', '|-enditem|p1a: J|Razor Fang|[from] move: Knock Off|[of] p2a: K'), 'gen9ou@@@+item:razorfang');
  assert.equal(shows('gen9ou', 'Glaceon, M', '|-ability|p1a: J|Levitate'), 'gen9ou');
  assert.equal(shows('gen3ou', 'Exploud, M', '|move|p1a: J|Earthquake|p2a: K'), 'gen3ou@@@+ability:soundproof');
  assert.equal(shows('gen3ou', 'Electrode', '|move|p1a: J|Thunderbolt|p2a: K'), 'gen3ou');
  assert.equal(shows('gen3ou', 'Dugtrio, M', '|move|p1a: J|Sand Attack|p2a: K'), 'gen3ou@@@!accuracytrapclause');
  assert.equal(shows('gen3ou', 'Dugtrio, M', '|move|p1a: J|Earthquake|p2a: K'), 'gen3ou');
  // a preview where the format has none
  assert.equal(formatWhenPlayed('gen3ou', ['|clearpoke', '|poke|p1|Bayleef, M|item', '|teampreview']), 'gen3ou@@@teampreview');
  assert.equal(formatWhenPlayed('gen9ou', ['|clearpoke', '|poke|p1|Blissey, F|', '|teampreview']), 'gen9ou');
  // a banned move of one that may be a disguised Zoroark, whichever of the two it was
  assert.equal(formatWhenPlayed('gen9ou', ['|poke|p1|Glimmora, F|', '|poke|p1|Zoroark-Hisui, F|', '|poke|p2|Blissey, F|',
    '|switch|p1a: Glimmora|Glimmora, F|100/100', '|move|p1a: Glimmora|Tera Blast|p2a: K']), 'gen9ou@@@+move:terablast');
  // clauses that come with a number, a team that broke one on teams (only with what it showed), and every forme of a wildcard that is banned today
  const limits = [...rules, '|rule|Item Clause: Limit 1 of each item', '|rule|2 Ability Clause: Limit 2 of each ability'];
  assert.equal(formatWhenPlayed(doubles, limits), doubles + '@@@itemclause=1,abilityclause=2');
  assert.equal(Dex.formats.getRuleTable(Dex.formats.get(formatWhenPlayed(doubles, limits))).valueRules.get('abilityclause'), '2');
  const passed = (...moves) => shows('gen3ou', 'Smeargle, M', ...['Baton Pass', ...moves].map(move => `|move|p1a: J|${move}|p2a: K`));
  assert.deepEqual([passed('Spore'), passed('Belly Drum', 'Recycle')], ['gen3ou', 'gen3ou@@@!oneboostpasserclause']);
  assert.equal(formatWhenPlayed(doubles, ['|poke|p1|Urshifu-*, F|', '|poke|p2|Blissey, F|']), doubles + '@@@+pokemon:urshifu,+pokemon:urshifurapidstrike');
  // a banned move that only its Z-Move shows
  assert.equal(shows('gen9nationaldex', 'Drapion, M', '|-zpower|p1a: J', '|move|p1a: J|Z-Acupressure|p1a: J|[anim]Acupressure'), 'gen9nationaldex@@@+move:acupressure');
  // a move that its species learned then, unless one of two with an Illusion can have been the one that used it
  assert.equal(shows('gen9nationaldex', 'Meowstic, M', '|move|p1a: J|Extrasensory|p2a: K'), 'gen9nationaldex@@@!obtainablemoves');
  assert.equal(shows('gen9nationaldex', 'Meowstic, M', '|move|p1a: J|Psychic|p2a: K'), 'gen9nationaldex');
  const plots = (...hidden) => formatWhenPlayed('gen9nationaldex', ['|poke|p1|Heatran, M|', ...hidden.map(mon => `|poke|p1|${mon}, M|`), '|poke|p2|Blissey, F|',
    '|switch|p1a: Heatran|Heatran, M|100/100', '|move|p1a: Heatran|Nasty Plot|p1a: Heatran']);
  assert.deepEqual([plots(), plots('Zoroark'), plots('Zorua', 'Zoroark-Hisui')], ['gen9nationaldex@@@!obtainablemoves', 'gen9nationaldex', 'gen9nationaldex']);
  assert.equal(formatWhenPlayed(cnd, [...starmie, '|move|p1a: J|Behemoth Bash|p2a: T']), cnd + '@@@!obtainablemoves');
  // VGC keeps its own regulations
  assert.equal(formatWhenPlayed('gen9championsvgc2026regmd', ['|poke|p1|Pheromosa|']), 'gen9championsvgc2026regmd');
  assert(expandedFormat(mega) && replayFormat(mega) && closedPlayerView(mega, 1));
  assert.deepEqual(formatGuesses(mega, '2026-12-19'), formatGuesses(cnd, '2026-12-19'));
  assert.deepEqual(trainingFor(mega), trainingFor(cnd));

  const formatid = 'gen9ou@@@+pokemon:roaringmoon,+move:yawn';
  const teams = [
    [{ species: 'Roaring Moon', ability: 'Protosynthesis', item: 'Booster Energy', nature: 'Jolly',
      evs: { atk: 252, spd: 4, spe: 252 }, moves: ['Dragon Dance', 'Crunch'] }],
    [{ species: 'Dondozo', ability: 'Unaware', item: 'Leftovers', gender: 'M', nature: 'Impish',
      evs: { hp: 252, def: 252, spd: 4 }, moves: ['Yawn', 'Wave Crash'] }],
  ].map((team, i) => checkedTeam(formatid, team, sides[i]));
  const game = await playInput([
    '>start ' + JSON.stringify({ formatid, seed: '1,2,3,4' }),
    ...teams.map((team, i) => '>player ' + sides[i] + ' ' + JSON.stringify({ name: 'AB'[i], team: Teams.pack(team) })),
    '>p1 team 1', '>p2 team 1', '>p1 move 1', '>p2 move 1', '>p1 move 2', '>p2 move 2', '>p1 move 2', '>p2 move 2',
  ]);
  assert.deepEqual(game.errors, []);
  // the server's own log has no notice of custom rules
  const observed = game.channels[0].filter(line => !line.startsWith('|raw|'));
  const source = replaySource({ id: 'gen9ou-1', formatid: 'gen9ou', log: observed.join('\n') });
  assert.equal(source.formatid, formatid);
  assert.equal(source.usageFormat, 'gen9ou');
  const sets = sides.map(side => setsFromLog(observed, side, formatid, { standIn: true, channel: 0 }).sets);
  const result = await inferSpreads({ formatid, observed, channel: 0, sets, known: [false, false],
    playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-19' });
  assert(result.complete, JSON.stringify(result.built.report.diffs));
  const fresh = await playInput(result.built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
  assert.deepEqual(fresh.format.customRules, ['+pokemon:roaringmoon', '+move:yawn']);
  for (const player of fresh.players) assert(!TeamValidator.get(formatid).validateTeam(Teams.unpack(player.team)));
  for (const [i, team] of teams.entries()) {
    assert(result.pokemon.find(p => p.id === sides[i] + ':0').contains(fullEvs(team[0].evs), team[0].nature, team[0].ivs));
  }
  console.log('PASS: a replay older than a ban is read and rebuilt with only that ban lifted.');
}

// Half of an odd maximum is cut down, so 25% healed to 74% says that it is odd. One
// small maximum cannot tell a sixteenth from a fifteenth: 50% healed to 55% has to stay
// possible at 140 HP, where only a sixteenth prints it. The shares come from battles of
// the pinned Showdown at one other maximum each.
if (mine()) {
  const team = (species, moves, more) => Teams.pack([{ species, ability: 'No Ability', moves, nature: 'Hardy', evs: {}, ...more }]);
  const learnt = (attacker, holder) => {
    const battle = new Battle({ formatid: 'gen3customgame', seed: '1,2,3,4', p1: { name: 'A', team: attacker }, p2: { name: 'B', team: holder } }), shares = new Map();
    battle.makeChoices('move 1', 'move 1');
    battle.makeChoices('move 1', 'move 1');
    learnShares(shares, extractChannelMessages(battle.log.join('\n'), [-1])[-1]);
    battle.destroy();
    return shares;
  };
  const wrong = (species, shares, lines) => unshownBy('gen3ou', { species, ability: 'No Ability', moves: ['Soft-Boiled'], evs: {} }, shares, { side: 'p2', name: species }, [[`|switch|p2a: ${species}|${species}, F|100/100`, ...lines]]);
  const halved = learnt(team('Salamence', ['Brick Break']), team('Blissey', ['Soft-Boiled'], { evs: { hp: 248 } }));
  assert.deepEqual([702, 703, 704, 707, 714].map(wrong('Blissey', halved, ['|-damage|p2a: Blissey|25/100', '|move|p2a: Blissey|Soft-Boiled|p2a: Blissey', '|-heal|p2a: Blissey|74/100'])), [1, 0, 1, 0, 1]);
  const eaten = learnt(team('Chansey', ['Pound'], { level: 60 }), team('Eevee', ['Tail Whip'], { level: 50, item: 'Leftovers' }));
  assert.deepEqual(eaten.get('-heal item: Leftovers'), [8 / 130, 9 / 130]);
  assert.deepEqual([140, 143, 160, 175].map(wrong('Eevee', eaten, ['|-damage|p2a: Eevee|50/100', '|-heal|p2a: Eevee|55/100|[from] item: Leftovers'])), [0, 1, 1, 0]);
  // So does what a move costs its own user.
  const paid = learnt(team('Chansey', ['Tail Whip'], { level: 60 }), team('Eevee', ['Substitute'], { level: 50 }));
  assert(paid.has('-damage Substitute'), [...paid.keys()].join());
  // What goes by the type is another share for each Pokemon, and as good a clue.
  const hurt = learnt(team('Skarmory', ['Spikes']), team('Eevee', ['Tail Whip']));
  learnShares(hurt, ['|switch|p2a: Eevee|Eevee, F|251/251', '|-damage|p2a: Eevee|220/251|[from] Stealth Rock',
    '|switch|p2a: Moltres|Moltres|321/321', '|-damage|p2a: Moltres|161/321|[from] Stealth Rock']);
  assert(!(hurt.get('-damage Stealth Rock')[0] < hurt.get('-damage Stealth Rock')[1]));
  assert.deepEqual([320, 321].map(wrong('Moltres', hurt, ['|-damage|p2a: Moltres|50/100|[from] Stealth Rock'])), [0, 1]);
  // A Leech Seed gives a share of the maximum of the one it drains, or the last of its HP: only certain pairs of maxima print
  // all of these lines.
  const own = learnt(team('Weezing', ['Poison Gas'], { evs: { spe: 252 } }), team('Abomasnow', ['Substitute'], { item: 'Leftovers', level: 80 }));
  const [snow, puff] = ['p2a: Abomasnow', 'p1a: Overqwil'], leech = (left, to) => [`|-damage|${puff}|${left}|[from] Leech Seed|[of] ${snow}`, `|-heal|${snow}|${to}|[silent]`];
  const fed = to => `|-heal|${snow}|${to}/100|[from] item: Leftovers`, sub = to => [`|move|${snow}|Substitute|${snow}`, `|-damage|${snow}|${to}/100`], sick = to => `|-damage|${snow}|${to}/100 psn|[from] psn`;
  const lines = [`|-damage|${snow}|52/100`, ...sub(27), fed(33), ...leech('76/100', '44/100'), fed(50), ...leech('64/100', '62/100'), `|move|${puff}|Barb Barrage|${snow}`, `|-damage|${snow}|39/100`, ...sub(15), fed(21), ...leech('51/100', '32/100'), sick(20),
    `|-damage|${puff}|2/100`, fed(26), ...leech('0 fnt', '27/100'), sick(14)];
  const set = { species: 'Abomasnow', ability: 'Soundproof', moves: ['Leech Seed'], evs: {} };
  const paired = unshownBy('gen9ou', set, own, { side: 'p2', name: 'Abomasnow' }, [[`|switch|${snow}|Abomasnow, M|100/100`, ...lines]]);
  assert.deepEqual([[347, 325], [347, 318], [362, 333]].map(([mine, theirs]) => paired(mine, new Map([['p1 Overqwil', { amount: Math.floor(theirs / 8), max: theirs }]])) > 0),
    [true, false, false]);
  // A Big Root makes 52 of the 40 that a maximum of 320 gives.
  const rooted = item => unshownBy('gen9ou', { ...set, item }, own, { side: 'p2', name: 'Abomasnow' }, [[`|switch|${snow}|Abomasnow, M|100/100`, `|-damage|${snow}|50/100`, ...leech('88/100', '76/100')]]);
  assert.deepEqual(['Big Root', ''].map(item => rooted(item)(200, new Map([['p1 Overqwil', { amount: 40, max: 320 }]]))), [0, 1]);
  console.log('PASS: a heal by a share of the maximum tells an odd one from an even one.');
}

// Sleep Clause stops a second sleep: two dice in one action, and the log shows only
// the message in between.
if (mine()) {
  const teams = [[{ species: 'Breloom', ability: 'Effect Spore', evs: { hp: 252, spe: 252 }, moves: ['Spore', 'Leech Seed'] }],
    [{ species: 'Snorlax', ability: 'Immunity', evs: { hp: 252 }, moves: ['Curse'] }, { species: 'Dugtrio', ability: 'Arena Trap', evs: { hp: 252 }, moves: ['Scratch'] }]]
    .map((team, s) => Teams.pack(checkedTeam('gen3ou', team.map(set => ({ nature: 'Hardy', gender: 'M', item: '', ...set })), sides[s])));
  const battle = new Battle({ formatid: 'gen3ou', seed: '55,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  for (const both of [['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 2', 'move 1']]) battle.makeChoices(...both);
  const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
  battle.destroy();
  assert(observed.some(line => line.startsWith('|-message|Sleep Clause')), observed.join('\n'));
  const built = await reconstruct({ formatid: 'gen3ou', observed, channel: 0, packedTeams: teams, playerNames: ['A', 'B'], sampleSeed: 1, threads: 1,
    stopAtMismatch: true, maxProbes: 96, maxBacktracks: 0, maxDieBacktracks: 0 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  console.log('PASS: a sleep that Sleep Clause stopped is found behind its message.');
}

// A called move can finish on the next turn. Its forced release
// belongs in the action sequence without taking up a starting slot.
if (mine()) {
  const formatid = 'gen9nationaldex';
  const moves = ['Metronome', 'Moonblast', 'Soft-Boiled', 'Flamethrower'];
  const teams = [['Clefable', 'Magic Guard', moves], ['Blissey', 'Natural Cure', ['Soft-Boiled']]]
    .map(([species, ability, moves], i) => Teams.pack(checkedTeam(formatid, [
      { species, ability, moves, gender: 'F', nature: 'Serious', evs: { hp: 252, def: 252, spe: 4 } },
    ], sides[i])));
  const game = new Battle({ formatid, seed: '3718,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  game.makeChoices('team 1', 'team 1');
  for (const n of [1, 1, 2, 3, 4]) game.makeChoices(`move ${n}`, 'move 1');
  const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
  game.destroy();
  assert(observed.some(l => l.includes('|Dive||[from] move: Metronome')));
  assert(observed.some(l => l.includes('|Dive|p2a: Blissey|[from] lockedmove')));
  const { boxes } = setsFromLog(observed, 'p1', formatid, { standIn: true });
  assert.deepEqual(boxes[0].shownMoves, moves);
  clearCensus();
  const built = await reconstruct({ formatid, observed, channel: 0, packedTeams: teams,
    playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, maxVariants: 1, maxBacktracks: 0, maxDieBacktracks: 0 });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
  assert(takeCensus().counts['called move samples read'] > 0);
  const fresh = await playInput(built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);

  // The caller can also know the move. Only the later direct choice
  // establishes that slot, both for the reader and for its grader.
  const [user] = checkedTeam(formatid, [
    { species: 'Mew', ability: 'Synchronize', nature: 'Serious', evs: { hp: 4 }, moves: ['Metronome', 'Dive'] },
  ], 'p1');
  const duel = new Battle({ formatid, seed: '3718,2,3,4',
    p1: { name: 'A', team: Teams.pack([user]) }, p2: { name: 'B', team: teams[1] } });
  duel.makeChoices('team 1', 'team 1');
  for (const n of [1, 1, 2, 1]) duel.makeChoices(`move ${n}`, 'move 1');
  const all = extractChannelMessages(duel.log.join('\n'), [0])[0];
  const before = all.slice(0, all.indexOf('|turn|3'));
  const read = lines => setsFromLog(lines, 'p1', formatid, { standIn: true }).boxes[0].shownMoves;
  const missing = lines => chosenMovesMissing(lines, 'p1', user, { moves: ['Metronome'] }, duel.dex);
  assert(before.some(l => l.includes('|Dive|p2a: Blissey|[from] lockedmove')));
  assert.deepEqual(read(before), ['Metronome']);
  assert.deepEqual(missing(before), []);
  assert.deepEqual(read(all), ['Metronome', 'Dive']);
  assert.deepEqual(missing(all), ['Dive']);
  duel.destroy();
  console.log('PASS: the simulator repeats a called move without a fifth move slot.');
}

// A Pledge that waits for its partner's says that the partner chose one too,
// which no line names once the partner has fallen asleep.
if (mine()) {
  const formatid = 'gen9doublesou';
  const teams = [
    [['Lilligant-Hisui', 'Hustle', ['Sleep Powder'], 'F'], ['Blissey', 'Natural Cure', ['Soft-Boiled'], 'F']],
    [['Sceptile', 'Overgrow', ['Grass Pledge']], ['Primarina', 'Torrent', ['Moonblast', 'Water Pledge']]],
  ].map((sets, i) => Teams.pack(checkedTeam(formatid, sets.map(([species, ability, moves, gender = 'M']) => (
    { species, ability, moves, gender, nature: 'Serious', evs: { hp: 4, spe: i ? 0 : 252 } })), sides[i])));
  const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  game.makeChoices('team 12', 'team 12');
  game.makeChoices('move 1 2, move 1', 'move 1 1, move 2 1');
  const lines = extractChannelMessages(game.log.join('\n'), [0])[0];
  game.destroy();
  assert(lines.includes('|-waiting|p2a: Sceptile|p2b: Primarina') && lines.includes('|cant|p2b: Primarina|slp'));
  const read = shown => setsFromLog(shown, 'p2', formatid, { standIn: true }).boxes[1];
  assert.deepEqual(read(lines).shownMoves, ['Water Pledge']);
  assert.deepEqual(read(lines.filter(l => !l.startsWith('|-waiting|'))).shownMoves, []);
  // One that can learn both of the moves waited for may have chosen either.
  const either = read(lines.map(l => l.replaceAll('Primarina', 'Smeargle')));
  assert.deepEqual([either.shownMoves, either.assumedMoves.toSorted()], [[], ['Fire Pledge', 'Water Pledge']]);
  console.log('PASS: a Pledge that waits names the move of the ally it waits for.');
}

// A battle the server ended is over at its `|win|` or `|tie`, whatever the room prints around it.
if (mine()) {
  for (const [order, ...said] of [['>forcelose p2', '|player|p2|', '|-message|B lost due to inactivity.'],
    ['>forcetie', '|-message|All players are inactive.']]) {
    const formatid = 'gen9ou';
    const team = Teams.pack(checkedTeam(formatid, [{ species: 'Blissey', ability: 'Natural Cure', gender: 'F',
      nature: 'Serious', moves: ['Soft-Boiled'], evs: { hp: 252 } }], 'p1'));
    const { channels } = await playInput([`>start ${JSON.stringify({ formatid, seed: '1,2,3,4' })}`,
      ...['A', 'B'].map((name, i) => `>player p${i + 1} ${JSON.stringify({ name, team })}`),
      '>p1 team 1', '>p2 team 1', '>p1 move 1', '>p2 move 1', order]);
    const end = channels[0].findLastIndex(l => /^\|(?:win\||tie)/.test(l));
    const observed = [...channels[0].slice(0, end), ...said, ...channels[0].slice(end), '|hidelines|unlink|b'];
    const built = await reconstruct({ formatid, observed, channel: 0, packedTeams: [team, team],
      playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, maxVariants: 1, maxBacktracks: 0, maxDieBacktracks: 0 });
    assert(built.report.complete, JSON.stringify(built.report.diffs));
    assert(built.inputLog.includes(order));
  }
  console.log('PASS: a battle the server ended is rebuilt with its ending.');
}

const doubles = TeamValidator.get('gen9championsdoublesou');
assert.equal(doubles.format.gameType, 'doubles');
assert.equal(doubles.ruleTable.pickedTeamSize, null);
assert.equal(doubles.ruleTable.minTeamSize, 6);
assert(!closedUsageFor(doubles.format.id, '2026-12-19'));
assert.deepEqual(formatAbilities(doubles, { species: 'Garchomp' }), ['Rough Skin']);

// Two unsettled entrances can attribute the same nickname's actions
// to different owners. Build one legal team without treating every
// possible move as compulsory, or reporting a guessed owner as certain.
const disguised = loadSource('recordings/showdown/others-closed/gen9championsdoublesou-2731329420.json');
// The moves in that battle settle whose they were. These do not: both can have them.
assert(!setsFromLog(disguised.lines, 'p2', disguised.formatid, { standIn: true }).boxes.some(box => box.assumedMoves?.length));
disguised.lines = disguised.lines.map(line => line.replace(/^(\|move\|p2[ab]: Junk Warrior\|)(Hyper Voice|Skill Swap)/, (_, who, move) => who + (move === 'Skill Swap' ? 'Taunt' : 'Psychic')));
const uncertain = setsFromLog(disguised.lines, 'p2', disguised.formatid, { standIn: true });
const asPlayed = checkedTeam(disguised.formatid, uncertain.sets.map(set => ({
  ...set, nature: 'Serious', evs: { hp: 1 },
})), 'p2');
const partner = setsFromLog(disguised.lines, 'p1', disguised.formatid, { standIn: true });
const observedSets = teamEvidence(disguised, [Teams.pack(partner.sets), Teams.pack(asPlayed)], [false, false], 0)[1];
const ambiguous = uncertain.sets.filter(s => s.boxes?.assumedMoves?.length);
assert(ambiguous.length > 1);
for (const set of ambiguous) {
  const entry = observedSets.find(p => p.species === set.species);
  assert(set.moves.length <= 4 && set.boxes.assumedMoves.includes('Protect') && !set.boxes.shownMoves.includes('Protect'));
  assert(set.boxes.assumedMoves.every(m => !entry.moves.includes(m)));
}

// Nor does the Tera type of one that either could have been: both take it as a guess.
if (mine()) {
  const lines = ['|poke|p1|Hydreigon, F|', '|poke|p1|Zoroark-Hisui, F|', '|poke|p1|Jirachi|', '|poke|p2|Blissey, F|', '|teampreview', '|start', '|switch|p1a: Hydreigon|Hydreigon, F|100/100',
    '|switch|p2a: Blissey|Blissey, F|100/100', '|turn|1', '|-terastallize|p1a: Hydreigon|Poison', '|move|p1a: Hydreigon|Focus Blast|p2a: Blissey', '|-miss|p1a: Hydreigon|p2a: Blissey', '|upkeep', '|turn|2'];
  assert.deepEqual(setsFromLog(lines, 'p1', 'gen9nationaldex', { standIn: true }).sets.map(set => [set.teraType, set.boxes.teraType]), [['Poison', 'assumed'], ['Poison', 'assumed'], [undefined, 'assumed']]);
  const shown = lines.map(line => line.replace('Focus Blast', 'Draco Meteor'));
  assert.deepEqual(setsFromLog(shown, 'p1', 'gen9nationaldex', { standIn: true }).sets.map(set => [set.teraType, set.boxes.teraType]), [['Poison', 'read'], [undefined, 'assumed'], [undefined, 'assumed']]);
}

const national = TeamValidator.get('gen9championsnationaldex');
assert(national.ruleTable.has('levelclausemod'));
assert(national.ruleTable.has('natdexmod'));
assert(!national.ruleTable.has('itemclause'));
assert(replayMovePool(national.dex, national.format.id, 'togetic').size);
// A regional evolution keeps what it learned before it evolved, and that is what its Z-Move is of.
assert(replayMovePool(TeamValidator.get('gen9nationaldex').dex, 'gen9nationaldex', 'marowakalola').has('counter'), 'An Alolan Marowak lost the moves of a Cubone');
assert.deepEqual(zMoveOptions('gen9nationaldex', 'Raichu-Alola', 'Z-Celebrate'), [{ item: 'Normalium Z', move: 'Celebrate' }]);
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
assert(formatGuesses(bss.formatid, '2025-11-30')?.sets.Metagross);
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
assert.deepEqual(verifiedReplay(['|turn|1', '|move|expected'], ['|turn|1', '|move|actual'], true), {
  match: false, opening: 1, diff: { turn: 1, index: 0, expected: '|move|expected', actual: '|move|actual' },
});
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

// Fillers can make an observed choice unavailable. This player's team is
// known, the other side has to be read from its public actions alone.
if (mine()) {
  const formatid = 'gen9championsou';
  const bench = [
    ['Whimsicott', 'Prankster', 'Tailwind'], ['Garchomp', 'Rough Skin', 'Earthquake'],
    ['Raichu', 'Static', 'Thunderbolt'], ['Pelipper', 'Drizzle', 'Hurricane'], ['Corviknight', 'Pressure', 'Brave Bird'],
  ].map(([species, ability, move]) => ({ species, ability, moves: [move], nature: 'Serious', evs: { hp: 32, spe: 32, def: 2 } }));
  const teams = [
    { species: 'Kangaskhan', nature: 'Adamant', ability: 'Scrappy', evs: { atk: 32, hp: 32, spd: 2 },
      item: 'Silk Scarf', moves: ['Fake Out', 'Last Resort'] },
    { species: 'Metagross', nature: 'Jolly', ability: 'Clear Body', evs: { atk: 32, hp: 32, spd: 2 }, moves: ['Brick Break'] },
  ].map((lead, s) => Teams.pack(checkedTeam(formatid, [lead, ...bench], sides[s])));
  const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  game.makeChoices('team 123456', 'team 123456');
  game.makeChoices('move 1', 'move 1');
  game.makeChoices('move 2', 'move 1');
  const observed = extractChannelMessages(game.log.join('\n'), [2])[2];
  game.destroy();
  const hidden = setsFromLog(observed, 'p1', formatid, { standIn: true, channel: 2 }).sets;
  assert.equal(hidden[0].moves.length, 4);
  const { built } = await searchReplay({
    formatid, observed, channel: 2, sets: [hidden, Teams.unpack(teams[1])], known: [false, true],
    playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-10',
  });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
  const fresh = await playInput(built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[2]).match);
  assert.equal(Teams.unpack(fresh.players[0].team)[0].moves.length, 2);
  assert.equal(hidden[0].moves.length, 4);
  console.log('PASS: a shorter legal move list restores a refused choice and keeps the original guesses intact.');
}

// Which items a missed hit is worth a trial with comes from Showdown's own damage.
if (mine()) {
  const formatid = 'gen9ou';
  const trialOf = (...leads) => ({ built: { inputLog: [`>start ${JSON.stringify({ formatid, seed: '1,2,3,4' })}`,
    ...leads.map(([species, ability, moves, item], s) => `>player ${sides[s]} ${JSON.stringify({ name: 'AB'[s], team: Teams.pack(checkedTeam(
      formatid, [{ species, ability, item, moves, nature: 'Serious', evs: { hp: 252, atk: 252, spe: 4 } }], sides[s])) })}`),
    '>p1 team 1', '>p2 team 1', '>p1 move 1', '>p2 move 1', '>p1 move 2', '>p2 move 2'] } });
  const heatran = ['Heatran', 'Flame Body', ['Protect', 'Taunt'], ''];
  const trial = trialOf(['Garchomp', 'Rough Skin', ['Swords Dance', 'Earthquake'], 'Leftovers'], heatran);
  const held = await itemWeights(trial, { s: 0, i: 0 }, 2, Infinity, ['Leftovers', 'Choice Band', 'Choice Specs', 'Life Orb', 'Soft Sand']);
  assert.deepEqual([...held.keys()], ['Choice Band', 'Life Orb', 'Soft Sand']);
  for (const [item, times] of [['Choice Band', 1.5], ['Life Orb', 1.3], ['Soft Sand', 1.2]]) {
    assert(Math.abs(held.get(item) - times) < 0.02, `${item}: ${held.get(item)}`);
  }
  // The other side of the same hit, and a line the hit had not come before.
  const taken = await itemWeights(trial, { s: 1, i: 0 }, 2, Infinity, ['Leftovers', 'Shuca Berry', 'Assault Vest']);
  assert.deepEqual([...taken.keys()], ['Shuca Berry']);
  assert(Math.abs(taken.get('Shuca Berry') - 0.5) < 0.01);
  assert.equal((await itemWeights(trial, { s: 0, i: 0 }, 2, 0, ['Choice Band'])).size, 0);
  // Beat Up uses up its list of allies when asked, and can still be asked again.
  const beaten = await itemWeights(trialOf(['Weavile', 'Pressure', ['Swords Dance', 'Beat Up'], 'Leftovers'], heatran),
    { s: 0, i: 0 }, 2, Infinity, ['Leftovers', 'Choice Band', 'Life Orb']);
  assert.deepEqual([...beaten.keys()], ['Choice Band', 'Life Orb']);
  // Asking moves no dice, also where the generator orders the abilities of two equally fast Pokemon.
  const wary = trialOf(['Clefable', 'Unaware', ['Focus Blast'], 'Leftovers'], ['Clefable', 'Unaware', ['Focus Blast'], 'Leftovers']).built.inputLog;
  const [p1, p2] = wary.slice(1, 3).map(line => JSON.parse(line.slice('>player p1 '.length))), game = new Battle({ formatid, seed: '1,2,3,4', p1, p2 });
  for (const choice of ['team 1', ...Array(4).fill('move 1')]) game.makeChoices(choice, choice);
  const blows = await itemTimes({ built: { inputLog: game.inputLog } }, { s: 0, i: 0 }, ['Life Orb'], 4);
  assert.deepEqual(blows.map(hit => hit.at - 1), game.log.flatMap((line, at) => (line.startsWith('|move|') && !game.log[at + 1].startsWith('|-miss|') ? [at] : [])));
  console.log('PASS: the damage Showdown deals tells which items change a missed hit, and by how much.');
}

// Download reads both defences of whoever faces it. What tells them apart can
// undo an earlier hit, which its attacker or the maximum then has to explain.
if (mine()) {
  const formatid = 'gen9ou';
  const evs = (...stats) => ({ [stats[0]]: 252, [stats[1]]: 252, [stats[2]]: 4 });
  const teams = [
    [['Clodsire', 'Unaware', ['Recover', 'Earthquake'], 'Careful', evs('hp', 'spd', 'def'), 'Leftovers'],
      ['Corviknight', 'Pressure', ['Roost'], 'Impish', evs('hp', 'def', 'spd'), 'Rocky Helmet']],
    [['Moltres', 'Flame Body', ['U-turn', 'Flamethrower'], 'Timid', evs('spa', 'spe', 'hp'), 'Heavy-Duty Boots'],
      ['Porygon2', 'Download', ['Facade', 'Ice Beam'], 'Quiet', evs('hp', 'spa', 'def'), 'Eviolite']],
  ].map((team, s) => Teams.pack(checkedTeam(formatid, team.map(([species, ability, moves, nature, evs, item]) =>
    ({ species, ability, item, moves, nature, evs })), sides[s])));
  const game = new Battle({ formatid, seed: '3,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  for (const [one, two] of [['team 12', 'team 12'], ['move 2', 'move 2'], ['move 2', 'move 1'], ['move 1', 'move 1'], ['move 2', 'move 2']]) {
    game.makeChoices(one, two);
    while (game.requestState === 'switch') game.makeChoices(...game.sides.map(side => side.activeRequest?.forceSwitch ? 'switch 2' : ''));
  }
  const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
  game.destroy();
  assert(observed.includes('|-boost|p2a: Porygon2|atk|1'));
  const { built, work } = await searchReplay({
    formatid, observed, channel: 0, sets: sides.map(side => setsFromLog(observed, side, formatid, { standIn: true }).sets),
    known: [false, false], playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-10',
  });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
  assert(work.rebuilds < 60, `${work.rebuilds} trial teams`);
  const fresh = await playInput(built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
  console.log('PASS: a Download boost holds both defences while the hit before it is mended.');
}

// Without Prankster, Tailwind waits for a slow Pokemon that is still faster: the
// guessed ability and a Speed have to change together.
if (mine()) {
  const formatid = 'gen9ou';
  const evs = (...stats) => ({ [stats[0]]: 252, [stats[1]]: 252, [stats[2]]: 4 });
  const teams = [
    ['Corviknight', 'Pressure', ['Iron Defense', 'Roost'], 'Jolly', evs('hp', 'spe', 'def'), 'Leftovers'],
    ['Murkrow', 'Insomnia', ['Tailwind', 'Foul Play'], 'Impish', evs('hp', 'def', 'spd'), 'Eviolite'],
  ].map(([species, ability, moves, nature, evs, item], s) => Teams.pack(checkedTeam(formatid,
    [{ species, ability, item, moves, nature, evs }], sides[s])));
  const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  for (const order of ['team 1', 'move 1', 'move 2']) game.makeChoices(order, order);
  const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
  game.destroy();
  const [first, second] = ['Iron Defense', 'Tailwind'].map(move => observed.findIndex(line => line.startsWith('|move|') && line.includes(`|${move}|`)));
  assert(first > 0 && first < second);
  const { built, work } = await searchReplay({
    formatid, observed, channel: 0, sets: sides.map(side => setsFromLog(observed, side, formatid, { standIn: true }).sets),
    known: [false, false], playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-10',
  });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
  assert(work.rebuilds < 60, `${work.rebuilds} trial teams`);
  const fresh = await playInput(built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
  console.log('PASS: an ability that gave a move priority is replaced together with the Speeds.');
}

// A drain that finishes its target gives a share of the HP that was left: the
// amount goes by both maxima, and each hit before it by one and a defence.
if (mine()) {
  const formatid = 'gen9ou';
  const evs = (...stats) => ({ [stats[0]]: 252, [stats[1]]: 252, [stats[2]]: 4 });
  const teams = [
    ['Sinistcha', 'Heatproof', ['Matcha Gotcha', 'Calm Mind'], 'Modest', evs('spa', 'hp', 'def'), 'Heavy-Duty Boots'],
    ['Garganacl', 'Purifying Salt', ['Earthquake', 'Recover'], 'Careful', evs('spd', 'atk', 'def'), 'Leftovers'],
  ].map(([species, ability, moves, nature, evs, item], s) => Teams.pack(checkedTeam(formatid,
    [{ species, ability, item, moves, nature, evs }], sides[s])));
  const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  for (const [one, two] of [['team 1', 'team 1'], ['move 2', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1']]) game.makeChoices(one, two);
  const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
  assert(game.ended && observed.includes('|-heal|p1a: Sinistcha|92/100|[from] drain|[of] p2a: Garganacl'));
  game.destroy();
  const { built, work } = await searchReplay({
    formatid, observed, channel: 0, sets: sides.map(side => setsFromLog(observed, side, formatid, { standIn: true }).sets),
    known: [false, false], playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-10',
  });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
  assert(work.rebuilds < 400, `${work.rebuilds} trial teams`);
  const fresh = await playInput(built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
  console.log('PASS: the amount a drain gives is mended through both maxima at once.');
}

// Showdown names a Keldeo with Secret Sword Keldeo-Resolute on the preview.
// The usage of both forms is counted together, so the guess has to leave it out.
if (mine()) {
  const formatid = 'gen9ou';
  const observed = ['|player|p1|A||', '|poke|p1|Keldeo|', '|teampreview'];
  const read = setsFromLog(observed, 'p1', formatid, { standIn: true }).sets;
  const [set] = guessTeam(formatid, read, '2026-12-10');
  assert(set.moves.length === 4 && !set.moves.includes('Secret Sword'), set.moves.join());
  assert.equal(checkedTeam(formatid, [{ ...set, evs: { spa: 252 } }], 'p1')[0].species, 'Keldeo');
  console.log('PASS: a move that would make a Pokémon another forme than the shown one is not guessed.');
}

// Two guesses can be wrong at one line. No Guard never misses, and Poltergeist
// fails on one without an item. A Prankster's Charm does nothing to a Dark type,
// and any other ability leaves the order of the turn before to the Speeds.
if (mine()) {
  const evs = (...stats) => ({ [stats[0]]: 252, [stats[1]]: 252, [stats[2]]: 4 });
  for (const [formatid, seed, limit, shown, leads, choices] of [
    ['gen9nationaldex', '13,2,3,4', 60, '|move|p1a: Golurk|Poltergeist|p2a: Gholdengo|[miss]', [
      ['Golurk', 'Iron Fist', ['Poltergeist', 'Rock Polish'], 'Adamant', evs('atk', 'hp', 'def')],
      ['Gholdengo', 'Good as Gold', ['Nasty Plot', 'Recover'], 'Timid', evs('spa', 'spe', 'hp')],
    ], [['team 1', 'team 1'], ['move 1', 'move 1'], ['move 2', 'move 1']]],
    ['gen9ou', '1,2,3,4', 240, '|-unboost|p2a: Meowscarada|atk|2', [
      ['Whimsicott', 'Infiltrator', ['Substitute', 'Charm'], 'Timid', evs('spe', 'hp', 'def')],
      ['Meowscarada', 'Overgrow', ['Knock Off', 'Hone Claws'], 'Adamant', evs('atk', 'hp', 'def')],
    ], [['team 1', 'team 1'], ['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 1']]],
  ]) {
    const teams = leads.map(([species, ability, moves, nature, evs], s) => Teams.pack(checkedTeam(formatid,
      [{ species, ability, item: 'Leftovers', moves, nature, evs }], sides[s])));
    const game = new Battle({ formatid, seed, p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    for (const [one, two] of choices) if (!game.ended) game.makeChoices(one, two);
    const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
    assert(observed.includes(shown), shown);
    game.destroy();
    const { built, work } = await searchReplay({
      formatid, observed, channel: 0, sets: sides.map(side => setsFromLog(observed, side, formatid, { standIn: true }).sets),
      known: [false, false], playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-10',
    });
    assert(built.report.complete, JSON.stringify(built.report.diffs));
    assert(work.rebuilds < limit, `${work.rebuilds} trial teams`);
    const fresh = await playInput(built.inputLog);
    assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
  }
  console.log('PASS: two wrong guesses at one line are changed together, an ability also with the Speeds.');
}

// In doubles the second wrong guess can be a bystander's: a Drought that never
// came hides an Armor Tail that would have stopped the next move. And the right
// item can bring the trial to an order that was wrong all along.
if (mine()) {
  const formatid = 'gen9doublesou', bulky = { hp: 252, spd: 252, def: 4 }, fast = { spe: 252, hp: 252, def: 4 };
  for (const [seed, limit, shown, leads, choices] of [
    ['8,2,3,4', 40, '|-end|p2b: Garganacl|Infestation|[partiallytrapped]', [[
      ['Toxapex', 'Regenerator', ['Infestation', 'Recover'], 'Calm', bulky],
      ['Dragonite', 'Inner Focus', ['Extreme Speed', 'Roost'], 'Careful', bulky],
      ['Torkoal', 'White Smoke', ['Protect', 'Yawn'], 'Quiet', bulky],
    ], [
      ['Farigiraf', 'Cud Chew', ['Protect', 'Nasty Plot'], 'Quiet', { hp: 252, def: 252, spd: 4 }],
      ['Garganacl', 'Purifying Salt', ['Recover', 'Protect'], 'Careful', { hp: 252, atk: 4, spd: 252 }],
    ]], [['team 123', 'team 12'], ['move 1 2, move 2', 'move 2, move 1'], ...Array(3).fill(['move 2, move 2', 'move 2, move 1']),
      ['switch 3, move 1 2', 'move 2, move 2']]],
    ['2,2,3,4', 320, '|move|p2a: Chien-Pao|Throat Chop|p1a: Dondozo', [[
      ['Dondozo', 'Unaware', ['Curse', 'Rest'], 'Jolly', fast, 'Covert Cloak'],
      ['Hippowdon', 'Sand Force', ['Slack Off', 'Stockpile'], 'Impish', bulky],
    ], [
      ['Chien-Pao', 'Sword of Ruin', ['Throat Chop', 'Protect'], 'Jolly', { spe: 252, atk: 252, hp: 4 }],
      ['Garganacl', 'Purifying Salt', ['Recover', 'Iron Defense'], 'Careful', bulky],
    ]], [['team 12', 'team 12'], ...Array(2).fill(['move 1, move 1', 'move 1 1, move 2'])]],
  ]) {
    const teams = leads.map((team, s) => Teams.pack(checkedTeam(formatid, team.map(([species, ability, moves, nature, evs, item = 'Leftovers']) =>
      ({ species, ability, item, moves, nature, evs })), sides[s])));
    const game = new Battle({ formatid, seed, p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    for (const [one, two] of choices) game.makeChoices(one, two);
    const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
    assert(observed.includes(shown), shown);
    game.destroy();
    const { built, work } = await searchReplay({
      formatid, observed, channel: 0, sets: sides.map(side => setsFromLog(observed, side, formatid, { standIn: true }).sets),
      known: [false, false], playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-10',
    });
    assert(built.report.complete, JSON.stringify(built.report.diffs));
    assert(work.rebuilds < limit, `${work.rebuilds} trial teams`);
    const fresh = await playInput(built.inputLog);
    assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
  }
  console.log('PASS: a second wrong ability is found on a bystander, and a spared effect leaves the order to the Speeds.');
}

// Through Gen 6 the chance a confused Pokémon has is to act, not to hit itself.
if (mine()) {
  const formatid = 'gen3ou';
  const teams = [['Machamp', 'Guts', ['Dynamic Punch', 'Rest']], ['Snorlax', 'Immunity', ['Body Slam', 'Rest']]].map(([species, ability, moves], s) =>
    Teams.pack(checkedTeam(formatid, [{ species, ability, moves, gender: 'M', item: 'Leftovers', nature: 'Adamant', evs: { hp: 252, atk: 252, def: 4 } }], sides[s])));
  for (const [seed, itself] of [['1,2,3,4', false], ['3,2,3,4', true]]) {
    const game = new Battle({ formatid, seed, p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    for (let i = 0; i < 4 && !game.ended; i++) game.makeChoices('move 1', 'move 1');
    const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
    game.destroy();
    assert(observed.includes('|-activate|p2a: Snorlax|confusion') && observed.some(line => line.endsWith('[from] confusion')) === itself);
    const built = await reconstruct({ formatid, observed, channel: 0, packedTeams: teams, playerNames: ['A', 'B'], sampleSeed: 1, threads: 1 });
    assert(built.report.complete, JSON.stringify(built.report.diffs));
  }
  console.log('PASS: whether a confused Pokémon acts is read the way its generation rolls it.');
}

// A sleeper never shows what it chose. It was to Roar on one turn, after the
// other's move, and to attack on the next, before it: both have to be guessed.
if (mine()) {
  const formatid = 'gen3ou';
  const teams = [[
    ['Blissey', 'Natural Cure', ['Seismic Toss'], 'Calm', { hp: 252, def: 252, spd: 4 }],
    ['Salamence', 'Intimidate', ['Earthquake', 'Roar'], 'Adamant', { atk: 252, spe: 252, hp: 4 }],
  ], [
    ['Breloom', 'Effect Spore', ['Spore', 'Mach Punch', 'Leech Seed', 'Brick Break'], 'Adamant', { hp: 252, atk: 252, def: 4 }],
  ]].map((team, s) => Teams.pack(checkedTeam(formatid, team.map(([species, ability, moves, nature, evs]) =>
    ({ species, ability, item: 'Leftovers', moves, nature, evs })), sides[s])));
  const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  for (const [one, two] of [['switch 2', 'move 1'], ['move 2', 'move 4'], ['move 1', 'move 4'], ['move 2', 'move 4']]) game.makeChoices(one, two);
  const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
  assert.equal(observed.map(line => line.split('|')[1]).filter(kind => kind === 'move' || kind === 'cant').join(), 'move,move,cant,cant,move,move,cant');
  game.destroy();
  const { built, work } = await searchReplay({
    formatid, observed, channel: 0, sets: sides.map(side => setsFromLog(observed, side, formatid, { standIn: true }).sets),
    known: [false, false], playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-10',
  });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
  assert(work.rebuilds < 60, `${work.rebuilds} trial teams`);
  const fresh = await playInput(built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
  console.log('PASS: a sleeper gets a move for each place its turns were in.');
}

// The next public line names the other side. The simulator instead
// ended a field effect set by a Pokémon that has already switched out.
if (mine()) {
  const formatid = 'gen9ou';
  const teams = [
    [['Pincurchin', 'Electric Surge', 'Recover', 'Terrain Extender'], ['Toxapex', 'Regenerator', 'Recover']],
    [['Dondozo', 'Unaware', 'Curse'], ['Ursaluna', 'Guts', 'Protect', 'Flame Orb']],
  ].map((team, s) => Teams.pack(checkedTeam(formatid, team.map(([species, ability, move, item]) =>
    ({ species, ability, item, moves: [move], nature: 'Serious', evs: { hp: 252, def: 252, spe: 4 } })), sides[s])));
  const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  game.makeChoices('team 12', 'team 12');
  for (let t = 1; t <= 5; t++) {
    game.makeChoices(t === 2 ? 'switch 2' : 'move 1', t === 5 ? 'switch 2' : 'move 1');
  }
  const observed = extractChannelMessages(game.log.join('\n'), [2])[2];
  game.destroy();
  const hidden = setsFromLog(observed, 'p1', formatid, { standIn: true, channel: 2 }).sets;
  assert.equal(hidden[0].boxes.item, 'assumed');
  hidden[0].item = '';
  const { built } = await searchReplay({
    formatid, observed, channel: 2, sets: [hidden, Teams.unpack(teams[1])], known: [false, true],
    playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: null, maxTrials: 12,
  });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
  const fresh = await playInput(built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[2]).match);
  assert.equal(Teams.unpack(fresh.players[0].team)[0].item, 'Terrain Extender');
  assert.equal(hidden[0].item, '');
  console.log('PASS: an earlier item can explain an extra field announcement before an opposing status.');
}

// The replay identifies the chosen partner after it has fainted but
// no longer prints the slot. The first target guess must suffice.
if (mine()) {
  const formatid = 'gen9championsdoublesou';
  const bench = [
    ['Garchomp', 'Rough Skin', 'Earthquake'], ['Dragonite', 'Multiscale', 'Dragon Dance'],
    ['Metagross', 'Clear Body', 'Brick Break'], ['Kangaskhan', 'Scrappy', 'Fake Out'],
  ];
  const drafts = [
    [['Raichu', 'Static', 'Thunderbolt'], ['Corviknight', 'Pressure', 'Protect']],
    [['Alcremie', 'Sweet Veil', 'Decorate'], ['Pelipper', 'Drizzle', 'Tailwind']],
  ];
  const teams = drafts.map((draft, s) => Teams.pack(checkedTeam(formatid, [...draft, ...bench].map(([species, ability, move]) =>
    ({ species, ability, moves: [move], nature: 'Modest', evs: { spa: 32, spe: 32, hp: 2 } })), sides[s])));
  const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  game.makeChoices('team 123456', 'team 123456');
  game.makeChoices('move 1 +2, move 1', 'move 1 -2, move 1');
  const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
  game.destroy();
  assert(observed.some(line => line.includes('|p2: Pelipper|[notarget]')));
  const built = await reconstruct({ formatid, observed, channel: 0, packedTeams: teams,
    playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, maxVariants: 1, maxBacktracks: 0, maxDieBacktracks: 0 });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
  const fresh = await playInput(built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);

  // The log reveals the item but never the choice. With the original
  // fillers Meowstic always acts before the blow that knocked it out.
  const hiddenDrafts = [
    [['Tyranitar', 'Sand Stream', 'Crunch', 'Black Glasses'], ['Raichu', 'Static', 'Protect']],
    [['Alcremie', 'Sweet Veil', 'Protect'], ['Meowstic', 'Prankster', 'Trick Room', 'Air Balloon']],
  ];
  const packed = hiddenDrafts.map((draft, s) => Teams.pack(checkedTeam(formatid, [...draft, ...bench].map(([species, ability, move, item]) =>
    ({ species, ability, moves: [move], item, nature: 'Brave', evs: { atk: 32, spd: 2 } })), sides[s])));
  const duel = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: packed[0] }, p2: { name: 'B', team: packed[1] } });
  duel.makeChoices('team 123456', 'team 123456');
  duel.makeChoices('move 1 +2, move 1', 'move 1, move 1');
  const view = extractChannelMessages(duel.log.join('\n'), [1])[1];
  duel.destroy();
  assert(view.includes('|faint|p2b: Meowstic'));
  assert(!view.some(line => line.includes('|Trick Room|')));
  const hidden = setsFromLog(view, 'p2', formatid, { standIn: true, channel: 1 }).sets;
  assert.equal(hidden[1].boxes.item, 'read');
  assert.equal(hidden[1].boxes.shownMoves.length, 0);
  const { built: solution } = await searchReplay({ formatid, observed: view, channel: 1, sets: [Teams.unpack(packed[0]), hidden],
    playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, known: [true, false], battleDate: '2026-12-19' });
  assert(solution.report.complete, JSON.stringify(solution.report.diffs));
  const replay = await playInput(solution.inputLog);
  assert(!replay.errors.length && verifiedReplay(view, replay.channels[1]).match);

  // The target and the unobserved action both vary. Use the same
  // variant in a short retry, even when its trial cannot reach that
  // variant by enumerating the choices again. Focus Punch could wait as long
  // as Trick Room, but it would have shown at the start of the turn.
  const choices = Teams.unpack(packed[1]);
  choices[1].moves.unshift('Focus Punch');
  const retry = { formatid, packedTeams: [packed[0], Teams.pack(choices)], observed: view, channel: 1,
    playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, maxVariants: 4, stopAtMismatch: true, fixedReadings: true };
  const initial = await reconstruct(retry);
  assert(initial.report.complete && initial.pins.variants[1] > 0);
  const carried = await reconstruct({ ...retry, maxVariants: 1, maxProbes: 1, pins: initial.pins });
  assert(carried.report.complete, JSON.stringify(carried.report.diffs));
  assert.deepEqual(carried.inputLog, initial.inputLog);
  console.log('PASS: a fainted partner keeps its side and a hidden choice can wait behind a knockout.');
}

// How long a trap holds shows first on the turn where it still hurts or already ends.
if (mine()) {
  const formatid = 'gen9ou';
  const teams = [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Infestation', 'Recover'] }, { species: 'Clefable', ability: 'Unaware', moves: ['Soft-Boiled', 'Calm Mind'] }]
    .map(set => Teams.pack([{ name: set.species, item: '', nature: 'Bold', evs: { hp: 252 }, ...set }]));
  const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  game.makeChoices('team 1', 'team 1');
  for (const move of [1, 2, 2, 2, 2, 2]) game.makeChoices(`move ${move}`, 'move 2');
  const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
  game.destroy();
  assert.equal(observed.filter(line => /^\|-damage\|.*\[partiallytrapped\]/.test(line)).length, 5);
  for (let sampleSeed = 1; sampleSeed <= 4; sampleSeed++) {
    const { report } = await reconstruct({ formatid, observed, channel: 0, packedTeams: teams, playerNames: ['A', 'B'], sampleSeed, threads: 1,
      maxProbes: 96, maxBacktracks: 3, maxDieBacktracks: 1, maxVariants: 8, stopAtMismatch: true, fixedReadings: true });
    assert(report.complete, JSON.stringify(report.diffs));
  }
  console.log('PASS: a trap that ended too early is drawn again where it began.');
}

// Turn six needs a change to the faster Pokémon's equipment. The
// public name on its move belongs to a teammate until the disguise ends.
if (mine()) {
  const formatid = bss.formatid;
  const { source, played } = await fixture({
    id: `planted:${formatid}:dev:62`, kind: 'planted', channel: 2, format: formatid, cap: 12,
  });
  const observed = source.lines.filter(l => !l.startsWith('|showteam|'));
  assert(observed.some(l => l.startsWith('|replace|p1a: ')));
  const sets = [
    setsFromLog(observed, 'p1', formatid, { standIn: true, channel: 2 }).sets,
    Teams.unpack(alignedTeam(source, played.players[1].team, 1)),
  ];
  const { built } = await searchReplay({
    formatid, observed, sets, known: [false, true], channel: 2, playerNames: source.players,
    battleDate: source.battleDate, sampleSeed: 1, threads: 1,
  });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
  const fresh = await playInput(built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[2]).match);
  console.log('PASS: the order before a replacement guides edits to the disguised Pokémon.');
}

// An unseen choice may need a placeholder from any priority bracket.
// Use one legal team to reproduce the preview without shrinking the
// input pools or declaring a specific unseen move known.
if (mine()) {
  const formatid = 'gen9championsvgc2026regmd';
  const { source, inputLog } = await fixture({
    id: `planted:${formatid}:dev:10`, kind: 'planted', channel: 0, format: formatid, cap: 1,
  });
  const preview = await playInput([...inputLog.filter(line => /^>(start |player |p[12] team )/.test(line)), '>forcelose p1']);
  const observed = battleLines(preview.channels[0]);
  const sets = sides.map(side => setsFromLog(observed, side, formatid, { standIn: true }).sets);
  const original = sets.map(team => Teams.pack(team));
  assert(sets.some(team => team.some(set => set.moves.length > 4)));
  assert(!formatGuesses(formatid, '2026-11-30'));
  const inf = await searchReplay({
    formatid, channel: 0, observed, sets, known: [false, false], playerNames: source.players,
    threads: 1, battleDate: source.battleDate, sampleSeed: 1,
  }, null, { priorityPools: true });
  assert(inf.built.report.complete);
  const fresh = await playInput(inf.built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
  const { screenGame } = await import('./replay-grade.mjs');
  const log = [`|t:|${Date.parse(source.battleDate) / 1000}`, ...preview.channels[0]].join('\n');
  const trial = await screenGame({ formatid, log }, formatid, 1);
  assert.equal(trial.result, 'WITNESS', JSON.stringify(trial));
  assert.deepEqual(sets.map(team => Teams.pack(team)), original);
  for (const [s, team] of inf.sets.entries()) {
    assert(team.every(set => set.moves.length <= 4 && set.boxes.standIns.length > 0));
    checkedTeam(formatid, team.map((set, i) => ({ ...set, nature: inf.picks[s][i].nature, evs: fullEvs(inf.picks[s][i]) })), sides[s]);
  }
  console.log('PASS: Reg M-D hidden spectator preview has legal teams and preserves the priority pools.');
}

// An Illusion user on a team leaves open who came in, which is no reason to
// skip that search: the slow climb over items and abilities was all it had.
if (mine()) {
  const formatid = 'gen9championsvgc2026regmd';
  const packed = [
    [['Venusaur', 'Overgrow', 'Leftovers'], ['Zoroark-Hisui', 'Illusion', 'Focus Sash']],
    [['Charizard', 'Blaze', 'Leftovers'], ['Garchomp', 'Rough Skin', 'Focus Sash']],
  ].map((team, s) => Teams.pack(checkedTeam(formatid, [...team, ['Pidgeot', 'Keen Eye', 'Sitrus Berry'],
    ['Arbok', 'Intimidate', 'Lum Berry'], ['Clefable', 'Magic Guard', 'Choice Scarf'], ['Ampharos', 'Static', 'Shell Bell'],
  ].map(([species, ability, item]) => ({ species, ability, item, nature: 'Serious', evs: { hp: 32 }, moves: ['Protect'] })), sides[s])));
  const battle = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: packed[0] }, p2: { name: 'B', team: packed[1] } });
  battle.makeChoices('team 1342', 'team 1234');
  battle.makeChoices('move 1, move 1', 'move 1, move 1');
  const observed = battleLines(extractChannelMessages(battle.log.join('\n'), [0])[0]);
  battle.destroy();
  const sets = sides.map(side => setsFromLog(observed, side, formatid, { standIn: true }).sets);
  const inf = await inferSpreads({ formatid, channel: 0, observed, sets, known: [false, false], playerNames: ['A', 'B'],
    threads: 1, battleDate: '2026-12-20', sampleSeed: 1 });
  assert(inf.complete, inf.stop);
  assert.equal(inf.census.counts['closed legal spectator starts rebuilt'], 1);
  // Any of the four could have been the Illusion user, so none loses a spread.
  assert(inf.pokemon.filter(p => p.id.startsWith('p1')).every(p => p.contains({ hp: 0, atk: 0, def: 2, spa: 0, spd: 32, spe: 32 }, 'Timid')));
  console.log('PASS: a Reg M-D team with an Illusion user is searched like any other.');
}

// Restoring the turn after a lead was selected from late in the preview
// must send the search back to that lead if Showdown refuses its move.
if (mine()) {
  for (const [formatid, picks, ...turns] of [
    [bss.formatid, ['team 463', 'team 263'], ['move 1', 'move 1'], ['move 2', 'move 2']],
    ['gen9championsvgc2026regmd', ['team 4531', 'team 2163'], ...[1, 2].map(n => Array(2).fill(`move ${n}, move 1 1`))],
  ]) {
    const roster = [
      { species: 'Hippowdon', ability: 'Sand Stream', moves: ['Yawn'] },
      { species: 'Sableye', ability: 'Prankster', moves: ['Light Screen', 'Reflect'] },
      { species: 'Glimmora', ability: 'Toxic Debris', moves: ['Power Gem'] },
      { species: 'Milotic', ability: 'Competitive', moves: ['Haze', 'Recover', 'Ice Beam'] },
      { species: 'Venusaur', ability: 'Chlorophyll', moves: ['Scary Face'] },
      { species: 'Banette', ability: 'Insomnia', moves: ['Shadow Sneak'] },
    ].map(set => ({ ...set, gender: 'M', nature: 'Serious', evs: { hp: 32, spe: 32, def: 2 } }));
    const team = Teams.pack(checkedTeam(formatid, roster, 'p1'));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team }, p2: { name: 'B', team } });
    for (const choices of [picks, ...turns]) game.makeChoices(...choices);
    const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
    assert.equal(game.turn, 3);
    game.destroy();
    const mistaken = Teams.unpack(team);
    mistaken[3].item = 'Choice Specs';
    const options = {
      formatid, channel: 0, playerNames: ['A', 'B'], observed,
      packedTeams: [Teams.pack(checkedTeam(formatid, mistaken, 'p1')), team],
      stopAtMismatch: true, threads: 1, guessed: sides, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 4, maxProbes: 32,
    };
    const saved = process.env.ENCOREABLE_VERIFY_PROBES;
    try {
      clearCensus();
      process.env.ENCOREABLE_VERIFY_PROBES = '1';
      const trial = await reconstruct({ ...options, snapshotHint: 2 });
      assert.deepEqual(trial.report.diffs[0].refused, ['p1:3']);
      assert(takeCensus().counts['trial continuations verified']);
    } finally {
      if (saved === undefined) delete process.env.ENCOREABLE_VERIFY_PROBES;
      else process.env.ENCOREABLE_VERIFY_PROBES = saved;
    }
  }
  console.log('PASS: a refused move still points to the original preview slot after restoring a selected team.');
}

// Planted battles with a wrong first guess. Two identical
// partials must never supply a complete witness. Compare the cached
// answer with actually replaying all of its choices in the simulator.
// The second case continues the same team from a later turn.
for (const [seed, cap, maxTrials] of [[1, 1, 2], [2, 8, 4]]) {
  const formatid = bss.formatid;
  const { source, played } = await fixture({
    id: `planted:${formatid}:dev:${seed}`, kind: 'planted', channel: 1, format: formatid, cap,
  });
  const trial = {
    formatid, battleDate: source.battleDate, channel: 1, observed: source.lines, playerNames: source.players,
    known: [true, false], maxTrials, threads: 1, sets: [Teams.unpack(played.players[0].team),
      setsFromLog(source.lines, 'p2', formatid, { standIn: true, channel: 1 }).sets],
  };
  const saved = process.env.ENCOREABLE_VERIFY_PROBES;
  try {
    clearCensus();
    process.env.ENCOREABLE_VERIFY_PROBES = '1';
    const fresh = await searchReplay(trial);
    const { counts } = takeCensus();
    assert(counts['identical failed trials verified']);
    assert(counts['first trial probe snapshots']);
    assert(counts['trial probe snapshots verified']);
    if (seed === 2) {
      assert(counts['trial continuations verified']);
      assert(counts['cleared trial probe snapshots']);
    }
    clearCensus();
    delete process.env.ENCOREABLE_VERIFY_PROBES;
    const cached = await searchReplay(trial);
    const reused = takeCensus().counts;
    assert(reused['identical failed trials reused']);
    if (seed === 2) {
      assert(reused['trial continuations reused']);
      assert(reused['trial turn plans reused']);
    }
    assert(!cached.built.report.complete);
    for (const field of ['inputLog', 'pins', 'dice', 'choices', 'report']) {
      assert.deepEqual(cached.built[field], fresh.built[field]);
    }
  } finally {
    if (saved == null) delete process.env.ENCOREABLE_VERIFY_PROBES;
    else process.env.ENCOREABLE_VERIFY_PROBES = saved;
  }
}

// The same random target is available in both battles. A priority
// handler, even one that does nothing here, must prevent the shortcut.
if (mine()) {
  for (const ability of ['Infiltrator', 'Prankster']) {
    const formatid = 'gen9doublesou';
    const packedTeams = [
      [
        { species: 'Whimsicott', ability, moves: ['Dazzling Gleam'] },
        { species: 'Milotic', ability: 'Competitive', moves: ['Protect'] },
      ], [
        { species: 'Garganacl', ability: 'Purifying Salt', moves: ['Recover'] },
        { species: 'Corviknight', ability: 'Pressure', moves: ['Roost'] },
      ],
    ].map((team, s) => Teams.pack(checkedTeam(formatid, team.map(set =>
      ({ ...set, nature: 'Serious', evs: { hp: 4 } })), sides[s])));
    const battle = new Battle({ formatid, seed: '1,2,3,4',
      p1: { name: 'A', team: packedTeams[0] }, p2: { name: 'B', team: packedTeams[1] } });
    battle.makeChoices('team 12', 'team 12');
    battle.makeChoices('move 1, move 1', 'move 1, move 1');
    assert.equal(battle.turn, 2);
    const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
    battle.destroy();
    const saved = process.env.ENCOREABLE_VERIFY_TARGETS;
    try {
      clearCensus();
      process.env.ENCOREABLE_VERIFY_TARGETS = '1';
      const rebuilt = await reconstruct({ formatid, observed, packedTeams, playerNames: ['A', 'B'],
        channel: 0, threads: 1, stopAtMismatch: true, sampleSeed: 1 });
      const { counts } = takeCensus();
      assert(rebuilt.report.complete);
      assert.equal(!!counts['unused priority draws verified'], ability === 'Infiltrator');
      const fresh = await playInput(rebuilt.inputLog);
      assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
    } finally {
      if (saved == null) delete process.env.ENCOREABLE_VERIFY_TARGETS;
      else process.env.ENCOREABLE_VERIFY_TARGETS = saved;
    }
  }
  console.log('PASS: random targets skip only unobserved priority draws.');
}

// The first two leads must keep their original order even after
// one leaves. The third turn then tests the two outgoing speeds.
if (mine()) {
  const formatid = 'gen9championsdoublesou';
  const groups = [
    [{ species: 'Rotom-Wash', ability: 'Levitate', nature: 'Timid',
      moves: ['Light Screen', 'Reflect'], gender: 'N', evs: { spe: 8 } },
      { species: 'Rillaboom', ability: 'Grassy Surge', nature: 'Jolly', moves: ['Swords Dance'] },
      { species: 'Heatran', ability: 'Flash Fire', moves: ['Earth Power'], evs: { spe: 32 } },
      { species: 'Incineroar', ability: 'Intimidate', moves: ['Fake Out'] }],
    [{ species: 'Kingambit', ability: 'Defiant', moves: ['Protect', 'Swords Dance'] },
      { species: 'Pelipper', ability: 'Drizzle', moves: ['Protect', 'Tailwind'] }],
  ];
  const teams = groups.map((group, s) => checkedTeam(formatid, [...group, ...groups[1 - s]].map(set =>
    ({ gender: 'M', nature: 'Serious', evs: { hp: 4 }, ...set })), sides[s]));
  const battle = new Battle({ formatid, seed: '1,2,3,4',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  battle.makeChoices('team 123456', 'team 123456');
  battle.makeChoices('move 1, move 1', 'move 1, move 1');
  battle.makeChoices('move 2, switch 3', 'move 1, move 1');
  battle.makeChoices('switch 3, switch 4', 'move 2, move 2');
  assert.equal(battle.turn, 4);
  const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
  battle.destroy();
  const { built } = await searchReplay({
    formatid, observed, channel: 0, sets: teams, known: [false, true], playerNames: ['A', 'B'], sampleSeed: 1,
  });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
  const replay = await playInput(built.inputLog);
  assert(!replay.errors.length && verifiedReplay(observed, replay.channels[0]).match);
  console.log('PASS: a double switch preserves the earlier order with a third actor.');
}

// Validation can silently rewrite a preview detail. The two leads also
// announce themselves with different kinds of line, in the opposite
// order to their first guessed spreads.
if (mine()) {
  const formatid = 'gen9doublesou';
  const battleDate = '2026-12-19';
  const teams = [
    [{ species: 'Chien-Pao', ability: 'Sword of Ruin', nature: 'Brave', gender: 'N', evs: { hp: 252 } },
      { species: 'Regigigas', ability: 'Slow Start', nature: 'Jolly', gender: 'N', evs: { spe: 252 } },
      { species: 'Greninja', ability: 'Torrent', moves: ['Ice Beam'] }],
    [{ species: 'Ogerpon-Hearthflame', item: 'Hearthflame Mask', ability: 'Mold Breaker' },
      { species: 'Clefairy', ability: 'Friend Guard' }],
  ].map((team, s) => checkedTeam(formatid, team.map(set =>
    ({ gender: 'F', nature: 'Serious', evs: { hp: 4 }, moves: ['Protect'], ...set })), sides[s]));
  const battle = new Battle({ formatid, seed: '1,2,3,4',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  battle.makeChoices('team 123', 'team 12');
  battle.makeChoices('move 1, move 1', 'move 1, move 1');
  assert.equal(battle.turn, 2);
  const logs = extractChannelMessages(battle.log.join('\n'), [0, 2]);
  battle.destroy();
  for (const channel of [2, 0]) {
    const observed = logs[channel];
    const known = [false, channel === 2];
    const sets = sides.map((side, s) => known[s] ? teams[s] :
      guessTeam(formatid, setsFromLog(observed, side, formatid, { standIn: true, channel }).sets, battleDate));
    const probe = sets[0].map(set => ({ ...set, nature: 'Serious', evs: { hp: 1 } }));
    assert.equal(checkedTeam(formatid, probe, 'p1')[2].gender, 'F');
    const trial = await searchReplay({ formatid, battleDate, observed, channel, sets, known,
      playerNames: ['A', 'B'], sampleSeed: 1 });
    assert(trial.built.report.complete, JSON.stringify(trial.built.report.diffs));
    const replay = await playInput(trial.built.inputLog);
    assert(!replay.errors.length && verifiedReplay(observed, replay.channels[channel]).match);
  }
  console.log('PASS: a hidden team keeps the preview gender and the order of distinct lead announcements.');
}

// With one wrong attacking spread, the reader tries the other targets
// after the right one fails. A roll after the printed target cannot
// repair the target. Compare the entire failed search and a real success.
if (mine()) {
  const formatid = 'gen9doublesou';
  const teams = [
    [{ species: 'Scizor', ability: 'Technician', moves: ['Swords Dance'] },
      { species: 'Landorus', ability: 'Sheer Force', moves: ['Earth Power'], gender: 'M' }],
    [{ species: 'Sinistcha', ability: 'Hospitality', moves: ['Matcha Gotcha'], gender: 'N' },
      { species: 'Sneasler', ability: 'Unburden', moves: ['Fake Out'] }],
  ].map((team, s) => checkedTeam(formatid, team.map(set =>
    ({ gender: 'F', nature: 'Serious', evs: { hp: 4 }, ...set })), sides[s]));
  const battle = new Battle({ formatid, seed: '1,2,3,4',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  battle.makeChoices('team 12', 'team 12');
  battle.makeChoices('move 1, move 1 1', 'move 1, move 1 2');
  assert.equal(battle.turn, 2);
  const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
  battle.destroy();
  for (const correct of [false, true]) {
    const trial = structuredClone(teams);
    if (!correct) Object.assign(trial[1][1], { evs: { atk: 252 }, nature: 'Adamant' });
    const options = { formatid, observed, packedTeams: trial.map(team => Teams.pack(team)), playerNames: ['A', 'B'],
      channel: 0, guessed: sides, threads: 1, sampleSeed: 1, stopAtMismatch: true, fixedReadings: true,
      maxBacktracks: 2, maxDieBacktracks: 0, maxProbes: 160, maxVariants: 8 };
    const expected = await reconstruct(options);
    clearCensus();
    const got = await reconstruct({ ...options, trialPlan: {} });
    const { counts } = takeCensus();
    assert.equal(got.report.complete, correct);
    assert.deepEqual(got.report, expected.report);
    assert.deepEqual(got.inputLog, expected.inputLog);
    if (!correct) assert(counts['damage roll probes reused after a different target'] ||
      counts['damage roll probes verified after a different target']);
  }
  console.log('PASS: a damage roll after a different target preserves the full search result.');
}

// An effect can call the Pokémon's own heal method after another
// effect prevents battle-level healing. Replay that same call in
// the HP probes, including when a supplied set is on the other side.
if (mine()) {
  const formatid = bss.formatid;
  const leads = [
    { species: 'Hatterene', ability: 'Healer', nature: 'Bold', moves: ['Psychic Noise'],
      evs: { hp: 32, spe: 32, def: 2 } },
    { species: 'Slowking-Galar', ability: 'Regenerator', nature: 'Careful', moves: ['Chilly Reception'],
      evs: { hp: 32, def: 2 } },
  ];
  const teams = packedTeams.map((packed, i) => checkedTeam(formatid, Teams.unpack(packed)
    .with(0, { name: leads[i].species, level: 50, gender: 'F', item: '', ...leads[i] }), sides[i]));
  const game = new Battle({ formatid, seed: '1,2,3,4',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  game.makeChoices('team 123', 'team 123');
  game.makeChoices('move 1', 'move 1');
  game.makeChoices('', 'switch 2');
  const log = extractChannelMessages(game.log.join('\n'), [1])[1];
  assert(log.some(l => l.includes('|move: Heal Block')));
  assert(log.some(l => l.startsWith('|-heal|p2a:') && l.includes('ability: Regenerator')));
  const knowledge = new Map(teams.flatMap((team, s) =>
    team.map((set, i) => [`p${s + 1}:${i}`, freshKnowledge(set, !s || i !== 0)])));
  const pass = await evidencePass({ inputLog: game.inputLog, channel: 1, observed: log, cache: new Map(), knowledge });
  game.destroy();
  const r = pass.recs.find(r => r.id === 'p2:0');
  const kn = knowledge.get(r.id);
  intersectKnowledge(kn, r.keys, r.flat, r.ties);
  assert(containsSpread(kn, leads[1].evs, leads[1].nature), 'the direct heal lost the planted spread');
}

// An entrant can take damage and faint without ever revealing its
// disguise. The displayed teammate's HP belongs to its own entrance.
if (mine()) {
  const formatid = 'gen9championsou';
  const base = [
    ['Kingambit', 'Supreme Overlord', 'Kowtow Cleave', 'Stealth Rock'],
    ['Hydreigon', 'Levitate'], ['Kleavor', 'Sharpness'], ['Garchomp', 'Rough Skin'],
    ['Primarina', 'Torrent'], ['Corviknight', 'Pressure'],
  ];
  const teams = sides.map((side, s) => checkedTeam(formatid, (s
    ? base.with(0, ['Zoroark-Hisui', 'Illusion', 'Nasty Plot']) : base
  ).map(([species, ability, ...moves], i) => ({
    name: species, species, ability, moves: moves.length ? moves : ['Protect'],
    level: 50, gender: 'F', item: s && !i ? 'Focus Sash' : '', nature: 'Adamant', evs: { atk: 32, spe: 32, hp: 2 },
  })), side));
  const game = new Battle({ formatid, seed: '1,2,3,4',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  game.makeChoices('team 123456', 'team 123456');
  game.makeChoices('move 1', 'move 1');
  game.makeChoices('move 2', 'switch 6');
  game.makeChoices('move 1', 'switch 6');
  game.makeChoices('', 'switch 6');
  const log = extractChannelMessages(game.log.join('\n'), [2])[2];
  assert(log.some(l => l.startsWith('|-damage|p2a: Corviknight|0 fnt|[from] Stealth Rock')));
  const knowledge = new Map(teams.flatMap((team, s) =>
    team.map((set, i) => [`p${s + 1}:${i}`, freshKnowledge(set, !!s)])));
  const pass = await evidencePass({ inputLog: game.inputLog, channel: 2, observed: log, cache: new Map(), knowledge });
  game.destroy();
  for (const r of pass.recs) {
    const kn = knowledge.get(r.id);
    intersectKnowledge(kn, r.keys, r.flat, r.ties);
    const set = teams[Number(r.id[1]) - 1][Number(r.id[3])];
    assert(containsSpread(kn, set.evs, set.nature), `disguised entry lost ${r.id}`);
  }
}

// No log shows a happiness. The first guess gives the move its full power, and a
// hit that went by it proves nothing about the stats of a hidden attacker.
if (mine()) {
  const formatid = 'gen9championsnationaldex', dex = Dex.forFormat(formatid);
  assert.deepEqual([['Frustration'], ['Protect', 'Return'], ['Protect']].map(moves => happinessFor(dex, moves)), [0, 255, undefined]);
  const play = (nature, atk, happiness, seed) => {
    const teams = [
      { species: 'Lopunny', ability: 'Limber', moves: ['Return'], nature, evs: { atk }, happiness },
      { species: 'Slowbro', ability: 'Oblivious', moves: ['Slack Off'], nature: 'Bold', evs: { hp: 32, def: 32 } },
    ].map((set, s) => checkedTeam(formatid, [{ name: set.species, level: 100, gender: 'F', item: '', ...set }], sides[s]));
    const game = new Battle({ formatid, seed: `${seed},2,3,4`,
      p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
    if (game.requestState === 'teampreview') game.makeChoices('team 1', 'team 1');
    game.makeChoices('move 1', 'move 1');
    const { inputLog } = game, log = extractChannelMessages(game.log.join('\n'), [2])[2].filter(line => !line.startsWith('|t:|'));
    game.destroy();
    return { teams, inputLog, log };
  };
  let same = 0;
  for (let seed = 1; seed <= 60 && same < 6; seed++) {
    const real = play('Adamant', 32, 175, seed), guess = play('Docile', 0, 255, seed);
    if (real.log.join() !== guess.log.join()) continue;
    same++;
    const knowledge = new Map(guess.teams.flatMap((team, s) => team.map((set, i) => [`p${s + 1}:${i}`, freshKnowledge(set, !!s)])));
    const pass = await evidencePass({ inputLog: guess.inputLog, channel: 2, observed: guess.log, cache: new Map(), knowledge });
    const kn = knowledge.get('p1:0'), rec = pass.recs.find(r => r.id === 'p1:0');
    intersectKnowledge(kn, rec.keys, rec.flat, rec.ties);
    assert(containsSpread(kn, real.teams[0][0].evs, 'Adamant'), `a lower happiness is excluded, seed ${seed}`);
  }
  assert(same > 2, String(same));
  console.log('PASS: happiness is guessed for the most power and never read off a hit.');
}

// A Tera decision and its type are separate parts of the input log. The
// former must come from the request even if the move has no target.
const sv = 'gen9ou';
assert(replayFormat(sv));
const svTeams = [
  { species: 'Gholdengo', ability: 'Good as Gold', item: 'Leftovers', teraType: 'Water', nature: 'Timid' },
  { species: 'Dragonite', ability: 'Multiscale', item: 'Leftovers', teraType: 'Normal', nature: 'Adamant' },
].map((set, i) => Teams.pack(checkedTeam(sv, [{
  ...set, name: set.species, moves: ['Protect'], evs: { hp: 255, def: 255 }, ivs: { atk: 0, spe: 4 },
}], sides[i])));
const tera = new Battle({ formatid: sv, seed: '1,2,3,4',
  p1: { name: 'Left', team: svTeams[0] }, p2: { name: 'Right', team: svTeams[1] } });
tera.makeChoices('team 1', 'team 1');
assert(tera.p1.activeRequest.active[0].canTerastallize);
tera.makeChoices('move 1 terastallize', 'move 1');
const publicSv = extractChannelMessages(tera.log.join('\n'), [0])[0];
tera.destroy();
const revelation = setsFromLog(publicSv, 'p1', sv).sets[0];
assert.equal(revelation.teraType, 'Water');
assert(!setsFromLog(publicSv, 'p2', sv).sets[0].teraType);
const teraReplay = await reconstruct({
  formatid: sv, packedTeams: svTeams, playerNames: ['Left', 'Right'], observed: publicSv, channel: 0, threads: 1,
});
assert(teraReplay.report.complete, JSON.stringify(teraReplay.report.diffs));
assert(teraReplay.inputLog.some(line => line.startsWith('>p1 move ') && line.includes('terastallize')));
console.log('PASS: Generation 9 EVs and IVs, revealed Tera type and singles Tera choice.');

// An inconsistent supplied or revealed item must not become an
// empty slot just because that would remove an extra announcement.
const announcedItem = Teams.unpack(svTeams[0]);
announcedItem[0].item = 'Air Balloon';
Object.defineProperty(announcedItem[0], 'boxes', { value: { item: 'read' } });
const fixedItem = await searchReplay({
  formatid: sv, playerNames: ['Left', 'Right'], observed: publicSv, channel: 0,
  sets: [announcedItem, Teams.unpack(svTeams[1])], known: [false, true], maxTrials: 4,
});
assert(!fixedItem.built.report.complete);
assert.equal(fixedItem.sets[0][0].item, 'Air Balloon');

// Removing an unshown item may expose another question from Showdown.
// The switch must avoid both the extra announcement and the HP loss.
const hazardTeams = [
  [Teams.unpack(svTeams[1])[0], { ...Teams.unpack(svTeams[0])[0], item: 'Heavy-Duty Boots' }],
  [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { spe: 252 }, moves: ['Spikes', 'Protect'] }],
].map((t, i) => checkedTeam(sv, t, sides[i]));
const hazards = new Battle({ formatid: sv, seed: '1,2,3,4',
  p1: { name: 'A', team: Teams.pack(hazardTeams[0]) }, p2: { name: 'B', team: Teams.pack(hazardTeams[1]) } });
hazards.makeChoices('team 12', 'team 1');
hazards.makeChoices('move 1', 'move 1');
hazards.makeChoices('switch 2', 'move 2');
const hazardLog = extractChannelMessages(hazards.log.join('\n'), [0])[0];
hazards.destroy();
const mistakenItem = Teams.unpack(Teams.pack(hazardTeams[0]));
mistakenItem[1].item = 'Air Balloon';
Object.defineProperty(mistakenItem[1], 'boxes', { value: { item: 'assumed' } });
const switching = await searchReplay({
  formatid: sv, playerNames: ['A', 'B'], observed: hazardLog, channel: 0,
  sets: [mistakenItem, hazardTeams[1]], known: [false, true], maxTrials: 8,
});
assert(switching.built.report.complete, JSON.stringify(switching.built.report.diffs));
assert.equal(toID(switching.sets[0][1].item), 'heavydutyboots');
console.log('PASS: item retries respect revealed values and follow newly exposed equipment checks.');

// Both transformations are in slot b. Each attacking move has its own
// explicit target. The two-Pokémon teams use the whole roster.
const svDoubles = 'gen9doublesou';
const duo = TeamValidator.get(svDoubles);
assert(replayFormat(svDoubles));
assert.equal(duo.format.gameType, 'doubles');
assert.equal(duo.ruleTable.minTeamSize, 2);
assert.equal(duo.ruleTable.pickedTeamSize, null);
assert(!duo.ruleTable.has('terastalclause'));
const pair = Teams.pack(checkedTeam(svDoubles, svTeams.map((packed, i) => ({
  ...Teams.unpack(packed)[0], moves: [i ? 'Protect' : 'Shadow Ball'],
})), 'p1'));
const paired = new Battle({ formatid: svDoubles, seed: '1,2,3,4',
  p1: { name: 'A', team: pair }, p2: { name: 'B', team: pair } });
paired.makeChoices('team 12', 'team 12');
paired.makeChoices('move 1 +2, move 1 terastallize', 'move 1 +1, move 1 terastallize');
const publicDuo = extractChannelMessages(paired.log.join('\n'), [0])[0];
paired.destroy();
assert.equal(publicDuo.filter(l => l.startsWith('|-terastallize|')).length, 2);
const duoReplay = await reconstruct({
  formatid: svDoubles, packedTeams: [pair, pair], playerNames: ['A', 'B'], observed: publicDuo, channel: 0, threads: 1,
});
assert(duoReplay.report.complete, JSON.stringify(duoReplay.report.diffs));
assert.equal(duoReplay.inputLog.filter(l => /, move protect terastallize$/.test(l)).length, 2);

// Two spread attacks followed by an item recovery. The proposed HP
// edit needs an earlier roll to keep both printed damage lines.
if (mine()) {
  const teams = [
    [
      { species: 'Magnezone', ability: 'Magnet Pull', item: 'Air Balloon', nature: 'Timid',
        evs: { hp: 7, atk: 59, def: 102, spa: 53, spd: 71, spe: 17 }, moves: ['Electroweb'] },
      { species: 'Gouging Fire', ability: 'Protosynthesis', item: 'Life Orb', nature: 'Bold',
        evs: { hp: 96, atk: 48, def: 73, spa: 49, spd: 30, spe: 96 }, moves: ['Breaking Swipe'] },
    ], [
      { species: 'Araquanid', ability: 'Water Absorb', item: 'Sitrus Berry', nature: 'Hasty', gender: 'F',
        evs: { hp: 25, atk: 4, def: 61, spa: 4, spd: 14, spe: 48 }, moves: ['Sticky Web'] },
      { species: 'Blissey', ability: 'Natural Cure', nature: 'Bold',
        evs: { hp: 252, def: 252, spe: 4 }, moves: ['Calm Mind'] },
    ],
  ].map((team, i) => checkedTeam(svDoubles, team, sides[i]));
  const battle = new Battle({ formatid: svDoubles, seed: '1,2,3,4',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  battle.makeChoices('team 12', 'team 12');
  battle.makeChoices('move 1, move 1', 'move 1, move 1');
  const built = { inputLog: battle.inputLog.slice(), rawLog: battle.log.slice() };
  battle.destroy();
  const observed = extractChannelMessages(built.rawLog.join('\n'), [1])[1];
  const actual = '|-heal|p2a: Araquanid|61/100|[from] item: Sitrus Berry';
  const expected = actual.replace('61/100', '60/100');
  assert(observed.includes(actual));
  assert.equal(observed.filter(l => l.startsWith('|-damage|p2a: Araquanid|')).length, 2);
  const edits = await evProposals({ sets: teams, built }, {}, { s: 1, i: 0, side: 'p2' },
    { turn: 1, actual, expected }, observed, 1, trainingFor(svDoubles));
  const edit = edits.find(e => e.rolls?.length);
  assert(edit);
  const [victim, ally] = teams[1];
  const set = { ...victim, nature: edit.nature, evs: { ...victim.evs, hp: edit.hp, [edit.stat]: edit.v } };
  const input = built.inputLog.slice();
  const team = Teams.pack(checkedTeam(svDoubles, [set, ally], 'p2'));
  input[input.findIndex(l => l.startsWith('>player p2 '))] = '>player p2 ' + JSON.stringify({ name: 'B', team });
  input.splice(1, 0, atLine(Object.fromEntries(edit.rolls)));
  const fresh = await playInput(input);
  assert(!fresh.errors.length && verifiedReplay(observed.map(l => l === actual ? expected : l), fresh.channels[1]).match);
  console.log('PASS: a new recovery keeps both spread hits under the proposed investments and rolls.');
}

// A forced move has no target in this request. Showdown accepts
// the slot, but reading the serialized move name can require a target.
if (mine()) {
  const packedTeams = [
    [
      { species: 'Espeon', ability: 'Synchronize', moves: ['Calm Mind'], gender: 'M' },
      { species: 'Regigigas', ability: 'Slow Start', moves: ['Giga Impact'] },
    ],
    [
      { species: 'Snorlax', ability: 'Thick Fat', moves: ['Curse'], gender: 'M' },
      { species: 'Comfey', ability: 'Triage', moves: ['Calm Mind', 'Draining Kiss'], gender: 'F' },
    ],
  ].map((team, i) => Teams.pack(checkedTeam(svDoubles,
    team.map(set => ({ ...set, nature: 'Serious', evs: { hp: 4 } })), sides[i])));
  const battle = new Battle({ formatid: svDoubles, seed: '1,2,3,6',
    p1: { name: 'A', team: packedTeams[0] }, p2: { name: 'B', team: packedTeams[1] } });
  battle.makeChoices('team 12', 'team 12');
  battle.makeChoices('move 1, move 1 +1', 'move 1, move 1');
  assert.equal(battle.p1.activeRequest.active[1].moves[0].target, undefined);
  battle.makeChoices('move 1, move 1', 'move 1, move 2 +1');
  assert.equal(battle.turn, 3);
  const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
  battle.destroy();
  const options = { formatid: svDoubles, packedTeams, observed, channel: 0, playerNames: ['A', 'B'],
    sampleSeed: 1, threads: 1, guessed: sides, maxVariants: 8, maxBacktracks: 1, maxDieBacktracks: 0,
    maxProbes: 100, stopAtMismatch: true, fixedReadings: true };
  const full = await reconstruct(options);
  assert(full.report.complete);
  // A failed trial with a pin on turn two retries from the snapshot.
  // Search hints depend on replaying that trial's commands correctly.
  const pins = full.pins;
  const last = full.dice.filter(d => d.mark === 2).at(-1);
  pins.subs[last.i] = last.value;
  const foe = Teams.unpack(packedTeams[1]);
  Object.assign(foe[1], { evs: { spa: 252 }, nature: 'Modest' });
  packedTeams[1] = Teams.pack(checkedTeam(svDoubles, foe, 'p2'));
  const original = await reconstruct({ ...options, pins });
  clearCensus();
  const resumed = await reconstruct({ ...options, pins, trialPlan: {}, snapshotHint: 2 });
  const { counts } = takeCensus();
  assert(counts['trial continuations reused'] || counts['trial continuations verified']);
  assert.equal(resumed.report.diffs[0].turn, 2);
  assert.deepEqual(resumed.inputLog, original.inputLog);
  const fresh = await playInput(resumed.inputLog);
  assert(!fresh.errors.length && fresh.channels[0].includes('|turn|3'));
  console.log('PASS: a forced move keeps its target when replaying a failed doubles trial from a snapshot.');
}

// The validator accepts this item with the observed moves, but the
// request rejects a choice before any of the four actors can print a
// line. Include another usable move so this really is a refused choice.
// Keep a supplied partner and opponent fixed while trying another item.
const mistaken = Teams.unpack(pair);
mistaken[1].item = 'Assault Vest';
mistaken[1].moves.push('Dragon Claw');
checkedTeam(svDoubles, mistaken, 'p1');
Object.defineProperty(mistaken[1], 'boxes', { value: { item: 'assumed' } });
const refused = await reconstruct({
  formatid: svDoubles, packedTeams: [Teams.pack(mistaken), pair], playerNames: ['A', 'B'], observed: publicDuo,
  channel: 0, threads: 1, stopAtMismatch: true, maxBacktracks: 0, maxDieBacktracks: 0,
});
assert.deepEqual(refused.report.diffs[0].refused, ['p1:1']);
const retried = await searchReplay({
  formatid: svDoubles, sets: [mistaken, Teams.unpack(pair)], known: [false, true], observed: publicDuo,
  channel: 0, playerNames: ['A', 'B'], maxTrials: 16, pin: { id: 'p1:0', evs: mistaken[0].evs },
});
assert(retried.built.report.complete, JSON.stringify(retried.built.report.diffs));
assert.notEqual(toID(retried.sets[0][1].item), 'assaultvest');
console.log('PASS: Gen 9 Doubles OU with two Pokémon per team, both second slots Terastallizing and explicit targets.');

// A refused move is named in the replay, so it is the first choice tried for whoever was refused it.
if (mine()) {
  const teams = [
    { species: 'Tornadus', ability: 'Prankster', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Taunt'] },
    { species: 'Bronzong', ability: 'Levitate', nature: 'Relaxed', evs: { hp: 252, def: 252 },
      moves: ['Bulldoze', 'Gyro Ball', 'Protect', 'Trick Room'] },
  ].map((set, i) => Teams.pack(checkedTeam('gen9ou', [set], sides[i])));
  const battle = new Battle({ formatid: 'gen9ou', seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  battle.makeChoices('team 1', 'team 1');
  battle.makeChoices('move 1', 'move 4');
  const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
  battle.destroy();
  assert(observed.includes('|cant|p2a: Bronzong|move: Taunt|Trick Room'), observed.join('\n'));
  const built = await reconstruct({ formatid: 'gen9ou', observed, channel: 0, packedTeams: teams, playerNames: ['A', 'B'],
    sampleSeed: 1, threads: 1, maxVariants: 1, stopAtMismatch: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
}

// The hits of a Beat Up tell in which order a bench that never came in stands.
if (mine()) {
  const teams = [
    [['Weavile', 'Pressure', 'Beat Up'], ['Clefable', 'Magic Guard', 'Protect'], ['Blissey', 'Natural Cure', 'Protect'], ['Garchomp', 'Rough Skin', 'Protect'],
      ['Smeargle', 'Own Tempo', 'Protect'], ['Dragonite', 'Inner Focus', 'Protect']],
    [['Dondozo', 'Unaware', 'Curse'], ['Skeledirge', 'Unaware', 'Protect']],
  ].map((team, i) => Teams.pack(checkedTeam(svDoubles, team.map(([species, ability, move]) => (
    { species, ability, nature: 'Serious', evs: { hp: 252, atk: 252 }, moves: [move] })), sides[i])));
  const battle = new Battle({ formatid: svDoubles, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  battle.makeChoices('team 124635', 'team 12');
  battle.makeChoices('move 1 +1, move 1', 'move 1, move 1');
  battle.makeChoices('move 1 +1, move 1', 'move 1, move 1');
  const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
  battle.destroy();
  assert(observed.some(line => /^\|-hitcount\|p2a: Dondozo\|6/.test(line)), observed.join('\n'));
  const built = await reconstruct({ formatid: svDoubles, observed, channel: 0, packedTeams: teams, playerNames: ['A', 'B'],
    sampleSeed: 1, threads: 1, maxVariants: 1, stopAtMismatch: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
}

// Changing either lead in isolation still prints an extra announcement
// at the very same position. Both hidden abilities have to change.
if (mine()) {
  const quiet = checkedTeam(svDoubles, [
    { species: 'Indeedee-F', ability: 'Synchronize', gender: 'F' },
    { species: 'Torkoal', ability: 'White Smoke', gender: 'M' },
  ].map(set => ({ ...set, moves: ['Protect'], evs: { hp: 252 }, nature: 'Serious' })), 'p1');
  const battle = new Battle({ formatid: svDoubles, seed: '1,2,3,4',
    p1: { name: 'A', team: Teams.pack(quiet) }, p2: { name: 'B', team: pair } });
  battle.makeChoices('team 12', 'team 12');
  battle.makeChoices('move 1, move 1', 'move 1 +1, move 1');
  const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
  battle.destroy();
  const loud = quiet.map((set, i) => Object.defineProperty({ ...set, ability: i ? 'Drought' : 'Psychic Surge' },
    'boxes', { value: { ability: 'assumed' } }));
  const trial = await searchReplay({
    formatid: svDoubles, known: [false, true], observed, channel: 0,
    sets: [loud, Teams.unpack(pair)], playerNames: ['A', 'B'], maxTrials: 6,
  });
  assert(trial.built.report.complete, JSON.stringify(trial.built.report.diffs));
  assert(trial.sets[0].every((set, i) => set.ability !== loud[i].ability));
}

// Exact HP and the order of two known moves constrain EV/IV pairs.
// The real investments must remain among them, including after saving.
const runner = { name: 'Gholdengo', species: 'Gholdengo', ability: 'Good as Gold', item: 'Leftovers',
  level: 100, nature: 'Timid', teraType: 'Water', moves: ['Protect'], evs: { hp: 4, spa: 252, spe: 252 } };
const rival = { name: 'Dragonite', species: 'Dragonite', ability: 'Multiscale', item: 'Heavy-Duty Boots',
  level: 100, nature: 'Jolly', moves: ['Protect'], evs: { hp: 96, atk: 200, spe: 212 }, gender: 'F' };
const race = new Battle({ formatid: sv, seed: '1,2,3,4', p1: { name: 'A', team: Teams.pack([runner]) },
  p2: { name: 'B', team: Teams.pack([rival]) } });
race.makeChoices('team 1', 'team 1');
race.makeChoices('move 1 terastallize', 'move 1');
const asPlayer = extractChannelMessages(race.log.join('\n'), [1])[1];
const raceHP = race.p1.active[0].maxhp;
const raceSpeed = race.p1.active[0].storedStats.spe;
race.destroy();
const trained = await inferSpreads({ formatid: sv, observed: asPlayer, playerNames: ['A', 'B'], channel: 1,
  sets: [[runner], [rival]], known: [false, true], threads: 1, battleDate: '2026-12-19' });
assert(trained.complete);
const effort = JSON.parse(JSON.stringify(inferenceRecord(trained, ['p1']))).pokemon[0];
assert(effort.stats.spe.min > 0 && effort.stats.hp.max < 255);
assert.deepEqual(effort.initialStats.hp, { min: raceHP, max: raceHP, count: 1 });
assert(effort.initialStats.spe.min <= raceSpeed && effort.initialStats.spe.max >= raceSpeed);
assert(trained.events.some(e => e.cuts.some(c => c.initialStats?.spe)));
assert(acceptsEVs(effort.knowledge, runner.evs, runner.nature, { hp: 31 }));
assert(!acceptsEVs(effort.knowledge, runner.evs, runner.nature, { hp: 0 }));
const values = evValues(effort.knowledge);
const adjusted = moveEV(effort.knowledge, values, trained.picks[0][0], 'hp', effort.stats.hp.max);
assert(acceptsEVs(effort.knowledge, adjusted.spread));
console.log('PASS: Showdown HP and Speed projections, serialized EV/IV pairs and linked EV sliders.');

const lowIV = { ...runner, item: 'Air Balloon', ivs: { hp: 5 }, evs: { spe: 252, spa: 252 } };
const otherLead = { ...rival, moves: ['Dragon Dance'] };
const opening = new Battle({ formatid: sv, seed: '1,2,3,4', p1: { name: 'A', team: Teams.pack([lowIV]) },
  p2: { name: 'B', team: Teams.pack([otherLead]) } });
opening.makeChoices('team 1', 'team 1');
opening.makeChoices('move 1', 'move 1');
const privateLines = extractChannelMessages(opening.log.join('\n'), [1])[1];
opening.destroy();
const missing = setsFromLog(privateLines, 'p1', sv, { standIn: true, channel: 1 }).sets;
const seeded = await searchReplay({ formatid: sv, observed: privateLines, playerNames: ['A', 'B'], channel: 1,
  sets: [missing, [otherLead]], known: [false, true], threads: 1, maxTrials: 1, battleDate: '2026-12-19' });
assert(seeded.built.report.complete, JSON.stringify(seeded.built.report.diffs));
console.log('PASS: an exact private maximum below the default IV range starts with a matching legal team.');

// On this small domain, choosing a second investment under a different
// nature would fit the budget but cannot describe one Pokémon. Two
// natures agree on a whole row and must not double-count the vectors.
const correlated = evKnowledge({ cap: 2, ivCap: 1, budget: 3 });
for (const stat of ['atk', 'spe']) {
  const low = [3, 0, 0], high = [0, 0, 3];
  correlated.pairs[stat] = [3, 0, 3];
  correlated.conditional[stat] = [
    { natures: ['Timid', 'Hasty'], pairs: stat === 'atk' ? low : high },
    { natures: ['Adamant'], pairs: stat === 'atk' ? high : low },
    { natures: ['Quiet'], pairs: high },
  ];
}
const domain = evSummary(correlated);
assert.equal(domain.spreads, 10);
assert.deepEqual(domain.natures, ['Timid', 'Hasty', 'Adamant']);
assert.equal(domain.stats.hp.max, 1);
assert(!acceptsEVs(correlated, { atk: 0, spe: 0 }));
const timid = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 2 };
const either = evValues(correlated);
assert.deepEqual(either.atk, [0, 2]);
assert.deepEqual(evReach(correlated, either, timid).atk, [0]);
const shifted = moveEV(correlated, either, timid, 'atk', 2);
assert.equal(shifted.spread.spe, 0);
assert(acceptsEVs(correlated, shifted.spread, 'Adamant'));
const seeds = evSeeds(correlated, shifted.spread, 'Timid', { atk: 0 });
assert.deepEqual(seeds.map(s => s.nature), ['Adamant']);
assert.equal(seeds[0].ivs.atk, 0);
assert(acceptsEVs(correlated, shifted.spread, seeds[0].nature, seeds[0].ivs));
console.log('PASS: a common nature and EV budget govern counts, marginal ranges and slider moves.');

// Check joint counts against a tiny complete table. Columns are
// simulator stat indices, unrelated to the ordinal of an EV or IV.
if (mine()) {
  const k = evKnowledge({ cap: 2, ivCap: 1, budget: 4 });
  const a = { indices: [1, 0, 2], rows: [[1, 2], [0, 1], [2, 3]] };
  const b = { indices: [0, 1, 2], rows: [[2, 1], [3, 0], [1, 1]] };
  k.link = { stat: 'spd', hp: a, support: ['8', '4', '2', '1'], groups: [
    { natures: ['Timid', 'Hasty'], ...a }, { natures: ['Quiet'], ...b },
  ] };
  k.pairs.hp = [3, 2, 1];
  k.pairs.spd = [3, 3, 3];
  k.conditional.spd = [{ natures: ['Timid', 'Hasty'], pairs: [1, 3, 3] }, { natures: ['Quiet'], pairs: [3, 0, 2] }];
  const ids = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
  const expected = new Set();
  for (let n = 0; n < 3 ** ids.length; n++) {
    const evs = Object.fromEntries(ids.map((s, j) => [s, Math.floor(n / 3 ** j) % 3]));
    if (ids.reduce((sum, s) => sum + evs[s], 0) > k.budget) continue;
    for (const [i, group] of k.link.groups.entries()) for (const hp of [0, 1]) for (const spd of [0, 1]) {
      const match = !!(k.pairs.hp[evs.hp] & (1 << hp)) && !!(k.conditional.spd[i].pairs[evs.spd] & (1 << spd)) &&
        a.rows[a.indices[evs.hp]][hp] + group.rows[group.indices[evs.spd]][spd] === 3;
      assert.equal(acceptsEVs(k, evs, group.natures[0], { hp, spd }), match);
      if (match) expected.add(n);
    }
    assert.equal(acceptsEVs(k, evs), expected.has(n));
  }
  assert.equal(evSummary(k).spreads, expected.size);
  console.log('PASS: joint HP and stored-stat support counts a vector only once across natures and IVs.');
}


// Damage on a player's screen gives a range of possible stored stats.
// The same public hit must not be used as if a hidden item were known.
const damageTeams = [
  { ...runner, nature: 'Modest', moves: ['Shadow Ball'], teraType: undefined },
  { ...rival, ability: 'Inner Focus', nature: 'Serious', item: 'Leftovers', moves: ['Dragon Dance'],
    evs: { hp: 252, atk: 252, def: 4 } },
].map((set, i) => checkedTeam(sv, [set], sides[i]));
const damageBattle = new Battle({ formatid: sv, seed: '1,2,3,4',
  p1: { name: 'A', team: Teams.pack(damageTeams[0]) }, p2: { name: 'B', team: Teams.pack(damageTeams[1]) } });
damageBattle.makeChoices('team 1', 'team 1');
damageBattle.makeChoices('move 1', 'move 1');
const defenderLog = extractChannelMessages(damageBattle.log.join('\n'), [2])[2];
damageBattle.destroy();
const inferHit = set => inferSpreads({ formatid: sv, observed: defenderLog, playerNames: ['A', 'B'], channel: 2,
  sets: [[set], damageTeams[1]], known: [false, true], threads: 1, battleDate: '2026-12-19' });
const plantedHit = damageTeams[0][0];
const measuredHit = await inferHit({ ...plantedHit, nature: '', evs: {}, ivs: undefined });
assert(measuredHit.complete);
assert(measuredHit.events.some(e => e.damage));
const attack = measuredHit.pokemon[0];
assert(attack.stats.spa.min > 0);
assert(attack.contains(plantedHit.evs, plantedHit.nature, plantedHit.ivs));
const unknownHit = await inferHit(setsFromLog(defenderLog, 'p1', sv, { standIn: true, channel: 2 }).sets[0]);
assert(unknownHit.complete);
assert(unknownHit.equipment.get('p1:0').items.length > 1);
assert(unknownHit.events.some(e => e.damage));
const uncertainAttack = unknownHit.pokemon[0];
assert.equal(uncertainAttack.stats.spa.min, 0);
assert(uncertainAttack.contains(plantedHit.evs, plantedHit.nature, plantedHit.ivs));
assert(uncertainAttack.spreads > attack.spreads);
// A second legal attacker produces exactly the same private view.
// Knowing the first item rules this spread out. Hiding it must keep both.
const otherHit = checkedTeam(sv, [{ ...plantedHit, item: 'Spell Tag', nature: 'Serious',
  evs: { hp: 4, spa: 128, spe: 252 } }], 'p1')[0];
const otherBattle = new Battle({ formatid: sv, seed: '1,2,3,4',
  p1: { name: 'A', team: Teams.pack([otherHit]) }, p2: { name: 'B', team: Teams.pack(damageTeams[1]) } });
otherBattle.makeChoices('team 1', 'team 1');
otherBattle.makeChoices('move 1', 'move 1');
const otherView = extractChannelMessages(otherBattle.log.join('\n'), [2])[2];
otherBattle.destroy();
assert(verifiedReplay(defenderLog, otherView).match);
assert(!attack.contains(otherHit.evs, otherHit.nature, otherHit.ivs));
assert(uncertainAttack.contains(otherHit.evs, otherHit.nature, otherHit.ivs));
for (const set of [plantedHit, otherHit]) {
  assert(unknownHit.equipment.get('p1:0').items.some(item => toID(item) === toID(set.item)));
}
console.log('PASS: damage projects a stored stat back to EVs and IVs and leaves unresolved equipment open.');

// An unshown item on a partner can leave every step of a hit
// unchanged. An unshown item on the attacker can change its power.
if (mine()) {
  for (const item of ['Life Orb', 'Spell Tag']) {
    const partner = { species: 'Rotom-Wash', ability: 'Levitate', item: 'Sitrus Berry', nature: 'Bold',
      moves: ['Protect'], evs: { hp: 252, def: 252, spe: 4 } };
    const teams = [[{ ...plantedHit, item }, partner], [...damageTeams[1], partner]]
      .map((team, i) => checkedTeam(svDoubles, team, sides[i]));
    const battle = new Battle({ formatid: svDoubles, seed: '1,2,3,4',
      p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
    battle.makeChoices('team 12', 'team 12');
    battle.makeChoices('move 1 1, move 1', 'move 1, move 1');
    const observed = extractChannelMessages(battle.log.join('\n'), [2])[2];
    battle.destroy();
    const sets = [setsFromLog(observed, 'p1', svDoubles, { standIn: true, channel: 2 }).sets, teams[1]];
    const inf = await inferSpreads({ formatid: svDoubles, observed, playerNames: ['A', 'B'], channel: 2,
      sets, known: [false, true], threads: 1, battleDate: '2026-12-19', maxTrials: 160 });
    const attacker = inf.pokemon.find(p => p.id === 'p1:0');
    assert(inf.complete);
    assert(inf.equipment.get('p1:1').items.length > 1);
    assert(inf.events.some(e => e.damage));
    assert(inf.equipment.get('p1:0').items.some(value => toID(value) === toID(item)));
    assert.equal(attacker.stats.spa.min > 0, item === 'Life Orb');
    assert(attacker.contains(teams[0][0].evs, teams[0][0].nature, teams[0][0].ivs));
  }
  console.log('PASS: an unrelated hidden partner allows a guarded damage reading in doubles.');
}

// On a public channel both investments are hidden. The hit reveals the
// two items, and excludes some EV/IV pairs under specific natures even
// when the marginal EV bounds alone still span the entire range.
const doubleBlind = [
  { ...runner, nature: 'Modest', item: 'Life Orb', moves: ['Shadow Ball'], teraType: undefined },
  { species: 'Rotom-Wash', ability: 'Levitate', nature: 'Hasty', evs: { hp: 4, spa: 252, spe: 252 },
    moves: ['Nasty Plot'], item: 'Leftovers' },
].map((set, i) => checkedTeam(sv, [{ ...set, level: 15 }], sides[i]));
const jointBattle = new Battle({ formatid: sv, seed: '1,2,3,4',
  p1: { name: 'A', team: Teams.pack(doubleBlind[0]) }, p2: { name: 'B', team: Teams.pack(doubleBlind[1]) } });
jointBattle.makeChoices('team 1', 'team 1');
jointBattle.makeChoices('move 1', 'move 1');
const publicJoint = extractChannelMessages(jointBattle.log.join('\n'), [0])[0];
const plantedStats = jointBattle.sides.map((side, i) => side.active[0].storedStats[i ? 'spd' : 'spa']);
jointBattle.destroy();
const jointSets = sides.map(side => setsFromLog(publicJoint, side, sv, { standIn: true }).sets);
const projected = await inferSpreads({ formatid: sv, observed: publicJoint, playerNames: ['A', 'B'], channel: 0,
  sets: jointSets, known: [false, false], threads: 1, battleDate: '2026-12-19', maxTrials: 24 });
assert(projected.complete);
assert(projected.events.some(e => e.damage && e.cuts.length === 2));
for (const [i, p] of projected.pokemon.entries()) {
  const set = doubleBlind[i][0];
  assert(p.contains(set.evs, set.nature, set.ivs));
  const groups = projected.knowledge.get(p.id).conditional[i ? 'spd' : 'spa'];
  assert(groups.some(g => g.pairs.some(mask => mask !== 0xffffffff)));
  const stat = p.initialStats[i ? 'spd' : 'spa'];
  assert(stat.min <= plantedStats[i] && plantedStats[i] <= stat.max);
}
console.log('PASS: both hidden investments survive the public hit, including their IVs and natures.');

// Several consecutive end-of-turn recoveries can eliminate maxima
// even when any one percentage alone fits them all.
const recoveryTeams = [
  { ...runner, moves: ['Substitute', 'Nasty Plot'] },
  { ...doubleBlind[1][0], level: 100, item: 'Heavy-Duty Boots' },
].map((set, i) => checkedTeam(sv, [set], sides[i]));
const recovery = new Battle({ formatid: sv, seed: '1,2,3,4',
  p1: { name: 'A', team: Teams.pack(recoveryTeams[0]) }, p2: { name: 'B', team: Teams.pack(recoveryTeams[1]) } });
recovery.makeChoices('team 1', 'team 1');
recovery.makeChoices('move 1', 'move 1');
for (let i = 0; i < 3; i++) recovery.makeChoices('move 2', 'move 1');
const recoveryLog = extractChannelMessages(recovery.log.join('\n'), [0])[0];
const initialHP = recovery.p1.active[0].maxhp;
recovery.destroy();
const healed = await inferSpreads({ formatid: sv, observed: recoveryLog, playerNames: ['A', 'B'], channel: 0,
  sets: sides.map(side => setsFromLog(recoveryLog, side, sv, { standIn: true }).sets),
  known: [false, false], threads: 1, battleDate: '2026-12-19', maxTrials: 60 });
assert(healed.complete);
const heals = healed.events.filter(e => e.residual === '-heal');
assert(heals.length >= 2 && heals[0].turn < heals.at(-1).turn);
const maxima = healed.pokemon[0].initialStats.hp;
assert(maxima.min <= initialHP && initialHP <= maxima.max);
assert(maxima.count < maxima.max - maxima.min + 1);
assert(healed.pokemon[0].contains(runner.evs, runner.nature, runner.ivs));
console.log('PASS: repeated recovery narrows possible HP maxima, leaving the planted spread.');

// Several hidden HP totals can show the same status damage once. Ask
// the simulator again at each surviving total on the following turns.
// A private counter or earlier hit total leaves the question open.
if (mine()) {
  for (const item of ['Flame Orb', 'Toxic Orb', 'Life Orb', 'Shell Bell']) {
    const drain = item === 'Shell Bell';
    const afterMove = drain || item === 'Life Orb';
    const teams = [
      { ...runner, moves: [drain ? 'Hex' : 'Nasty Plot'] },
      { ...rival, item, moves: [afterMove ? 'Aerial Ace' : 'Dragon Dance'], evs: { hp: 96, atk: 124, spe: 100 } },
    ].map((set, i) => checkedTeam(sv, [set], sides[i]));
    const battle = new Battle({ formatid: sv, seed: '1,2,3,4',
      p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
    battle.makeChoices('team 1', 'team 1');
    for (let i = 0; i < (drain ? 3 : 5); i++) battle.makeChoices('move 1', 'move 1');
    const max = battle.p2.active[0].maxhp;
    const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
    battle.destroy();
    const result = await inferSpreads({ formatid: sv, observed, playerNames: ['A', 'B'], channel: 0,
      sets: sides.map(side => setsFromLog(observed, side, sv, { standIn: true }).sets),
      known: [false, false], threads: 1, battleDate: '2026-12-19', maxTrials: afterMove ? 600 : 160 });
    assert(result.complete);
    const p = result.pokemon.find(mon => mon.id === 'p2:0');
    const real = teams[1][0];
    assert(p.contains(real.evs, real.nature, real.ivs));
    const hits = result.events.filter(e => e.residual && e.cuts.some(c => c.id === p.id));
    if (drain) assert(observed.some(l => l.includes('|[from] item: Shell Bell')));
    if (item === 'Toxic Orb' || drain) {
      assert.equal(hits.length, 0);
    } else {
      assert(hits.length >= 2 && hits[0].turn < hits.at(-1).turn);
      const hp = p.initialStats.hp;
      assert(hp.min <= max && max <= hp.max && hp.count < hp.max - hp.min + 1);
    }
  }
  console.log('PASS: visible status and item damage narrow HP without assuming a private counter or a prior hit total.');
}

// An explicit replacement distinguishes two recipients of the same
// displayed name. Without the reveal the first entrance is unresolved.
if (mine()) {
  const teams = [
    [{ species: 'Pikachu', gender: 'M', ability: 'Static', nature: 'Timid', item: 'Light Ball',
      moves: ['Thunder Shock', 'Agility'], evs: { hp: 4, spa: 252, spe: 252 } }],
    [{ species: 'Zoroark-Hisui', gender: 'M', ability: 'Illusion', nature: 'Timid', item: 'Leftovers',
      moves: ['Nasty Plot'], evs: { hp: 96, spa: 124, spe: 100 } },
    { species: 'Corviknight', gender: 'F', ability: 'Pressure', nature: 'Impish', item: 'Leftovers',
      moves: ['Iron Defense'], evs: { hp: 252, def: 252, spd: 4 } }],
  ].map((team, i) => checkedTeam(sv, team, sides[i]));
  const battle = new Battle({ formatid: sv, seed: '1,2,3,4',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  battle.makeChoices('team 1', 'team 12');
  const lead = extractChannelMessages(battle.log.join('\n'), [1])[1];
  assert(!settledEntrances(lead, sv, 'p2', 0));
  battle.makeChoices('move 1', 'move 1');
  battle.makeChoices('move 2', 'switch 2');
  battle.makeChoices('move 1', 'move 1');
  const observed = extractChannelMessages(battle.log.join('\n'), [1])[1];
  battle.destroy();
  assert(observed.some(l => l.startsWith('|replace|p2a: Zoroark|')));
  assert(settledEntrances(observed, sv, 'p2', 0));
  assert(!settledEntrances(observed.map(l => l.replace('p2a: Zoroark', 'p2a: Corviknight')), sv, 'p2', 0));
  assert(!settledEntrances([...observed, '|swap|p2a: Corviknight|1'], sv, 'p2', 0));
  const result = await inferSpreads({ formatid: sv, observed, playerNames: ['A', 'B'], channel: 1,
    sets: [teams[0], setsFromLog(observed, 'p2', sv, { standIn: true, channel: 1 }).sets],
    known: [true, false], threads: 1, battleDate: '2026-12-19', maxTrials: 160 });
  assert(result.complete);
  assert.deepEqual(result.events.filter(e => e.damage).map(e => e.cuts.map(c => c.id)), [['p2:0'], ['p2:1']]);
  for (const [i, real] of teams[1].entries()) {
    const p = result.pokemon.find(mon => mon.id === `p2:${i}`);
    assert(p.contains(real.evs, real.nature, real.ivs));
  }
  console.log('PASS: EV readings distinguish the revealed actor from the teammate it copied.');
}

// Two slots offer the same public Z-Move. Only the second produces this
// damage. The status request names the base move, the attack does not.
const nd = 'gen9nationaldex';
assert(replayFormat(nd));
assert(TeamValidator.get(nd).ruleTable.has('terastalclause'));
const zTeams = [['Dragonium Z', ['Draco Meteor', 'Dragon Claw']], ['Normalium Z', ['Swords Dance']]]
  .map(([item, moves], i) => Teams.pack(checkedTeam(nd, [{
    species: i ? 'Gliscor' : 'Garchomp', ability: i ? 'Hyper Cutter' : 'Rough Skin', item, moves,
    evs: { hp: 252 }, nature: 'Serious', gender: 'F',
  }], sides[i])));
// Showdown packs an uninvested level-one set without an EV field.
// Its own witness must still lie inside the evidence.
if (mine()) {
  const team = Teams.pack(checkedTeam(nd, [{
    species: 'Aron', level: 1, ability: 'Sturdy', moves: ['Protect'], item: 'Shell Bell',
    nature: 'Brave', gender: 'M', evs: fullEvs(),
  }], 'p2'));
  assert.equal(Teams.unpack(team)[0].evs, undefined);
  const battle = new Battle({ formatid: nd, seed: '1,2,3,4',
    p1: { name: 'A', team: zTeams[0] }, p2: { name: 'B', team } });
  battle.makeChoices('team 1', 'team 1');
  battle.makeChoices('move 2', 'move 1');
  const observed = extractChannelMessages(battle.log.join('\n'), [1])[1];
  battle.destroy();
  const result = await inferSpreads({ formatid: nd, observed, playerNames: ['A', 'B'], channel: 1,
    sets: [Teams.unpack(zTeams[0]), setsFromLog(observed, 'p2', nd, { standIn: true }).sets],
    known: [true, false], pin: { id: 'p2:0', evs: fullEvs() }, threads: 1 });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  assert(result.pokemon.find(p => p.id === 'p2:0').contains(fullEvs(), 'Brave'));
}
// Team preview can conceal a forme, nickname and shininess throughout
// the replay. Keep the actual imported set and the public evidence apart.
const concealed = checkedTeam(nd, [...Teams.unpack(zTeams[0]), {
  name: 'Pumpkin', species: 'Gourgeist-Super', ability: 'Frisk', gender: 'F', shiny: true,
  nature: 'Adamant', moves: ['Protect'], evs: { hp: 4 },
}], 'p1');
const preview = new Battle({ formatid: nd, seed: '1,2,3,4',
  p1: { name: 'A', team: Teams.pack(concealed) }, p2: { name: 'B', team: zTeams[1] } });
preview.makeChoices('team 12', 'team 1');
const previewLog = { formatid: nd, lines: extractChannelMessages(preview.log.join('\n'), [0])[0] };
preview.destroy();
const aligned = alignedTeam(previewLog, Teams.pack([...concealed].reverse()), 0);
const bench = Teams.unpack(aligned)[1];
assert.equal(bench.species, 'Gourgeist-Super');
assert.equal(bench.name, 'Pumpkin');
assert(bench.shiny);
assert.equal(teamEvidence(previewLog, [aligned, zTeams[1]], [false, true], 0)[0][1].maskedForm, 'Gourgeist-*');
const zBattle = new Battle({
  formatid: nd, seed: '123,0,1,77',
  p1: { name: 'A', team: zTeams[0] }, p2: { name: 'B', team: zTeams[1] },
});
zBattle.makeChoices('team 1', 'team 1');
zBattle.makeChoices('move 2 zmove', 'move 1 zmove');
const zLog = extractChannelMessages(zBattle.log.join('\n'), [0])[0];
zBattle.destroy();
const [attacker, dancer] = sides.map(side => setsFromLog(zLog, side, nd).sets[0]);
assert.equal(attacker.item, 'Dragonium Z');
assert.deepEqual(attacker.moves, []);
assert(attacker.boxes.zOptions.some(o => o.move === 'Dragon Claw'));
assert.equal(dancer.item, 'Normalium Z');
assert.deepEqual(dancer.moves, ['Swords Dance']);
const zBuilt = await reconstruct({
  formatid: nd, playerNames: ['A', 'B'], packedTeams: zTeams, observed: zLog, channel: 0, threads: 1,
});
assert(zBuilt.report.complete, JSON.stringify(zBuilt.report.diffs));
assert(zBuilt.inputLog.includes('>p1 move dragonclaw zmove'));
console.log('PASS: National Dex damaging and status Z-Moves, ambiguous base moves and legal requests.');

// No preview request. A move whose typed variant the log did not reveal
// still has to match an import, including Showdown's corresponding IVs.
const adv = 'gen3ou';

// A refused secondary can still print a message. The two recordings
// differ in just the last secondary draw. Preserve both outcomes.
if (mine()) {
  const teams = [
    [{ species: 'Zapdos', ability: 'Pressure', nature: 'Modest', evs: { hp: 252, spa: 60, spe: 196 },
      ivs: { spa: 30, atk: 30 }, moves: ['Thunderbolt'] },
    { species: 'Blissey', ability: 'Natural Cure', gender: 'F', nature: 'Modest',
      evs: { def: 252, spa: 252, spe: 4 }, moves: ['Soft-Boiled'] }],
    [{ species: 'Vaporeon', ability: 'Water Absorb', gender: 'M', nature: 'Bold',
      evs: { hp: 252, def: 228, spd: 28 }, moves: ['Ice Beam'] }],
  ].map((team, i) => checkedTeam(adv, team.map(set => ({ ...set, item: 'Leftovers' })), sides[i]));
  for (const face of [0, 99]) {
    const input = [
      '>start ' + JSON.stringify({ formatid: adv, seed: '1,2,3,33' }),
      atLine({ 3: 7, 4: 99, 6: 0, 7: 8, 8: 0, 12: 15, 13: 2, 14: face }),
      ...teams.map((team, i) => '>player ' + sides[i] + ' ' + JSON.stringify({ name: 'AB'[i], team: Teams.pack(team) })),
      '>p1 move 1', '>p2 move 1', '>p1 switch 2', '>p2 move 1',
    ];
    const game = await playInput(input);
    assert.deepEqual(game.errors, []);
    const observed = game.channels[0];
    assert(observed.includes('|-status|p1a: Zapdos|frz'));
    assert.equal(observed.includes('|-message|Freeze Clause activated.'), face === 0);
    const sets = sides.map(side => setsFromLog(observed, side, adv, { standIn: true, channel: 0 }).sets);
    const result = await inferSpreads({ formatid: adv, observed, channel: 0, sets, known: [false, false],
      playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-19' });
    assert(result.complete, JSON.stringify(result.built.report.diffs));
    const fresh = await playInput(result.built.inputLog);
    assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
    // The line says which way the draw went, whatever dice the rebuild starts from.
    for (const sampleSeed of [1, 2, 3]) {
      const direct = await reconstruct({ formatid: adv, observed, channel: 0, packedTeams: teams.map(team => Teams.pack(team)), playerNames: ['A', 'B'],
        sampleSeed, threads: 1, maxProbes: 64, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 1, stopAtMismatch: true });
      assert(direct.report.complete, `seed ${sampleSeed} ${JSON.stringify(direct.report.diffs[0])}`);
    }
    for (const [i, team] of teams.entries()) for (const [j, set] of team.entries()) {
      assert(result.pokemon.find(p => p.id === sides[i] + ':' + j).contains(fullEvs(set.evs), set.nature, set.ivs));
    }
  }
  console.log('PASS: a refused status may still announce itself before the next HP change.');
}

assert(replayFormat(adv));
assert(!TeamValidator.get(adv).ruleTable.has('teampreview'));
// Two rolls can require the same changed attack. The new spread
// must also keep the stat Showdown announced when the attacker entered.
for (const [seed, spa, iv, hp] of [[7, 8, 31, 0], [78, 12, 20, 208]]) {
  const teams = [
    { species: 'Deoxys-Speed', ability: 'Pressure', nature: 'Timid', item: 'Focus Sash',
      evs: { hp, def: 4, spe: 252 }, moves: ['Spikes'] },
    { species: 'Iron Crown', ability: 'Quark Drive', nature: 'Bold', item: 'Booster Energy',
      evs: { spa, spe: 12, hp: 20 }, ivs: { spa: iv }, moves: ['Tachyon Cutter'] },
  ].map((set, i) => checkedTeam(sv, [set], sides[i]));
  const battle = new Battle({ formatid: sv, seed: '1,2,3,' + seed,
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  battle.makeChoices('team 1', 'team 1');
  battle.makeChoices('move 1', 'move 1');
  const observed = extractChannelMessages(battle.log.join('\n'), [1])[1];
  battle.destroy();
  assert(observed.includes('|-start|p2a: Iron Crown|quarkdrivespa'));
  assert.equal(observed.filter(l => l.startsWith('|-damage|p1a: Deoxys|')).length, 2);
  const seen = setsFromLog(observed, 'p2', sv, { standIn: true, channel: 1 }).sets;
  const result = await inferSpreads({ formatid: sv, observed, channel: 1, sets: [teams[0], seen],
    known: [true, false], playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-19' });
  assert(result.complete, JSON.stringify(result.built.report.diffs));
  const fresh = await playInput(result.built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[1]).match);
  const real = teams[1][0];
  assert(result.pokemon.find(p => p.id === 'p2:0').contains(fullEvs(real.evs), real.nature, real.ivs));
}
console.log('PASS: two hits on a supplied team keep the earlier stat announcement and the real attacker.');

// The recipient's item could change preparation, the calculation or
// the Damage event. Keep the union under every eligible assignment.
// An unresolved preparation sets aside that hit, leaving the
// independent hit in the other direction available.
if (mine()) {
  for (const [formatid, species, ability, nature, evs, move, seed, hp, item, provenItem, unresolvedHit] of [
    [adv, 'Alakazam', 'Synchronize', 'Modest', { spa: 120 }, 'Psychic', 4, 0, 'Focus Band', false, false],
    [sv, 'Espeon', 'Synchronize', 'Modest', { spa: 120 }, 'Psychic', 4, 252, 'Assault Vest', true, false],
    [sv, 'Gardevoir', 'Synchronize', 'Modest', { spa: 120 }, 'Focus Blast', 6, 252, 'Assault Vest', true, false],
    [sv, 'Heracross', 'Swarm', 'Adamant', { atk: 120 }, 'Rock Blast', 6, 252, 'Heavy-Duty Boots', false, true],
  ]) {
    const teams = [
      { species, ability, nature, evs, moves: [move] },
      { species: 'Snorlax', ability: 'Thick Fat', nature: 'Careful', item,
        evs: { hp, spd: 252, atk: 4 }, moves: ['Body Slam'] },
    ].map((set, i) => checkedTeam(formatid, [{ gender: 'M', ...set }], sides[i]));
    const battle = new Battle({ formatid, seed: '1,2,3,' + seed,
      p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
    if (battle.requestState === 'teampreview') battle.makeChoices('team 1', 'team 1');
    battle.makeChoices('move 1', 'move 1');
    const observed = extractChannelMessages(battle.log.join('\n'), [1])[1];
    battle.destroy();
    assert(observed.some(l => l.startsWith('|-damage|p2a: Snorlax|')));
    const seen = setsFromLog(observed, 'p2', formatid, { standIn: true, channel: 1 }).sets;
    const result = await inferSpreads({ formatid, observed, channel: 1, sets: [teams[0], seen],
      known: [true, false], playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: null });
    assert(result.complete, JSON.stringify(result.built.report.diffs));
    const real = teams[1][0], recipient = result.pokemon.find(p => p.id === 'p2:0');
    assert(recipient.contains(fullEvs(real.evs), real.nature, real.ivs));
    const choices = result.equipment.get(recipient.id);
    if (provenItem) assert.deepEqual(choices.items, [item]);
    else assert(choices.items.length > 1 && choices.items.some(v => toID(v) === toID(item)));
    assert(choices.abilities.length > 1 && choices.abilities.some(v => toID(v) === toID(real.ability)));
    const hits = result.events.filter(e => e.damage);
    if (unresolvedHit) {
      assert.deepEqual(hits.map(e => e.what), [`Snorlax's Body Slam hit ${species}`]);
    } else if (species === 'Gardevoir') {
      assert.deepEqual(hits.map(e => e.what), ["Gardevoir's Focus Blast hit Snorlax", "Snorlax's Body Slam hit Gardevoir"]);
      assert(!recipient.contains({ ...fullEvs(real.evs), spd: 0 }, real.nature, real.ivs));
    } else {
      assert(hits.some(e => e.what.startsWith(species)));
      assert(recipient.spreads < recipient.from);
    }
    const fresh = await playInput(result.built.inputLog);
    assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[1]).match);
  }
  console.log('PASS: an unknown item and ability keep the planted defence through move preparation and delivery.');
}


// Neither participant is required to reveal an item. Two legal
// investments give identical public hits even though their maxima
// differ. A third gives a different display. Charging extra PP while
// preparing the hit must leave the suspended move and its slots intact.
if (mine()) {
  for (const [formatid, channel] of [[adv, 0], [sv, 1], [sv, 0]]) {
    const play = (hp, iv) => {
      const teams = [
        { species: 'Blissey', ability: 'Natural Cure', gender: 'F', nature: 'Bold',
          evs: { hp: 252, def: 252, spe: 4 }, moves: ['Seismic Toss'] },
        { species: 'Zapdos', ability: 'Pressure', nature: 'Timid', item: 'Focus Band',
          evs: { hp, spa: 16, spe: 232 }, ivs: { hp: iv }, moves: ['Agility'] },
      ].map((set, i) => checkedTeam(formatid, [set], sides[i]));
      const battle = new Battle({ formatid, seed: '1,2,3,111',
        p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
      if (battle.requestState === 'teampreview') battle.makeChoices('team 1', 'team 1');
      for (let i = 0; i < 2; i++) battle.makeChoices('move 1', 'move 1');
      const lines = extractChannelMessages(battle.log.join('\n'), [channel])[channel];
      const max = battle.p2.pokemon[0].maxhp;
      battle.destroy();
      return { lines, teams, max };
    };
    const real = play(204, 27), alternate = play(192, 28), other = play(0, 0);
    assert.notEqual(real.max, alternate.max);
    const observed = real.lines;
    assert(verifiedReplay(observed, alternate.lines).match);
    assert(!verifiedReplay(observed, other.lines).match);
    const sets = sides.map((side, s) => channel === s + 1 ? real.teams[s] :
      setsFromLog(observed, side, formatid, { standIn: true, channel }).sets);
    const result = await inferSpreads({ formatid, observed, channel, sets, known: [channel === 1, false],
      playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-19' });
    assert(result.complete && !result.warnings.length);
    const target = result.pokemon.find(p => p.id === 'p2:0');
    const accepts = ({ teams: [, [set]] }) => target.contains(fullEvs(set.evs), set.nature, set.ivs);
    assert(accepts(real) && accepts(alternate) && !accepts(other));
    assert(target.spreads < target.from);
    assert(result.events.filter(e => e.damage).length >= (formatid === sv && !channel ? 1 : 2));
    const items = result.equipment.get(target.id).items;
    assert(items.length > 1 && items.some(item => toID(item) === 'focusband'));
    const fresh = await playInput(result.built.inputLog);
    assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[channel]).match);
  }
  console.log('PASS: hits without a damage roll retain both possible HP maxima under hidden equipment.');
}


// The player's exact HP can also constrain the hidden attacker.
// The holder acts second. A different first action must not supply
// a counter on its item. A changed critical-hit chance still has to
// account for the critical hit on the player's screen.
if (mine()) {
  for (const [formatid, seed, atk, item, reserve = false] of [
    [adv, 7, 252, 'Choice Band'],
    [sv, 7, 252, 'Choice Band'],
    [sv, 22, 204, 'Metronome'],
    [sv, 11, 232, 'Silk Scarf'],
    [sv, 7, 252, 'Choice Band', true],
  ]) {
    const teams = [
      { species: 'Blissey', ability: 'Natural Cure', nature: 'Bold',
        evs: { hp: 252, def: 252, spe: 4 }, moves: ['Calm Mind'] },
      { species: 'Donphan', ability: 'Sturdy', nature: 'Adamant', gender: 'F', item,
        evs: { atk, hp: 32, spe: 4 }, moves: [reserve ? 'Earthquake' : 'Rapid Spin'] },
    ].map((set, i) => checkedTeam(formatid, [set], sides[i]));
    if (reserve) teams[1] = checkedTeam(formatid, [
      { species: 'Slowking', ability: 'Regenerator', nature: 'Bold', evs: { hp: 252, def: 120 }, moves: ['Slack Off'] },
      ...teams[1],
    ], 'p2');
    const battle = new Battle({ formatid, seed: '1,2,3,' + seed,
      p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
    if (battle.requestState === 'teampreview') battle.makeChoices('team 1', reserve ? 'team 12' : 'team 1');
    if (reserve) battle.makeChoices('move 1', 'switch 2');
    battle.makeChoices('move 1', 'move 1');
    const observed = extractChannelMessages(battle.log.join('\n'), [1])[1];
    const attack = battle.p2.pokemon[0].storedStats.atk;
    battle.destroy();
    assert(observed.find(l => l.startsWith('|move|')).startsWith('|move|p1a: Blissey|'));
    assert.equal(observed.some(l => l.startsWith('|-crit|p1a: Blissey')), seed === 11);
    const seen = setsFromLog(observed, 'p2', formatid, { standIn: true, channel: 1 }).sets;
    const result = await inferSpreads({ formatid, observed, channel: 1, sets: [teams[0], seen],
      known: [true, false], playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-19' });
    assert(result.complete, JSON.stringify(result.built.report.diffs));
    const slot = reserve ? 1 : 0;
    const real = teams[1][slot], source = result.pokemon.find(p => p.id === 'p2:' + slot);
    assert(source.contains(fullEvs(real.evs), real.nature, real.ivs));
    const choices = result.equipment.get(source.id);
    // Only the Band reaches these larger losses. The critical hit
    // and the item with an opening counter still have alternatives.
    if (item === 'Choice Band') assert.deepEqual(choices.items, [item]);
    else assert(choices.items.length > 1 && choices.items.some(v => toID(v) === toID(item)));
    assert(choices.abilities.some(v => toID(v) === toID(real.ability)));
    const bounds = source.initialStats?.atk;
    assert(bounds && bounds.min <= attack && attack <= bounds.max);
    if (item === 'Choice Band') assert(source.spreads < source.from);
    const fresh = await playInput(result.built.inputLog);
    assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[1]).match);
  }
  console.log('PASS: an exact hit retains the hidden attacker across critical hits and opening item conditions.');
}

// A known Pokemon that transformed plays with the stats of a hidden one: its
// hits, and the hits it takes, say nothing certain about anyone else.
if (mine()) {
  const teams = [
    [{ species: 'Mew', ability: 'Synchronize', item: 'Leftovers', nature: 'Timid',
      evs: { hp: 252, spe: 252, spd: 4 }, moves: ['Transform'] }],
    [{ species: 'Landorus-Therian', ability: 'Intimidate', item: 'Leftovers', nature: 'Adamant', gender: 'M',
      evs: { atk: 252, hp: 252, spd: 4 }, moves: ['Stealth Rock', 'U-turn', 'Earthquake', 'Brick Break'] },
    { species: 'Toucannon', ability: 'Skill Link', item: 'Leftovers', nature: 'Bold', gender: 'M',
      evs: { def: 252, spd: 252, spe: 4 }, moves: ['Tailwind', 'Roost'] }],
  ].map((team, i) => checkedTeam(sv, team, sides[i]));
  const battle = new Battle({ formatid: sv, seed: '1,2,3,7',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  if (battle.requestState === 'teampreview') battle.makeChoices('team 1', 'team 12');
  battle.makeChoices('move transform', 'move stealthrock');
  battle.makeChoices('move brickbreak', 'switch 2');
  battle.makeChoices('move brickbreak', 'move roost');
  const observed = extractChannelMessages(battle.log.join('\n'), [1])[1];
  battle.destroy();
  assert(observed.some(l => l.startsWith('|-damage|p2a: Toucannon|')));
  const seen = setsFromLog(observed, 'p2', sv, { standIn: true, channel: 1 }).sets;
  const result = await inferSpreads({ formatid: sv, observed, channel: 1, sets: [teams[0], seen],
    known: [true, false], playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-19' });
  assert(result.complete, JSON.stringify(result.built.report.diffs));
  for (const [i, real] of teams[1].entries()) {
    const hidden = result.pokemon.find(p => p.id === 'p2:' + i);
    assert(hidden.contains(fullEvs(real.evs), real.nature, real.ivs), `${real.species} lost its real spread: ${JSON.stringify(hidden.initialStats)}`);
  }
  console.log('PASS: a known Pokémon that copied a hidden one does not lend its guessed stats.');
}

// A Pokemon that comes in and faints to a hazard is replaced in the same turn.
// With both players switching, no action separates the choice from the
// replacement.
if (mine()) {
  const teams = [
    [{ species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] },
      { species: 'Shedinja', ability: 'Wonder Guard', nature: 'Adamant', evs: { atk: 252 }, moves: ['X-Scissor'] },
      { species: 'Donphan', ability: 'Sturdy', nature: 'Adamant', gender: 'F', evs: { atk: 252 }, moves: ['Earthquake'] }],
    [{ species: 'Skarmory', ability: 'Sturdy', nature: 'Impish', gender: 'M', evs: { hp: 252, def: 252 }, moves: ['Stealth Rock'] },
      { species: 'Slowking', ability: 'Regenerator', nature: 'Bold', gender: 'M', evs: { hp: 252, def: 252 }, moves: ['Slack Off'] }],
  ].map((team, i) => checkedTeam('gen9nationaldex', team, sides[i]));
  const battle = new Battle({ formatid: 'gen9nationaldex', seed: '1,2,3,7',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  battle.makeChoices('team 123', 'team 12');
  battle.makeChoices('move 1', 'move 1');
  battle.makeChoices('switch 2', 'switch 2');
  battle.makeChoices('switch 3', '');
  battle.makeChoices('move 1', 'move 1');
  const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
  battle.destroy();
  const turn = observed.slice(observed.indexOf('|turn|2'), observed.indexOf('|turn|3'));
  assert.equal(turn.filter(l => l.startsWith('|switch|p1a: ')).length, 2);
  assert(turn.includes('|faint|p1a: Shedinja') && !turn.some(l => l.startsWith('|move|')));
  const built = await reconstruct({ formatid: 'gen9nationaldex', observed, channel: 0,
    packedTeams: teams.map(team => Teams.pack(team)), playerNames: ['A', 'B'] });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
  console.log('PASS: a replacement after a hazard is not the switch its player chose.');
}

// Pursuit can knock out a Pokemon on its way out. The switch its player chose
// is then never shown, only that it was leaving; through Gen 4 it goes on.
if (mine()) {
  for (const [formatid, leaving, move] of [['gen9nationaldex', 'Gengar', 'Nasty Plot'], ['gen3ou', 'Shedinja', 'Protect']]) {
    const old = formatid === 'gen3ou';
    const teams = [
      [{ species: 'Tyranitar', ability: old ? 'Sand Stream' : 'Unnerve', nature: 'Adamant', gender: 'M', evs: { atk: 252 }, moves: ['Pursuit'] }],
      [{ species: leaving, ability: old ? 'Wonder Guard' : 'Cursed Body', nature: 'Timid', ...!old && { gender: 'M' }, evs: { spe: 252 }, moves: [move] },
        { species: 'Slowking', ability: 'Own Tempo', nature: 'Bold', gender: 'M', evs: { hp: 252, def: 252 }, moves: ['Surf'] },
        { species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] }],
    ].map((team, i) => checkedTeam(formatid, team, sides[i]));
    const battle = new Battle({ formatid, seed: '1,2,3,7',
      p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
    if (battle.requestState === 'teampreview') battle.makeChoices('team 1', 'team 123');
    battle.makeChoices('move 1', 'switch 3');
    if (battle.requestState === 'switch') battle.makeChoices('', 'switch 2');
    battle.makeChoices('move 1', 'move 1');
    const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
    battle.destroy();
    assert(observed.includes(`|-activate|p2a: ${leaving}|move: Pursuit`) && observed.includes(`|faint|p2a: ${leaving}`));
    assert.equal(observed.some(l => l.startsWith('|switch|p2a: Blissey')), old);
    // The logs of September 2026 have only the move, in slightly other words.
    const unannounced = observed.filter(l => !l.endsWith('|move: Pursuit')).map(l => l.replace('[from] Pursuit', '[from] move: Pursuit'));
    assert.equal(unannounced.length, observed.length - 1);
    assert.deepEqual(battleLines(replaySource({ log: observed.join('\n') }).lines), battleLines(observed));
    for (const log of [observed, replaySource({ log: unannounced.join('\n') }).lines]) {
      const built = await reconstruct({ formatid, observed: log, channel: 0,
        packedTeams: teams.map(team => Teams.pack(team)), playerNames: ['A', 'B'] });
      assert(built.report.complete, JSON.stringify(built.report.diffs));
    }
  }
  console.log('PASS: a switch that Pursuit cut short is chosen again.');
}

// Asking for a Speed can draw dice where two abilities tie, and the battle played
// from the input log never asks: what a rebuild ends with has to replay as it was.
if (mine()) {
  const teams = sides.map(side => checkedTeam('gen9ou', [{ species: 'Dondozo', ability: 'Unaware', item: 'Leftovers', nature: 'Impish', gender: 'M',
    evs: { hp: 252, def: 252 }, moves: ['Crunch', 'Waterfall', 'Rest', 'Sleep Talk'] }], side));
  const packedTeams = teams.map(team => Teams.pack(team));
  for (const n of [1, 2, 3, 5]) {
    const battle = new Battle({ formatid: 'gen9ou', seed: `${n},2,3,7`, p1: { name: 'A', team: packedTeams[0] }, p2: { name: 'B', team: packedTeams[1] } });
    battle.makeChoices('team 1', 'team 1');
    for (let t = 0; t < 14; t++) battle.makeChoices(...[0, 1].map(s => `move ${[1, 2, 1, t % 4 === s ? 3 : 4][(t * 7 + s * 3 + n) % 4]}`));
    const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
    battle.destroy();
    const built = await reconstruct({ formatid: 'gen9ou', observed, channel: 0, packedTeams, playerNames: ['A', 'B'] });
    assert(built.report.complete, JSON.stringify(built.report.diffs));
    const fresh = await playInput(built.inputLog);
    assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match, `seed ${n}`);
  }
  console.log('PASS: a rebuild asks for a Speed without touching the dice.');
}

// Speeds are given out together: every pair in the order shown, and two that
// were shown in both orders equally fast.
if (mine()) {
  const battle = new Battle({ formatid: 'gen3ou' }), training = { ...trainingFor('gen3ou'), ivsOf: () => [0, 31] };
  const known = new Map(['Umbreon', 'Vaporeon', 'Snorlax'].map((species, i) => {
    const set = { species, nature: 'Careful', level: 100, moves: [], evs: fullEvs({ spe: [100, 0, 252][i] }) };
    const speeds = speedsOf(battle, set, null, training);
    return [species, { now: battle.statModify(battle.dex.species.get(species).baseStats, { ...set, ivs: { spe: 31 } }, 'spe'), speeds }];
  }));
  const pair = (first, second) => ({ first, second, tables: [first, second].map(name => known.get(name).speeds.map(x => x.value)) });
  const speed = (pairs, ties, held) => {
    const found = orderedSpeeds(pairs, known, ties, held);
    return found && Object.fromEntries([...found].map(([name, { value }]) => [name, value]));
  };
  const chain = speed([pair('Snorlax', 'Vaporeon'), pair('Vaporeon', 'Umbreon')]);
  assert(chain.Snorlax > chain.Vaporeon && chain.Vaporeon > chain.Umbreon, JSON.stringify(chain));
  const both = [pair('Umbreon', 'Vaporeon'), pair('Vaporeon', 'Umbreon')];
  assert.equal(speed(both), undefined);
  const tied = speed(both, true);
  assert.equal(tied.Umbreon, tied.Vaporeon);
  // Of three that can be equally fast, one that was shown to be slower is.
  const strict = speed([...both, { ...pair('Umbreon', 'Snorlax'), strict: true }], true);
  assert(strict.Umbreon === strict.Vaporeon && strict.Umbreon > strict.Snorlax, JSON.stringify(strict));
  // One of them can keep its Speed, and the other goes all the way.
  const { now } = known.get('Umbreon');
  assert(known.get('Vaporeon').now <= now && speed([pair('Vaporeon', 'Umbreon')]).Umbreon < now);
  const alone = speed([pair('Vaporeon', 'Umbreon')], false, 'Umbreon');
  assert(alone.Umbreon === now && alone.Vaporeon > now, JSON.stringify(alone));

  // A bulkier Pikachu that stays as fast and as strong: only another nature
  // pays for it, with some of the values the hit allows and not with others.
  {
    const quick = { species: 'Pikachu', nature: 'Hasty', level: 100, moves: ['Thunderbolt'], evs: fullEvs({ hp: 4, spa: 252, spe: 252 }),
      ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 } };
    const stats = ({ nature, evs, ivs }) => battle.spreadModify(battle.dex.species.get('Pikachu').baseStats, { ...quick, nature, evs, ivs });
    const natures = battle.dex.natures.all().map(n => n.name), { atk, def, ...rest } = stats(quick);
    assert.equal(heldSpread(battle, quick, 'def', Math.round(def * 1.07), natures, training), undefined);
    const patch = heldSpread(battle, quick, 'def', def * 1.07, natures, training, undefined, [def * 1.07, def * 1.25]);
    const { atk: _, def: now, ...kept } = stats(patch);
    assert.deepEqual(kept, rest);
    assert(now >= def * 1.07 && now <= def * 1.25, `${def} -> ${now}`);
  }

  // Another type of Hidden Power needs other IVs, and nothing else changes but by a point.
  const set = { species: 'Zapdos', nature: 'Bold', level: 100, moves: ['Thunderbolt', 'Hidden Power Ghost'],
    evs: fullEvs({ hp: 20, def: 8, spa: 128, spd: 12, spe: 4 }), ivs: { hp: 15, atk: 31, def: 0, spa: 31, spd: 0, spe: 31 } };
  const stats = ({ evs, ivs }) => battle.spreadModify(battle.dex.species.get(set.species).baseStats, { ...set, evs, ivs });
  const { atk, ...read } = stats(set);
  let types = 0;
  for (const move of battle.dex.moves.all().filter(m => m.id === 'hiddenpower' && m.name !== 'Hidden Power')) {
    const patch = typedSpread(battle, set, move.name, training);
    assert.equal(battle.dex.getHiddenPower(patch.ivs).type, move.type);
    const { atk: _, ...now } = stats(patch), off = Object.keys(read).map(s => Math.abs(now[s] - read[s]));
    assert(Math.max(...off) <= 1, `${move.name} ${off}`);
    types += Number(!off.some(Boolean));
  }
  assert(types >= 12, `only ${types} types`);
  // The slowest a Grass one allows, not the 31 IVs the validator would fill in.
  assert.equal(typedSpread(battle, { ...set, evs: fullEvs({ hp: 252, spa: 252 }), ivs: { ...set.ivs, spe: 0 } }, 'Hidden Power Grass', training).ivs.spe, 1);
  battle.destroy();
  console.log('PASS: a repair of Speeds, of one stat or of a Hidden Power leaves the other stats alone.');
}

// A legal alternative to a public completion is a second witness.
// Neither side becomes an answer key for the retention grade.
if (mine()) {
  const id = 'gen3ou-2731543135';
  const file = `recordings/showdown/others-closed/${id}.json`;
  const sha256 = hash(JSON.parse(fs.readFileSync(file, 'utf8')).log);
  const row = await gradeReplay({ id, file, sha256, kind: 'public', format: adv, channel: 0, audit: 2 });
  assert.equal(row.result, 'PASS', JSON.stringify(row));
  assert.equal(auditOutcomes([row]).truth, undefined);
  assert.equal(row.alternatives, undefined);
  assert(Object.values(row.witnessAlternatives.byField).some(field => field.same));
  console.log('PASS: public alternatives replay without contributing to known-team retention.');
}
// The set is legal by itself. Team validation rejects an optional
// fourth move. Keep all three choices and back out just that guess.
if (mine()) {
  const log = ['|switch|p1a: S|Smeargle, M|100/100', '|move|p1a: S|Agility|p1a: S',
    '|move|p1a: S|Spore|p2a: T', '|move|p1a: S|Spikes|p2a: T'];
  const { sets } = setsFromLog(log, 'p1', adv);
  const guess = { ...sets[0], moves: [...sets[0].moves, 'Baton Pass'] };
  Object.defineProperty(guess, 'boxes', { value: { ...sets[0].boxes, standIns: ['Baton Pass'] } });
  const trial = guessTeam(adv, [guess], null, { trial: true });
  const probe = team => team.map(set => ({ ...set, nature: 'Serious', evs: { hp: 1 } }));
  assert(!checkedTeam(adv, probe(trial), 'p1', { trial: true }));
  const legal = guessTeam(adv, [guess], null);
  checkedTeam(adv, probe(legal), 'p1');
  assert.deepEqual(legal[0].moves, ['Agility', 'Spore', 'Spikes']);
  assert.deepEqual(legal[0].boxes.standIns, []);
  assert.equal(guess.moves.length, 4);
  console.log('PASS: an optional move rejected by a team rule leaves all shown moves intact.');
}
// Both callbacks print the same effect in Gen 3. Only one updates
// the original move slots and survives a switch.
if (mine()) {
  for (const [species, ability, move] of [
    ['Nosepass', 'Sturdy', 'Mimic'], ['Smeargle', 'Own Tempo', 'Sketch'],
  ]) {
    const teams = [
      [{ species: 'Registeel', ability: 'Clear Body', nature: 'Timid',
        evs: { hp: 252, spe: 252, def: 4 }, moves: ['Seismic Toss', 'Amnesia'] }],
      [{ species, ability, nature: 'Serious', evs: { hp: 252, def: 252, spd: 4 }, moves: [move] },
        { species: 'Snorlax', ability: 'Thick Fat', nature: 'Serious', evs: { hp: 252, def: 252 }, moves: ['Rest'] }],
    ].map((team, i) => checkedTeam(adv, team, sides[i]));
    const game = new Battle({ formatid: adv, seed: '1,2,3,4', p1: { name: 'A', team: Teams.pack(teams[0]) },
      p2: { name: 'B', team: Teams.pack(teams[1]) } });
    game.makeChoices('move 1', 'move 1');
    for (const choice of ['move 1', 'switch 2', 'switch 2']) game.makeChoices('move 2', choice);
    game.makeChoices('move 1', 'move 1');
    const observed = extractChannelMessages(game.log.join('\n'), [1])[1];
    game.destroy();
    const choices = observed.filter(line => line.startsWith('|move|p2a:')).map(line => line.split('|')[3]);
    assert.deepEqual(choices, [move, 'Seismic Toss', move === 'Sketch' ? 'Seismic Toss' : move]);
    const read = setsFromLog(observed, 'p2', adv, { standIn: true, channel: 1 });
    assert.deepEqual(read.boxes[0].shownMoves, [move]);
    assert(!read.sets[0].moves.includes('Seismic Toss'));
    assert.deepEqual(crossCheckLog(observed, 'p2', adv, Teams.pack(teams[1])), []);
    const { built } = await searchReplay({
      formatid: adv, observed, channel: 1, sets: [teams[0], read.sets], known: [true, false],
      playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: null,
    });
    assert(built.report.complete, JSON.stringify(built.report.diffs));
    const fresh = await playInput(built.inputLog);
    assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[1]).match);
  }
  console.log('PASS: moves gained in battle stay out of the original set, including across switches.');
}
// The last HP loss needs a larger maximum, which upsets the first
// hit. A different item and investment on the earlier attacker let
// the simulator reproduce both. Never publish the trial's constraints.
if (mine()) {
  const teams = [
    [{ species: 'Registeel', ability: 'Clear Body', item: 'Leftovers', nature: 'Gentle', gender: 'N',
      moves: ['Counter', 'Amnesia'], evs: { hp: 244, spe: 6 }, ivs: { def: 0 } }],
    [{ species: 'Metagross', ability: 'Clear Body', item: 'Choice Band', nature: 'Adamant', gender: 'N',
      moves: ['Earthquake'], evs: { hp: 249, atk: 32, spe: 6 } },
    { species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', nature: 'Bold', gender: 'F',
      moves: ['Calm Mind', 'Seismic Toss'], evs: { hp: 252, def: 252, spd: 4 } }],
  ].map((team, i) => checkedTeam(adv, team, sides[i]));
  const game = new Battle({ formatid: adv, seed: '1,2,3,10',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  game.makeChoices('move 1', 'move 1');
  game.makeChoices('', 'switch 2');
  assert.equal(game.turn, 2);
  for (let i = 0; i < 3; i++) game.makeChoices('move 2', 'move 1');
  game.makeChoices('move 2', 'move 2');
  const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
  const hp = observed.filter(line => line.startsWith('|-damage|p1a:')).map(line => line.split('|')[3]);
  game.destroy();
  assert.deepEqual(hp, ['18/100', '14/100']);
  const result = await inferSpreads({ formatid: adv, observed, playerNames: ['A', 'B'], channel: 0,
    sets: sides.map(side => setsFromLog(observed, side, adv, { standIn: true }).sets),
    known: [false, false], threads: 1, battleDate: null });
  assert(result.complete);
  for (const [s, team] of teams.entries()) {
    for (const [i, set] of team.entries()) {
      const reading = result.pokemon.find(p => p.id === sides[s] + ':' + i);
      assert(reading.contains(set.evs, set.nature, set.ivs));
    }
  }
  const fresh = await playInput(result.built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
  console.log('PASS: a new HP maximum can revisit an earlier hit without fixing the guessed spreads.');
}

// A field callback sees an HP maximum, not the public percentage.
// The chain crosses an item activation. Only a directly adjacent
// verified weather loss supplies a starting HP for the next one.
if (mine()) {
  const teams = [
    { species: 'Tyranitar', ability: 'Sand Stream', item: 'Lum Berry', moves: ['Dragon Dance'], nature: 'Adamant',
      gender: 'M', evs: { hp: 4, atk: 252, spe: 252 } },
    { species: 'Umbreon', ability: 'Synchronize', item: 'Sitrus Berry', moves: ['Mean Look'], nature: 'Calm',
      gender: 'F', evs: { hp: 96, atk: 124, spe: 100 } },
  ].map((set, i) => checkedTeam(adv, [set], sides[i]));
  const battle = new Battle({ formatid: adv, seed: '1,2,3,4',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  for (let i = 0; i < 11; i++) battle.makeChoices('move 1', 'move 1');
  const max = battle.p2.active[0].maxhp;
  const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
  battle.destroy();
  assert(observed.some(line => line.includes('|Sitrus Berry')));
  const result = await inferSpreads({ formatid: adv, observed, playerNames: ['A', 'B'], channel: 0,
    sets: sides.map(side => setsFromLog(observed, side, adv, { standIn: true }).sets),
    known: [false, false], threads: 1, battleDate: '2026-12-19', maxTrials: 420 });
  assert(result.complete);
  const hits = result.events.filter(e => e.residual === '-damage' && e.cuts.some(c => c.id === 'p2:0'));
  assert(hits.length >= 2 && hits[0].turn < hits.at(-1).turn);
  const p = result.pokemon.find(mon => mon.id === 'p2:0');
  const real = teams[1][0];
  assert(p.contains(real.evs, real.nature, real.ivs));
  const hp = p.initialStats.hp;
  assert(hp.min <= max && max <= hp.max && hp.count < hp.max - hp.min + 1);
  console.log('PASS: successive weather losses constrain HP across an item activation.');
}

// A Pokémon takes damage on entry or between turns. A callback that
// reads a hidden layer count cannot supply this proof.
if (mine()) {
  for (const [effect, item] of [
    ['Stealth Rock'], ['Spikes'], ['Salt Cure', 'Leftovers'], ['Salt Cure', 'Focus Band'],
  ]) {
    const endOfTurn = effect === 'Salt Cure';
    const teams = [
      [effect === 'Spikes' ?
        { species: 'Garchomp', ability: 'Rough Skin', moves: ['Spikes', 'Swords Dance', 'Protect'] } :
        { species: 'Garganacl', ability: 'Purifying Salt', moves: ['Stealth Rock', 'Salt Cure', 'Iron Defense'] }],
      [{ species: 'Dragonite', ability: 'Multiscale', moves: ['Dragon Dance'] }, endOfTurn ?
        { species: 'Umbreon', ability: 'Synchronize', moves: ['Calm Mind'], item, evs: { hp: 252, def: 100 } } :
        { species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Rapid Spin'], item: 'Booster Energy',
          gender: 'N', evs: { hp: 252, atk: 252 } }],
    ].map((team, i) => checkedTeam(sv, team.map(set => ({
      gender: 'M', nature: 'Serious', evs: { hp: 4 }, ...set,
    })), sides[i]));
    const battle = new Battle({ formatid: sv, seed: '1,2,3,4', p1: { name: 'A', team: Teams.pack(teams[0]) },
      p2: { name: 'B', team: Teams.pack(teams[1]) } });
    battle.makeChoices('team 1', 'team 12');
    battle.makeChoices('move 1', 'move 1');
    battle.makeChoices('move 3', 'switch 2');
    if (endOfTurn) {
      battle.makeChoices('move 2', 'move 1');
      for (let i = 0; i < 3; i++) battle.makeChoices('move 3', 'move 1');
    }
    const observed = extractChannelMessages(battle.log.join('\n'), [1])[1];
    battle.destroy();
    assert(observed.some(l => l.startsWith('|-damage|') && l.includes('|[from] ' + effect)));
    const read = setsFromLog(observed, 'p2', sv, { standIn: true, channel: 1 });
    if (item === 'Focus Band') assert.equal(read.sets[1].boxes.item, 'assumed');
    const result = await inferSpreads({ formatid: sv, observed, playerNames: ['A', 'B'], channel: 1,
      sets: [teams[0], read.sets], known: [true, false], threads: 1, battleDate: '2026-12-19', maxTrials: 420 });
    assert(result.complete);
    const p = result.pokemon.find(mon => mon.id === 'p2:1');
    const real = teams[1][1];
    assert(p.contains(real.evs, real.nature, real.ivs));
    const hits = result.events.filter(e => e.residual === '-damage' && e.what.endsWith(effect));
    if (effect === 'Spikes') assert.equal(hits.length, 0);
    else {
      assert(hits.length >= (endOfTurn ? 2 : 1));
      assert(p.initialStats.hp.count < 64);
    }
  }
  console.log('PASS: HP follows side and volatile conditions without assuming their hidden counters.');
}
// On this hit Showdown throws two dice with sixteen faces. Only the
// one thrown by randomizer is the damage roll. The first item is
// revealed directly. Only the second can reach the larger loss.
if (mine()) {
  for (const item of ['Leftovers', 'Magnet']) {
    const teams = [
      { species: 'Zapdos', ability: 'Pressure', item, nature: 'Modest', evs: { hp: 4, spa: 252, spe: 252 },
        moves: ['Thunderbolt'] },
      { species: 'Blissey', ability: 'Natural Cure', gender: 'F', item: 'Leftovers', nature: 'Bold',
        evs: { hp: 252, def: 252, spd: 4 }, moves: ['Seismic Toss'] },
    ].map((set, i) => checkedTeam(adv, [set], sides[i]));
    const battle = new Battle({ formatid: adv, seed: '1,2,3,4',
      p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
    battle.makeChoices('move 1', 'move 1');
    const observed = extractChannelMessages(battle.log.join('\n'), [2])[2];
    battle.destroy();
    const sets = [setsFromLog(observed, 'p1', adv, { standIn: true, channel: 2 }).sets, teams[1]];
    const inf = await inferSpreads({ formatid: adv, observed, playerNames: ['A', 'B'], channel: 2,
      sets, known: [false, true], threads: 1, battleDate: '2026-12-19' });
    const real = teams[0][0], zapdos = inf.pokemon.find(p => p.id === 'p1:0');
    assert(inf.complete && zapdos.contains(real.evs, real.nature, real.ivs));
    assert(inf.events.some(e => e.damage));
    assert(zapdos.stats.spa.min > 0);
    assert.deepEqual(inf.equipment.get('p1:0').items, [item]);
  }
  console.log('PASS: Gen 3 damage and critical draws with the same range.');
}
// Each investment can fit in isolation. Fixing both low would require
// a different HP maximum or stored defence on the next hit. Recoveries
// and rolls must all agree on one pair, under one nature and both IVs.
if (mine()) {
  const teams = [
    { species: 'Zapdos', ability: 'Pressure', nature: 'Modest', item: 'Leftovers',
      evs: { hp: 4, spa: 252, spe: 252 }, moves: ['Thunderbolt'] },
    { species: 'Umbreon', gender: 'F', ability: 'Synchronize', nature: 'Serious', item: 'Leftovers',
      evs: { hp: 252, atk: 124, def: 28, spd: 100 }, moves: ['Mean Look'] },
  ].map((set, i) => checkedTeam(adv, [set], sides[i]));
  const battle = new Battle({ formatid: adv, seed: '1,2,3,4',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  for (let t = 0; t < 6 && !battle.ended; t++) battle.makeChoices('move 1', 'move 1');
  const observed = extractChannelMessages(battle.log.join('\n'), [1])[1];
  battle.destroy();
  const sets = [teams[0], setsFromLog(observed, 'p2', adv, { standIn: true, channel: 1 }).sets];
  const inf = await inferSpreads({ formatid: adv, observed, playerNames: ['A', 'B'], channel: 1,
    sets, known: [true, false], threads: 1, battleDate: '2026-12-19' });
  assert(inf.complete);
  const real = teams[1][0];
  const p = JSON.parse(JSON.stringify(inferenceRecord(inf, ['p2']))).pokemon[0];
  const kn = p.knowledge, values = evValues(kn);
  assert(acceptsEVs(kn, real.evs, real.nature, real.ivs));
  assert.equal(values.hp.length, 256);
  assert.equal(values.spd.length, 256);
  assert(p.spreads < p.from && !acceptsEVs(kn, {}));
  const start = fullEvs(real.evs);
  const reach = evReach(kn, values, start);
  assert(!reach.hp.includes(0));
  const changed = moveEV(kn, values, start, 'hp', 0);
  assert.equal(changed.spread.hp, 0);
  const seeds = evSeeds(kn, changed.spread, real.nature, real.ivs);
  assert(seeds.length && seeds.every(s => acceptsEVs(kn, changed.spread, s.nature, s.ivs)));
  console.log('PASS: HP and a defence keep joint support through rolls, recovery, serialization and a slider edit.');
}

// Both sides' investments, IVs and natures are hidden. The full
// products for the two hits together used to exceed the row budget.
if (mine()) {
  const teams = [
    { species: 'Zapdos', ability: 'Pressure', item: 'Leftovers', nature: 'Modest', evs: { hp: 4, spa: 252, spe: 252 },
      moves: ['Thunderbolt'] },
    { species: 'Jirachi', ability: 'Serene Grace', item: 'Leftovers', nature: 'Careful',
      evs: { hp: 252, atk: 252, spd: 4 }, moves: ['Body Slam'] },
  ].map((set, i) => checkedTeam(adv, [set], sides[i]));
  const battle = new Battle({ formatid: adv, seed: '1,2,3,4',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  battle.makeChoices('move 1', 'move 1');
  const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
  battle.destroy();
  const sets = sides.map(side => setsFromLog(observed, side, adv, { standIn: true, channel: 0 }).sets);
  const inf = await inferSpreads({ formatid: adv, observed, playerNames: ['A', 'B'], channel: 0,
    sets, known: [false, false], threads: 1, battleDate: '2026-12-19' });
  assert(inf.complete);
  assert.equal(inf.events.filter(e => e.damage).length, 2);
  for (const [s, [set]] of teams.entries()) {
    const p = inf.pokemon.find(p => p.id === sides[s] + ':0');
    assert(p.contains(set.evs, set.nature, set.ivs));
  }
  console.log('PASS: both stored-stat products in a public damage exchange retain the planted sets.');
}
// A delayed effect names a teammate that has already left the
// field. Pin only the recipient's EVs, keeping both teams hidden.
// In Gen 3 the same announcement uses no stored value from the
// earlier teammate. Its investment must remain open.
if (mine()) {
  for (const [formatid, species, ability] of [
    ['gen9ou', 'Alomomola', 'Regenerator'], [adv, 'Vaporeon', 'Water Absorb'],
  ]) {
    const sets = [
      [{ species: 'Snorlax', ability: 'Thick Fat', nature: 'Serious', evs: { hp: 252, atk: 252, def: 4 }, moves: ['Belly Drum'] },
        { species, ability, nature: 'Bold', evs: { hp: 204, def: 252 }, moves: ['Wish'] }],
      [{ species: 'Chansey', ability: 'Natural Cure', nature: 'Serious', evs: { hp: 252, def: 252, spe: 4 },
        moves: ['Seismic Toss', 'Defense Curl'] }],
    ].map((team, s) => checkedTeam(formatid, team, sides[s]));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: Teams.pack(sets[0]) },
      p2: { name: 'B', team: Teams.pack(sets[1]) } });
    if (formatid !== adv) game.makeChoices('team 12', 'team 1');
    for (const [left, right] of [['move 1', 'move 1'], ['switch 2', 'move 2'], ['move 1', 'move 2'], ['switch 2', 'move 2']]) {
      game.makeChoices(left, right);
    }
    const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
    game.destroy();
    assert(observed.some(line => line.startsWith('|-heal|p1a: Snorlax|') && line.endsWith('[wisher] ' + species)));
    const hidden = sides.map(side => setsFromLog(observed, side, formatid, { standIn: true, channel: 0 }).sets);
    const result = await inferSpreads({
      formatid, observed, channel: 0, sets: hidden, known: [false, false], playerNames: ['A', 'B'],
      sampleSeed: 1, threads: 1, battleDate: null, pin: { id: 'p1:0', evs: sets[0][0].evs },
    });
    const { built } = result;
    assert.deepEqual(result.warnings, []);
    const recipient = result.pokemon.find(p => p.id === 'p1:0');
    assert.equal(recipient.spreads, 1);
    assert(recipient.contains(sets[0][0].evs, sets[0][0].nature, sets[0][0].ivs));
    const user = result.pokemon.find(p => p.id === 'p1:1');
    const real = sets[0][1];
    assert(user.contains(real.evs, real.nature, real.ivs));
    if (formatid === adv) {
      assert.equal(user.spreads, user.from);
      assert.equal(user.initialStats?.hp, undefined);
    } else {
      assert(user.spreads < user.from);
      assert(result.events.some(e => e.residual === '-heal' && e.cuts.some(c => c.id === user.id && c.after < c.before)));
    }
    assert(built.report.complete, JSON.stringify(built.report.diffs));
    const fresh = await playInput(built.inputLog);
    assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
    assert.deepEqual(fullEvs(Teams.unpack(fresh.players[0].team)[0].evs), fullEvs(sets[0][0].evs));
  }
  console.log('PASS: an off-field teammate can account for a recovery with the recipient’s EVs pinned.');
}

// The recipient's exact HP can expose a one-point difference on
// the other side. Changing that maximum alone loses the earlier hit.
if (mine()) {
  const teams = [
    { species: 'Regigigas', ability: 'Slow Start', nature: 'Hardy', item: 'Leftovers',
      evs: { def: 236, atk: 44 }, moves: ['Facade', 'Wide Guard'] },
    { species: 'Comfey', ability: 'Triage', nature: 'Brave', gender: 'F',
      evs: { hp: 80, atk: 52, def: 90, spa: 161, spd: 9, spe: 117 }, moves: ['Acrobatics', 'Leech Seed'] },
  ].map((set, i) => checkedTeam(sv, [set], sides[i]));
  const battle = new Battle({ formatid: sv, seed: '1,2,3,6',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  battle.makeChoices('team 1', 'team 1');
  battle.makeChoices('move 1', 'move 1');
  battle.makeChoices('move 2', 'move 2');
  assert.equal(battle.turn, 3);
  const observed = extractChannelMessages(battle.log.join('\n'), [2])[2];
  battle.destroy();
  const seen = setsFromLog(observed, 'p1', sv, { standIn: true, channel: 2 }).sets;
  const result = await inferSpreads({ formatid: sv, observed, channel: 2, sets: [seen, teams[1]],
    known: [false, true], playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: null });
  assert(result.complete, JSON.stringify(result.built.report.diffs));
  const real = teams[0][0];
  assert(result.pokemon.find(p => p.id === 'p1:0').contains(real.evs, real.nature, real.ivs));
  const fresh = await playInput(result.built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[2]).match);
  console.log('PASS: a transfer between opponents can refit an earlier hit and replay both HP displays.');
}

// Fit three hits on the same recipient across entry
// damage and a delayed recovery from a teammate.
if (mine()) {
  const play = (hp, def) => {
    const sets = [
      [{ species: 'Snorlax', ability: 'Thick Fat', nature: 'Serious', evs: { hp, def }, moves: ['Amnesia'] },
        { species: 'Vaporeon', ability: 'Water Absorb', nature: 'Bold', evs: { hp: 204, def: 252 }, moves: ['Wish'] }],
      [{ species: 'Skarmory', ability: 'Keen Eye', nature: 'Adamant', evs: { hp: 252, atk: 252, spe: 4 },
        moves: ['Drill Peck', 'Spikes'] }],
    ].map((team, i) => Teams.unpack(Teams.pack(checkedTeam(adv, team, sides[i]))));
    const game = new Battle({ formatid: adv, seed: '1,2,3,4',
      p1: { name: 'A', team: Teams.pack(sets[0]) }, p2: { name: 'B', team: Teams.pack(sets[1]) } });
    for (const [left, right] of [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 1'],
      ['switch 2', 'move 2'], ['move 1', 'move 2'], ['switch 2', 'move 1']]) game.makeChoices(left, right);
    const built = { inputLog: game.inputLog.slice(), rawLog: game.log.slice() };
    game.destroy();
    const observed = extractChannelMessages(built.rawLog.join('\n'), [0])[0];
    const heal = observed.find(l => l.startsWith('|-heal|p1a: Snorlax|'));
    return { sets, built, observed, heal };
  };
  const trial = play(192, 252), real = play(80, 212);
  assert(real.observed.some(l => l.startsWith('|-damage|p1a: Snorlax|') && l.endsWith('[from] Spikes')));
  assert(trial.heal && real.heal?.endsWith('[wisher] Vaporeon') && trial.heal !== real.heal);
  // Only the percentages in the previous trial are supplied. The
  // new commands must reproduce the whole observed public history.
  const previousLog = real.built.rawLog.map(l => l === real.heal ? trial.heal : l);
  const [edit] = await evProposals(trial, {}, { s: 0, i: 0, side: 'p1' },
    { turn: 6, actual: trial.heal, expected: real.heal }, trial.observed, 0, trainingFor(adv), { previousLog });
  assert(edit);
  assert.equal(edit.stat, 'def');
  assert.equal(edit.rolls.length, 3);
  const [recipient, ally] = trial.sets[0];
  assert.notEqual(edit.hp, recipient.evs.hp);
  const changed = { ...recipient, nature: edit.nature, evs: { ...recipient.evs, hp: edit.hp, def: edit.v } };
  const input = trial.built.inputLog.slice();
  const team = Teams.pack(checkedTeam(adv, [changed, ally], 'p1'));
  input[input.findIndex(l => l.startsWith('>player p1 '))] = '>player p1 ' + JSON.stringify({ name: 'A', team });
  input.splice(1, 0, atLine(Object.fromEntries(edit.rolls)));
  const fresh = await playInput(input);
  assert(!fresh.errors.length && verifiedReplay(real.observed, fresh.channels[0]).match);
  console.log('PASS: an investment and its earlier rolls reproduce entry damage and a delayed recovery.');
}

// A change of ability affects hits from two attackers. The first
// case needs earlier rolls, the second has recoil after a burn,
// and the third needs a different item on the earlier attacker.
if (mine()) {
  for (const seed of [5, 15, 20]) {
    const formatid = 'gen9nationaldex';
    const planted = [[
      { species: 'Clefable', gender: 'F', ability: 'Magic Guard', nature: 'Adamant', moves: ['Flamethrower'],
        evs: { hp: 28, def: 227, spa: 3, spd: 4 }, ivs: { spa: 6 } },
      { species: 'Mew', ability: 'Synchronize', nature: 'Bold', item: 'Life Orb', moves: ['Fire Punch', 'Double-Edge', 'Psychic'],
        evs: { hp: 176, atk: 3, spe: 79 }, ivs: { atk: 11 } },
    ], [
      { species: 'Snorlax', gender: 'F', ability: 'Immunity', nature: 'Timid', moves: ['Sleep Talk'],
        evs: { hp: 139, spd: 4 }, ivs: { def: 0, atk: 0 } },
    ]].map((team, i) => checkedTeam(formatid, team, sides[i]));
    const game = new Battle({ formatid, seed: `1,2,3,${seed}`,
      p1: { name: 'A', team: Teams.pack(planted[0]) }, p2: { name: 'B', team: Teams.pack(planted[1]) } });
    game.makeChoices('team 12', 'team 1');
    for (const action of ['move 1', 'switch 2', 'move 1', 'move 2']) game.makeChoices(action, 'move 1');
    const observed = extractChannelMessages(game.log.join('\n'), [0])[0];
    game.destroy();
    if (seed === 15) {
      assert(observed.includes('|-status|p2a: Snorlax|brn'));
      assert(observed.some(l => l.endsWith('|[from] Recoil')));
    } else {
      assert.equal(observed.filter(l => l === '|-crit|p2a: Snorlax').length, seed === 20 ? 2 : 1);
    }
    const sets = sides.map(side => setsFromLog(observed, side, formatid, { standIn: true, channel: 0 }).sets);
    assert.equal(sets[1][0].boxes.ability, 'assumed');
    assert.notEqual(sets[1][0].ability, planted[1][0].ability);
    const result = await inferSpreads({ formatid, observed, channel: 0, sets, known: [false, false],
      playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-19' });
    assert(result.complete, JSON.stringify(result.built.report.diffs));
    const fresh = await playInput(result.built.inputLog);
    assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
    for (const [s, team] of planted.entries()) for (const [i, set] of team.entries()) {
      const id = `${sides[s]}:${i}`;
      const slot = result.pokemon.find(p => p.id === id);
      assert(slot.contains(fullEvs(set.evs), set.nature, set.ivs));
      const { items, abilities } = result.equipment.get(id);
      assert(items.some(v => toID(v) === toID(set.item)));
      assert(abilities.some(v => toID(v) === toID(set.ability)));
    }
  }
  console.log('PASS: refitting a guessed ability and two attackers keeps the three planted sets.');
}

// A later recovery on one participant requires different rolls on
// several earlier hits. They also move the other participant's heals.
// The guesses for both histories must survive a fresh public replay.
if (mine()) {
  const teams = [
    { species: 'Milotic', gender: 'M', ability: 'Marvel Scale', nature: 'Bold',
      item: 'Leftovers', evs: { hp: 251, spa: 67, spe: 6 }, moves: ['Surf'] },
    { species: 'Gengar', gender: 'M', ability: 'Levitate', nature: 'Careful',
      item: 'Leftovers', evs: { hp: 132, spa: 213, spd: 159, spe: 6 }, moves: ['Giga Drain', 'Mean Look'] },
  ].map((set, i) => checkedTeam(adv, [set], sides[i]));
  const battle = new Battle({ formatid: adv, seed: '1,2,3,66',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  battle.makeChoices('move 1', 'move 2');
  for (let i = 0; i < 3; i++) battle.makeChoices('move 1', 'move 1');
  const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
  battle.destroy();
  assert.equal(observed.filter(l => l.startsWith('|-heal|p2a: Gengar|') && l.includes('[of] p1a: Milotic')).length, 3);
  const sets = sides.map(side => setsFromLog(observed, side, adv, { standIn: true, channel: 0 }).sets);
  const inf = await inferSpreads({ formatid: adv, observed, channel: 0, sets, known: [false, false],
    playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-19' });
  assert(inf.complete, JSON.stringify(inf.built.report.diffs));
  const fresh = await playInput(inf.built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
  for (const [i, [real]] of teams.entries()) {
    const p = inf.pokemon.find(p => p.id === sides[i] + ':0');
    assert(p.contains(fullEvs(real.evs), real.nature, real.ivs));
    const { items, abilities } = inf.equipment.get(p.id);
    assert(items.some(v => toID(v) === toID(real.item)));
    assert(abilities.some(v => toID(v) === toID(real.ability)));
  }
  console.log('PASS: two hidden recipients can refit their earlier rolls and replay the later transfers.');
}

// The last percentage needs earlier rolls that fit the same
// investment. In the second game the transfer has no public amount.
if (mine()) {
  for (const { atk, hp, def, iv, seed, turns, transfer } of [
    { atk: 248, hp: 16, def: 96, iv: 31, seed: 17, turns: [1, 3, 2, 3, 3, 2, 3, 2, 3, 3] },
    { atk: 110, hp: 80, def: 24, iv: 0, seed: 6, turns: [1, 3, 2, 3, 3, 3, 3, 3], transfer: 6 },
  ]) {
    const teams = [
      { species: 'Weavile', ability: 'Pressure', nature: 'Jolly', evs: { atk },
        moves: ['Ice Spinner', 'Brick Break', 'Agility'] },
      { species: 'Comfey', ability: 'Triage', nature: 'Brave', item: 'Leftovers',
        evs: { hp, def, atk: 4 }, ivs: { hp: iv }, moves: transfer ? ['Calm Mind', 'Leech Seed'] : ['Calm Mind'] },
    ].map((set, i) => checkedTeam(sv, [{ gender: 'F', ...set }], sides[i]));
    const battle = new Battle({ formatid: sv, seed: '1,2,3,' + seed,
      p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
    battle.makeChoices('team 1', 'team 1');
    for (const n of turns) battle.makeChoices('move ' + n, battle.turn === transfer ? 'move 2' : 'move 1');
    assert.equal(battle.turn, turns.length + 1);
    const observed = extractChannelMessages(battle.log.join('\n'), [1])[1];
    battle.destroy();
    if (transfer) assert(observed.includes('|-heal|p2a: Comfey|75/100|[silent]'));
    const seen = setsFromLog(observed, 'p2', sv, { standIn: true, channel: 1 }).sets;
    const result = await inferSpreads({ formatid: sv, observed, channel: 1, sets: [teams[0], seen],
      known: [true, false], playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: null });
    assert(result.complete, JSON.stringify(result.built.report.diffs));
    const real = teams[1][0];
    assert(result.pokemon.find(p => p.id === 'p2:0').contains(real.evs, real.nature, real.ivs));
    const fresh = await playInput(result.built.inputLog);
    assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[1]).match);
  }
  console.log('PASS: a new spread with different earlier rolls reproduces both recoveries and keeps both planted sets.');
}

// Damage on one Pokémon can constrain the other's maximum through
// recoil. Check both versions of the simulator callback. The Gen 9
// witness needs an earlier hit refitted, even with no incoming damage.
if (mine()) {
  for (const [formatid, channel] of [[sv, 0], [adv, 2]]) {
    const teams = [
      { species: formatid === adv ? 'Snorlax' : 'Staraptor', ability: formatid === adv ? 'Thick Fat' : 'Intimidate',
        nature: 'Adamant', evs: { atk: 252 }, ivs: { hp: formatid === adv ? 31 : 0 },
        moves: [formatid === adv ? 'Double-Edge' : 'Brave Bird'] },
      { species: 'Blissey', ability: 'Natural Cure', nature: 'Bold',
        evs: { hp: formatid === adv ? 0 : 252, def: 252 }, moves: ['Defense Curl'] },
    ].map((set, i) => checkedTeam(formatid, [set], sides[i]));
    const battle = new Battle({ formatid, seed: '1,2,3,4',
      p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
    if (formatid === sv) battle.makeChoices('team 1', 'team 1');
    battle.makeChoices('move 1', 'move 1');
    assert.equal(battle.turn, 2);
    const observed = extractChannelMessages(battle.log.join('\n'), [channel])[channel];
    battle.destroy();
    const known = sides.map((_, s) => s + 1 === channel);
    const sets = sides.map((side, s) => known[s] ? teams[s] :
      setsFromLog(observed, side, formatid, { standIn: true, channel }).sets);
    const result = await inferSpreads({ formatid, observed, channel, sets, known,
      playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: null });
    assert(result.complete, JSON.stringify(result.built.report.diffs));
    const fresh = await playInput(result.built.inputLog);
    assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[channel]).match);
    for (const [s, [set]] of teams.entries()) {
      if (known[s]) continue;
      const p = result.pokemon.find(p => p.id === sides[s] + ':0');
      assert(p.contains(set.evs, set.nature, set.ivs));
      assert(p.spreads < p.from);
      assert(result.events.some(e => e.residual === '-damage' && e.cuts.some(c => c.id === p.id && c.after < c.before)));
    }
  }
  console.log('PASS: a public hit and its recoil narrow both maxima and keep the planted sets.');
}
// An earlier roll can give the same displayed hit but a different
// recovery many turns later. Hold the teams fixed to isolate the dice.
if (mine()) {
  for (const [seed, species, ability, move, turn] of [
    [44, 'Zapdos', 'Pressure', 'Thunderbolt', 2],
    [164, 'Aerodactyl', 'Pressure', 'Double-Edge', 8],
  ]) {
    const sets = [
      { species, ability, item: 'Leftovers', gender: species === 'Zapdos' ? undefined : 'M',
        nature: 'Adamant', evs: { hp: 4, atk: 252, spe: 252 }, moves: [move, 'Agility'] },
      { species: 'Umbreon', ability: 'Synchronize', gender: 'F', nature: 'Serious', item: 'Leftovers',
        evs: { hp: 252, atk: 252, spd: 4 }, moves: ['Mean Look'] },
    ].map((set, i) => checkedTeam(adv, [set], sides[i]));
    const battle = new Battle({ formatid: adv, seed: `1,2,3,${seed}`,
      p1: { name: 'A', team: Teams.pack(sets[0]) }, p2: { name: 'B', team: Teams.pack(sets[1]) } });
    for (let n = 0; n < 10; n++) battle.makeChoices(n ? 'move 2' : 'move 1', 'move 1');
    const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
    battle.destroy();
    const options = { formatid: adv, playerNames: ['A', 'B'], sampleSeed: 1, observed, channel: 0, threads: 1, maxProbes: 32 };
    const initial = await reconstruct({ ...options, packedTeams: sets.map(t => Teams.pack(t)),
      stopAtMismatch: true, fixedReadings: true, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 4 });
    assert.equal(initial.report.diffs[0].turn, turn);
    assert(initial.report.diffs[0].expected.startsWith('|-heal|'));
    const { built } = await searchReplay({ ...options, known: [true, true], sets });
    assert(built.report.complete, JSON.stringify(built.report.diffs));
    const fresh = await playInput(built.inputLog);
    assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
  }
  console.log('PASS: earlier damage rolls can account for a later recovery with unchanged teams.');
}
// A sparse one-stat trial used to pass the validator and fail as soon
// as Teams.unpack supplied the other five IVs.
const trialMove = { species: 'Machamp', ability: 'Guts', moves: ['Hidden Power Fighting'], evs: { hp: 252 } };
assert.equal(checkedTeam(adv, [{ ...trialMove, ivs: { hp: 0 } }], 'p1', { trial: true }), null);
const normalized = Teams.unpack(Teams.pack(checkedTeam(adv, [trialMove], 'p1')));
assert.equal(TeamValidator.get(adv).validateTeam(normalized), null);
// The recipient's typed move fixes several IVs during validation.
// Changing just one defence must leave those other IVs in place.
if (mine()) {
  const guessed = { species: 'Aerodactyl', gender: 'F', ability: 'Rock Head', item: 'Choice Band',
    moves: ['Double-Edge', 'Hidden Power Flying'] };
  const initial = checkedTeam(adv, [{ ...guessed, nature: 'Naive', evs: { hp: 4, atk: 252, spe: 252 } }], 'p1')[0];
  const real = { ...initial, ivs: { ...initial.ivs, spd: 0 } };
  const attacker = { species: 'Zapdos', ability: 'Pressure', item: 'Leftovers', nature: 'Jolly',
    evs: { hp: 4, spa: 252, spe: 252 }, moves: ['Hidden Power Grass'] };
  const teams = [[real], [attacker]].map((team, i) => checkedTeam(adv, team, sides[i]));
  const game = new Battle({ formatid: adv, seed: '1,2,3,2',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  game.makeChoices('move 1', 'move 1');
  const observed = extractChannelMessages(game.log.join('\n'), [2])[2];
  game.destroy();
  assert(observed.includes('|-damage|p1a: Aerodactyl|58/100'));
  const inf = await inferSpreads({ formatid: adv, observed, channel: 2, sets: [[guessed], teams[1]],
    known: [false, true], playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-19' });
  assert(inf.complete, JSON.stringify(inf.built.report.diffs));
  assert(inf.pokemon.find(p => p.id === 'p1:0').contains(fullEvs(real.evs), real.nature, real.ivs));
  const fresh = await playInput(inf.built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[2]).match);
  console.log('PASS: an IV change preserves the other IVs supplied by the validator.');
}
// A private proposal may use the simulator's HP immediately after
// a shared change. That HP stays out of the evidence.
if (mine()) {
  const play = (def, hp = 248) => {
    const sets = [
      [{ species: 'Weezing', ability: 'Levitate', nature: 'Serious', evs: { hp, def }, moves: ['Pain Split'] }],
      [{ species: 'Marowak', ability: 'Rock Head', item: 'Thick Club', nature: 'Serious',
        evs: { atk: 132, spa: 132 }, moves: ['Rock Slide'] }],
    ].map((team, i) => Teams.unpack(Teams.pack(checkedTeam(adv, team, sides[i]))));
    const game = new Battle({ formatid: adv, seed: '1,2,3,4',
      p1: { name: 'A', team: Teams.pack(sets[0]) }, p2: { name: 'B', team: Teams.pack(sets[1]) } });
    game.makeChoices('move 1', 'move 1');
    const built = { inputLog: game.inputLog.slice(), rawLog: game.log.slice() };
    game.destroy();
    const observed = extractChannelMessages(built.rawLog.join('\n'), [0])[0];
    const hit = observed.find(line => line.startsWith('|-damage|p1a: Weezing|'));
    return { sets, built, observed, hit };
  };
  const trial = play(252), real = play(48);
  assert(trial.observed.some(l => l.startsWith('|-sethp|p1a: Weezing|')));
  assert(trial.hit && real.hit && trial.hit !== real.hit);
  const [edit] = await evProposals(trial, {}, { s: 0, i: 0, side: 'p1' },
    { turn: 1, actual: trial.hit, expected: real.hit }, trial.observed, 0, trainingFor(adv));
  const [recipient] = trial.sets[0];
  assert.equal(edit.hp, recipient.evs.hp);
  assert.equal(edit.stat, 'def');
  const changed = { ...recipient, nature: edit.nature, evs: { ...recipient.evs, def: edit.v } };
  const input = trial.built.inputLog.slice();
  const team = Teams.pack(checkedTeam(adv, [changed], 'p1'));
  input[input.findIndex(l => l.startsWith('>player p1 '))] = '>player p1 ' + JSON.stringify({ name: 'A', team });
  input.splice(1, 0, atLine(Object.fromEntries(edit.rolls)));
  const fresh = await playInput(input);
  assert(!fresh.errors.length && verifiedReplay(real.observed, fresh.channels[0]).match);
  const [planted] = real.sets[0];
  const inf = await inferSpreads({ formatid: adv, observed: real.observed, channel: 0,
    sets: [[{ ...planted, nature: '', evs: fullEvs({}) }], real.sets[1]], known: [false, true],
    playerNames: ['A', 'B'], sampleSeed: 1, threads: 1, battleDate: '2026-12-19' });
  assert(inf.complete, JSON.stringify(inf.built.report.diffs));
  assert(inf.events.some(e => e.damage));
  // These identical displays come from different exact HP. Keep both
  // even when the private proposal started from just one of them.
  const other = play(48, 220);
  assert(verifiedReplay(real.observed, other.observed).match);
  const privateHP = game => game.built.rawLog.find(l => l.startsWith('|-sethp|p1a: Weezing|'));
  assert.notEqual(privateHP(real), privateHP(other));
  const kept = inf.pokemon.find(p => p.id === 'p1:0');
  for (const set of [planted, changed, other.sets[0][0]]) assert(kept.contains(set.evs, set.nature, set.ivs));
  console.log('PASS: the hit after a shared HP change guides a fresh trial.');
}
// Pain Split leaves both with the same HP, each shown out of its own maximum, so
// the two lines tell how many times the one maximum is the other.
if (mine()) {
  const formatid = 'gen9nationaldex';
  const play = hp => {
    const teams = [
      [{ species: 'Muk', ability: 'Poison Touch', item: 'Black Sludge', nature: 'Careful', evs: { hp, spd: 252, spe: 4 }, moves: ['Pain Split'] }],
      [{ species: 'Corviknight', ability: 'Pressure', item: 'Leftovers', nature: 'Impish', evs: { hp: 248, def: 252, spd: 8 }, moves: ['Iron Defense'] }],
    ].map((team, i) => Teams.pack(checkedTeam(formatid, team, sides[i])));
    const game = new Battle({ formatid, seed: '1,2,3,1', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    if (game.requestState === 'teampreview') game.makeChoices('team 1', 'team 1');
    game.p1.pokemon[0].sethp(20);
    game.makeChoices('move 1', 'move 1');
    const rawLog = game.log.slice(), max = game.p1.pokemon[0].maxhp;
    game.destroy();
    return { rawLog, max, shown: extractChannelMessages(rawLog.join('\n'), [0])[0] };
  };
  const real = play(0), trial = play(252);
  const [turn, guess] = [real, trial].map(({ shown }) => shown.slice(shown.indexOf('|turn|1')));
  const index = turn.findIndex(line => line.startsWith('|-sethp|'));
  const { times, off } = splitOff({ built: trial }, { turn: 1, index, expected: turn[index], actual: guess[index] }, [[], turn], 0);
  assert.deepEqual([...times.keys()].sort(), ['p1a: Muk', 'p2a: Corviknight']);
  assert(off > 0 && Math.abs(times.get('p1a: Muk')[0] - real.max / trial.max) < 0.03, JSON.stringify([...times]));
  assert(Math.abs(times.get('p2a: Corviknight')[0] - trial.max / real.max) < 0.03, JSON.stringify([...times]));
  // One it fills up shows nothing of how much there was. The other one tells its maximum all the same.
  const filled = (evs) => {
    const teams = [
      [{ species: 'Dusclops', ability: 'Pressure', item: 'Eviolite', nature: 'Bold', evs: { def: 252, ...evs }, moves: ['Pain Split'] }],
      [{ species: 'Cetitan', ability: 'Thick Fat', item: 'Leftovers', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Curse'] }],
    ].map((team, i) => Teams.pack(checkedTeam(formatid, team, sides[i])));
    const game = new Battle({ formatid, seed: '1,2,3,1', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    if (game.requestState === 'teampreview') game.makeChoices('team 1', 'team 1');
    const [dusclops] = game.p1.pokemon;
    dusclops.sethp(Math.floor(dusclops.maxhp * 0.44));
    game.add('-sethp', dusclops, dusclops.getHealth);
    game.makeChoices('move 1', 'move 1');
    const rawLog = game.log.slice(), max = dusclops.maxhp;
    game.destroy();
    const shown = extractChannelMessages(rawLog.join('\n'), [0])[0];
    return { rawLog, max, shown, turn: shown.slice(shown.indexOf('|turn|1')) };
  };
  const [small, large] = [filled({}), filled({ hp: 252 })];
  const line = small.turn.findIndex((l, i) => i && l.startsWith('|-sethp|p2a') && l !== large.turn[i]);
  assert(line > 0 && small.turn.some(l => l.startsWith('|-sethp|p1a: Dusclops|100/100')) && large.turn.some(l => l.startsWith('|-sethp|p1a: Dusclops|100/100')));
  const by = splitOff({ built: large }, { turn: 1, index: line, expected: small.turn[line], actual: large.turn[line] }, [[], small.turn], 0).times;
  const far = by.get('p1a: Dusclops').map(times => Math.abs(times * large.max - small.max));
  assert(Math.min(...far) < 6 && Math.max(...by.get('p2a: Cetitan')) > 1, JSON.stringify([...by]));
  console.log('PASS: both lines of a shared HP change say how far off one maximum is against the other.');
}

// Two pairs of maxima can print the same shared HP and then disagree on the next
// hit. The solver moves both maxima together, keeping the shared lines.
if (mine()) {
  const formatid = 'gen9championsbssregmd', training = trainingFor(formatid);
  const bench = (species, ability) => ({ species, ability, nature: 'Serious', evs: { hp: 2 }, moves: ['Protect'] });
  const team = lead => checkedTeam(formatid, [lead,
    bench('Dragonite', 'Multiscale'), bench('Garchomp', 'Rough Skin'), bench('Primarina', 'Torrent'),
    bench('Metagross', 'Clear Body'), bench('Mimikyu', 'Disguise')], 'x');
  const evs = stats => ({ hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0, ...stats });
  const setsOf = (rh, vh, rd, va) => [
    team({ species: 'Rotom-Heat', ability: 'Levitate', item: 'Rocky Helmet', nature: 'Jolly',
      evs: evs({ hp: rh, def: rd, spe: Math.min(32, 66 - rh - rd) }), moves: ['Will-O-Wisp', 'Pain Split', 'Protect'] }),
    team({ species: 'Venusaur', ability: 'Overgrow', item: 'Venusaurite', nature: 'Calm',
      evs: evs({ hp: vh, atk: va, spd: Math.min(32, 66 - vh - va) }), moves: ['Poison Jab', 'Leech Seed', 'Protect'] }),
  ];
  const choices = [['team 123', 'team 123'], ['move 1', 'move 2 mega'], ['move 3', 'move 3'],
    ['move 3', 'move 3'], ['move 2', 'move 1'], ['move 3', 'move 1']];
  const play = sets => {
    const packed = sets.map(t => Teams.pack(t));
    const game = new Battle({ formatid, seed: '2,3,4,5', p1: { name: 'A', team: packed[0] }, p2: { name: 'B', team: packed[1] } });
    for (const both of choices) game.makeChoices(...both);
    const inputLog = game.inputLog.slice();
    const observed = battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]);
    game.destroy();
    return { inputLog, observed, turns: splitTurns(observed) };
  };
  const real = play(setsOf(32, 32, 32, 0)), guessSets = setsOf(16, 14, 32, 1), guess = play(guessSets);
  const split = turn => turn.filter(line => line.startsWith('|-sethp|'));
  const jab = turn => turn.find(line => line.startsWith('|-damage|p1a: Rotom|') && !line.includes('[from]'));
  assert.deepEqual(split(real.turns[4]), split(guess.turns[4]));
  assert.notEqual(jab(real.turns[4]), jab(guess.turns[4]));
  const slots = guessSets.flatMap((team, s) => team.map((set, i) => ({ s, i, side: sides[s], name: set.species, max: null })));
  const index = real.turns[4].indexOf(jab(real.turns[4]));
  const read = await readHits({ built: { inputLog: guess.inputLog } }, slots, real.turns, 0, { turn: 4, index });
  const model = new Battle({ formatid });
  const fit = fitHits(model, read.hits, guessSets, { training, fixed: () => false, health: true, near: true,
    paces: read.paces, chains: read.chains, splits: read.splits, seed: 1 });
  model.destroy();
  assert(fit.length, `the hit after a shared HP change stayed unfit: ${fit.unfit}`);
  const fitted = fit.reduce((sets, { slot, patch }) => sets.map((team, s) => s !== slot.s ? team :
    team.map((set, i) => i !== slot.i ? set : { ...set, ...patch, evs: patch.evs || set.evs })), guessSets);
  const played = play(fitted);
  assert.equal(jab(played.turns[4]), jab(real.turns[4]), JSON.stringify(played.turns[4]));
  console.log('PASS: the hit after a shared HP change moves both maxima together.');
}

// A hit so weak that Showdown raises it from 0 to 1 has no list of what each roll does.
// The HP it leads to is followed all the same.
if (mine()) {
  const formatid = 'gen9nationaldex', names = ['Caterpie', 'Skarmory'];
  const team = set => Teams.pack([{ nature: 'Hardy', evs: { hp: 4 }, ...set }]);
  const battle = new Battle({ formatid, seed: '1,2,3,4',
    p1: { name: 'A', team: team({ species: names[0], ability: 'Run Away', item: 'Life Orb', moves: ['Bug Bite'], level: 10 }) },
    p2: { name: 'B', team: team({ species: names[1], ability: 'Keen Eye', moves: ['Iron Defense'], level: 100 }) } });
  for (const choice of ['team 1', 'move 1']) battle.makeChoices(choice, choice);
  const turns = splitTurns(battleLines(extractChannelMessages(battle.log.join('\n'), [-1])[-1])), inputLog = battle.inputLog.slice();
  battle.destroy();
  const slots = names.map((name, s) => ({ s, i: 0, side: sides[s], name, max: null })), index = turns[1].length - 1;
  const { hits, chains } = await readHits({ built: { inputLog } }, slots, turns, -1, { turn: 1, index });
  assert.deepEqual(hits.map(hit => [Boolean(hit.exact), Boolean(hit.exact?.amounts)]), [[true, false]]);
  assert.equal(chains.length, 2);
  console.log('PASS: a hit too weak to follow roll by roll keeps its place among the others.');
}

// A move an ability drew in was chosen for another target.
if (mine()) {
  for (const [ability, drawer, move, species, own] of [
    ['Lightning Rod', 'Raichu', 'Thunderbolt', 'Blissey', 'Natural Cure'], ['Storm Drain', 'Gastrodon', 'Scald', 'Slowking', 'Oblivious']]) {
    const formatid = 'gen9doublesou';
    const teams = [
      [{ species: 'Torkoal', ability: 'White Smoke', moves: ['Protect', 'Iron Defense'] }, { species: drawer, ability, moves: ['Protect', 'Rain Dance'] }],
      [{ species, ability: own, moves: [move] }, { species: 'Snorlax', ability: 'Thick Fat', moves: ['Curse'] }],
    ].map((team, s) => Teams.pack(checkedTeam(formatid, team.map(set => ({ nature: 'Serious', evs: { hp: 252 }, item: '', ...set })), sides[s], { trial: true })));
    const battle = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    if (battle.requestState === 'teampreview') battle.makeChoices('team 12', 'team 12');
    battle.makeChoices('move irondefense, move raindance', `move ${toID(move)} 1, move curse`);
    const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
    battle.destroy();
    assert(observed.includes(`|-activate|p1b: ${drawer}|ability: ${ability}`));
    const built = await reconstruct({ formatid, observed, channel: 0, packedTeams: teams, playerNames: ['A', 'B'], sampleSeed: 1, threads: 1,
      maxProbes: 8, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 1, stopAtMismatch: true, fixedReadings: true });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
  console.log('PASS: a move drawn in by an ability was chosen for another target.');
}

// What a trial shows for the wrong reason names who to change: the Pokemon whose
// attack a heal went by, both guesses of one holder, the one a Ditto copied, both
// holders of items that make an effect last, the order of a moveset and a happiness.
if (mine()) {
  const timid = { nature: 'Timid', evs: { spa: 252, spe: 252 } };
  const bench = [['Venusaur', 'Overgrow'], ['Charizard', 'Blaze'], ['Pidgeot', 'Keen Eye'], ['Arbok', 'Intimidate']]
    .map(([species, ability]) => ({ species, ability, evs: { hp: 32 }, moves: ['Protect'] }));
  const cases = [
    // 0 Attack IVs under a nature that lowers it.
    [played('gen9ou', [
      [{ species: 'Brambleghast', ability: 'Wind Rider', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Substitute', 'Curse', 'Strength Sap'] }],
      [{ species: 'Zapdos', ability: 'Static', ...timid, ivs: { atk: 0 }, moves: ['Agility'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 3', 'move 1']], 1), 1, 0, {}, '|-heal|', 400],
    [played('gen9ou', [
      [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', moves: ['Stealth Rock', 'Protect'] }],
      [{ species: 'Corviknight', ability: 'Mirror Armor', moves: ['Protect'] },
        { species: 'Zapdos', ability: 'Static', item: 'Heavy-Duty Boots', ...timid, moves: ['Roost'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2']], 0), 1, 1, { item: 'Leftovers', ability: 'Pressure' }, '|switch|p2a: Zapdos', 400],
    [played('gen9doublesou', [
      [{ species: 'Ditto', ability: 'Imposter', item: 'Choice Scarf', moves: ['Transform'] }, { species: 'Snorlax', ability: 'Thick Fat', moves: ['Curse'] }],
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }, { species: 'Greninja', ability: 'Torrent', ...timid, moves: ['Water Shuriken', 'Dark Pulse'] },
        { species: 'Amoonguss', ability: 'Regenerator', moves: ['Protect'] }],
    ], ['team 12', 'team 123'], [['move 2 1, move 1', 'move 1, switch 3']], 0), 1, 1, { ability: 'Protean' }, '|-transform|p1a: Ditto|p2b: Greninja', 8],
    // Two effects outlast the turn, each by an item of its own.
    [played('gen9doublesou', [
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }, { species: 'Snorlax', ability: 'Thick Fat', moves: ['Curse'] }],
      [{ species: 'Meowstic', ability: 'Prankster', item: 'Light Clay', moves: ['Light Screen', 'Calm Mind'] },
        { species: 'Indeedee-F', ability: 'Psychic Surge', item: 'Terrain Extender', moves: ['Calm Mind'] }],
    ], ['team 12', 'team 12'], ['move 1', ...Array(5).fill('move 2')].map(first => ['move 1, move 1', `${first}, move 1`]), 0),
    1, 0, {}, '|-sidestart|p2: B|move: Light Screen', 400],
    // Conversion takes the type of the first move its user knows.
    [played('gen9nationaldex', [
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Protect', 'Calm Mind'] }],
      [{ species: 'Porygon-Z', ability: 'Adaptability', ...timid, moves: ['Thunderbolt', 'Conversion', 'Tri Attack', 'Recover'] }],
    ], ['team 1', 'team 1'], [['move 2', 'move 2'], ['move 2', 'move 4'], ['move 2', 'move 1']], 0),
    1, 0, { moves: ['Tri Attack', 'Conversion', 'Thunderbolt', 'Recover'] }, '|-start|p2a: Porygon-Z|typechange|Electric', 200],
    // That move may never have shown itself.
    [played('gen9nationaldex', [
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Protect', 'Calm Mind'] }],
      [{ species: 'Porygon-Z', ability: 'Adaptability', ...timid, moves: ['Shadow Ball', 'Conversion', 'Tri Attack', 'Recover'] }],
    ], ['team 1', 'team 1'], [['move 2', 'move 2'], ['move 2', 'move 4']], 0),
    1, 0, { moves: ['Conversion', 'Recover'] }, '|-start|p2a: Porygon-Z|typechange|Ghost', 200],
    // A Frustration that was weak after all.
    [played('gen9nationaldex', [
      [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Calm Mind'] }],
      [{ species: 'Lopunny', ability: 'Limber', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Frustration'], happiness: 255 }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0), 1, 0, { happiness: 0 }, '|move|p2a: Lopunny|Frustration', 200],
    // A Round that another one brought forward was still chosen.
    [played('gen9championsdoublesou', [
      [{ species: 'Slowbro', ability: 'Oblivious', evs: { hp: 32 }, moves: ['Calm Mind'] },
        { species: 'Snorlax', ability: 'Thick Fat', nature: 'Jolly', evs: { spe: 32 }, moves: ['Curse'] }, ...bench],
      [{ species: 'Regieleki', ability: 'Transistor', evs: { hp: 32 }, moves: ['Round', 'Protect'] },
        { species: 'Porygon-Z', ability: 'Adaptability', nature: 'Quiet', evs: { hp: 32 }, moves: ['Round', 'Protect'] }, ...bench],
    ], ['team 123456', 'team 123456'], [['move 1, move 1', 'move 1 1, move 1 1']], 0), 1, 1, {}, '|move|p2b: Porygon-Z|Round|p1a: Slowbro|[from] move: Round', 6],
    // Dragged out before the Dragon Tail it had chosen itself.
    [played('gen9nationaldex', [
      [{ species: 'Goodra', ability: 'Sap Sipper', item: 'Assault Vest', moves: ['Ice Beam', 'Flamethrower', 'Dragon Tail'] },
        { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
      [{ species: 'Kommo-o', ability: 'Bulletproof', evs: { hp: 252, spe: 4 }, moves: ['Dragon Tail', 'Protect'] }],
    ], ['team 12', 'team 1'], [['move 1', 'move 2'], ['move 2', 'move 2'], ['move 3', 'move 1']], 0), 0, 0, {}, '|drag|p1a: Blissey', 40],
    // A hit that a Focus Sash held was strong enough for a knockout.
    [played('gen9ou', [
      [{ species: 'Excadrill', ability: 'Mold Breaker', item: 'Focus Sash', moves: ['Swords Dance'] }],
      [{ species: 'Ninetales', ability: 'Flash Fire', item: 'Choice Specs', nature: 'Modest', evs: { spa: 252 }, moves: ['Flamethrower'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0), 1, 0, { nature: 'Timid', evs: { hp: 252, spe: 252 } }, '|-enditem|p1a: Excadrill|Focus Sash', 60],
    // A Gyro Ball is strong because its user is slow: the Iron Head before it tells the Attack.
    [played('gen9nationaldex', [
      [{ species: 'Alomomola', ability: 'Regenerator', moves: ['Calm Mind', 'Wish'] }],
      [{ species: 'Stakataka', ability: 'Beast Boost', nature: 'Brave', evs: { hp: 252, atk: 252 }, ivs: { spe: 0 }, moves: ['Iron Head', 'Gyro Ball', 'Rest'] }],
    ], ['team 1', 'team 1'], [['move 2', 'move 1'], ['move 2', 'move 2']], 0), 1, 0, { nature: 'Adamant', evs: { hp: 4, atk: 252, spe: 252 } }, '|move|p2a: Stakataka|Gyro Ball', 250],
    // A super effective Hidden Power was not the Grass its set was validated with.
    [played('gen3ou', [
      [{ species: 'Flygon', ability: 'Levitate', moves: ['Protect', 'Earthquake'] }],
      [{ species: 'Blaziken', ability: 'Blaze', moves: ['Hidden Power Ice', 'Fire Blast'] }],
    ], ['move 2', 'move 1'], [], 0), 1, 0, { moves: ['Hidden Power Grass', 'Fire Blast'], hpType: 'Grass', ivs: undefined }, '|-supereffective|p1a: Flygon', 20],
    // The type of a Hidden Power that a Ditto copied goes by the IVs of the Ditto.
    [played('gen9nationaldex', [
      [{ species: 'Ditto', ability: 'Imposter', hpType: 'Ice', moves: ['Transform'] }],
      [{ species: 'Serperior', ability: 'Contrary', moves: ['Hidden Power Fire', 'Glare'] }, { species: 'Heatran', ability: 'Flash Fire', moves: ['Protect'] }],
    ], ['team 1', 'team 12'], [['move 1', 'switch 2']], 0), 0, 0, {}, '|-resisted|p2a: Heatran', 20],
    // One that flinched after it was said to be asleep chose a move that can be used asleep.
    [played('gen3ou', [
      [{ species: 'Porygon2', ability: 'Trace', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Rest', 'Recover', 'Sleep Talk'] }],
      [{ species: 'Aerodactyl', ability: 'Pressure', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Rock Slide'] }],
    ], ['move 1', 'move 1'], [['move 1', 'move 1'], ['move 3', 'move 1']], 0, '1,2,3,4'), 0, 0, {}, '|cant|p1a: Porygon2|flinch', 250],
    // Last Resort works for one that knows nothing else unused.
    [played('gen9nationaldex', [
      [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Calm Mind'] }],
      [{ species: 'Lopunny', ability: 'Limber', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Fake Out', 'Last Resort'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0), 1, 0, {}, '|move|p2a: Lopunny|Last Resort|p1a: Slowbro', 60],
    // Fast in the snow, with an item that makes it stronger: not a Choice Scarf.
    [played('gen9championsdoublesou', [
      [{ species: 'Ninetales-Alola', ability: 'Snow Warning', evs: { hp: 32 }, moves: ['Protect', 'Dazzling Gleam'] },
        { species: 'Beartic', ability: 'Slush Rush', item: 'Choice Band', nature: 'Adamant', evs: { atk: 32 }, moves: ['Ice Punch'] }, ...bench],
      [{ species: 'Malamar', ability: 'Contrary', evs: { hp: 32 }, moves: ['Protect', 'Superpower'] },
        { species: 'Slowbro', ability: 'Oblivious', evs: { hp: 32 }, moves: ['Calm Mind'] }, ...bench],
    ], ['team 123456', 'team 123456'], [['move 2, move 1 1', 'move 2 1, move 1']], 0), 0, 1, { item: 'Choice Scarf', ability: 'Swift Swim' }, '|move|p1b: Beartic|Ice Punch|p2a: Malamar', 300],
    // Sent out by its item before anyone had moved.
    [played('gen9ou', [
      [{ species: 'Tyranitar', ability: 'Sand Stream', item: 'Eject Pack', moves: ['Protect', 'Crunch'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
      [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Calm Mind'] }, { species: 'Landorus-Therian', ability: 'Intimidate', moves: ['Protect'] }],
    ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2'], ['switch 2', ''], ['move 1', 'move 1']], 0), 0, 0, {}, '|-enditem|p1a: Tyranitar|Eject Pack', 6],
    // A boost that went to the best stat of an unusual spread.
    [played('gen9ou', [
      [{ species: 'Iron Valiant', ability: 'Quark Drive', item: 'Booster Energy', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind', 'Moonblast'] }],
      [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Calm Mind', 'Psychic'] }],
    ], ['team 1', 'team 1'], [['move 2', 'move 2'], ['move 2', 'move 2']], 0), 0, 0, {}, '|-start|p1a: Iron Valiant|quarkdrivedef', 6],
    // Cures of a whole team tell how the party stood, with a preview and without one.
    [played('gen9nationaldex', [
      [{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Curse'] }, ...['Skarmory', 'Celebi', 'Swampert', 'Milotic'].map((species, i) => (
        { species, ability: ['Keen Eye', 'Natural Cure', 'Torrent', 'Marvel Scale'][i], moves: [species === 'Celebi' ? 'Heal Bell' : 'Protect'] }))],
      [{ species: 'Gengar', ability: 'Cursed Body', evs: { spe: 252 }, moves: ['Will-O-Wisp'] }],
    ], ['team 15342', 'team 1'], ['move 1', 'switch 4', 'switch 5', 'switch 3', 'move 1'].map(first => [first, 'move 1']), 0),
    0, 0, {}, '|-curestatus|p1: Skarmory', 7],
    [played('gen3ou', [
      [{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Curse'] }, ...['Skarmory', 'Blissey', 'Suicune', 'Tyranitar'].map((species, i) => (
        { species, ability: ['Keen Eye', 'Serene Grace', 'Pressure', 'Sand Stream'][i], moves: [species === 'Blissey' ? 'Heal Bell' : 'Protect'] }))],
      [{ species: 'Zapdos', ability: 'Pressure', evs: { spe: 252 }, moves: ['Thunder Wave'] }],
    ], ['move 1', 'move 1'], ['switch 4', 'switch 5', 'switch 2', 'switch 3', 'move 1', 'move 1'].map(first => [first, 'move 1']), 0),
    0, 0, {}, '|-curestatus|p1: Tyranitar', 6],
    // Each hit of a Beat Up is as strong as the party member it goes by, one of them never seen.
    [played('gen3ou', [
      [{ species: 'Dugtrio', ability: 'Arena Trap', nature: 'Jolly', evs: { spe: 252 }, moves: ['Beat Up'] }, ...['Metagross', 'Porygon2', 'Swampert', 'Skarmory'].map((species, i) => (
        { species, ability: ['Clear Body', 'Trace', 'Torrent', 'Keen Eye'][i], moves: ['Protect'] }))],
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    ], ['move 1', 'move 1'], ['switch 5', 'switch 4', 'switch 2', 'switch 4', 'move 1', 'move 1'].map(first => [first, 'move 1']), 0),
    0, 0, {}, '|-hitcount|p2a: Blissey|5', 60],
    // The same with a critical hit, which says as much once it is scaled.
    [played('gen3ou', [
      [{ species: 'Dugtrio', ability: 'Arena Trap', nature: 'Jolly', evs: { spe: 252 }, moves: ['Beat Up'] }, ...['Metagross', 'Porygon2', 'Swampert', 'Skarmory'].map((species, i) => (
        { species, ability: ['Clear Body', 'Trace', 'Torrent', 'Keen Eye'][i], moves: ['Protect'] }))],
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    ], ['move 1', 'move 1'], ['switch 5', 'switch 4', 'switch 2', 'switch 4', 'move 1', 'move 1', 'move 1'].map(first => [first, 'move 1']), 0, '7,2,3,4'),
    0, 0, {}, '|-crit|p2a: Blissey', 10],
    // Nothing but its item makes this one flinch.
    [played('gen3ou', [
      [{ species: 'Flygon', ability: 'Levitate', item: "King's Rock", nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Earthquake'] }],
      [{ species: 'Slowbro', ability: 'Oblivious', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] }],
    ], ['move 1', 'move 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0, '4,2,3,4'), 0, 0, { item: 'Leftovers' }, '|cant|p2a: Slowbro|flinch', 10],
    // Spikes that did nothing to one that takes burn damage: its item, not Magic Guard.
    [played('gen9ou', [
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] },
        { species: 'Clefable', ability: 'Unaware', item: 'Heavy-Duty Boots', moves: ['Calm Mind', 'Moonlight'] }],
      [{ species: 'Skarmory', ability: 'Keen Eye', nature: 'Impish', evs: { hp: 252, spe: 252 }, moves: ['Spikes', 'Sand Attack'] },
        { species: 'Rotom-Wash', ability: 'Levitate', moves: ['Will-O-Wisp', 'Protect'] }],
    ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['switch 2', 'switch 2'], ['move 1', 'move 1'], ['move 1', 'move 2']], 0),
    0, 1, { ability: 'Magic Guard', item: 'Leftovers' }, '|switch|p1a: Clefable', 20],
    // A Doom Desire of Gen 3 is worked out two turns before it lands.
    [played('gen3ou', [
      [{ species: 'Swampert', ability: 'Torrent', moves: ['Protect'] }],
      [{ species: 'Jirachi', ability: 'Serene Grace', item: 'Choice Band', nature: 'Adamant', evs: { hp: 4, atk: 252, spe: 252 }, moves: ['Doom Desire'] }],
    ], ['move 1', 'move 1'], Array(3).fill(['move 1', 'move 1']), 0), 1, 0, { item: 'Leftovers', nature: undefined, evs: { hp: 4, spa: 252, spe: 252 } },
    '|-damage|p1a: Swampert|49/100', 250],
  ];
  for (const [game, s, i, wrong, shown, most] of cases) {
    assert(game.observed.some(line => line.startsWith(shown)), shown);
    const hidden = setsFromLog(game.observed, sides[s], game.formatid, { standIn: true, channel: game.channel }).sets;
    Object.assign(hidden[i], wrong);
    const { built, work } = await searchReplay({ ...game, sets: game.sets.with(s, hidden), known: [s !== 0, s !== 1] });
    assert(built.report.complete, `${shown} ${JSON.stringify(built.report.diffs[0])}`);
    assert(work.rebuilds <= most, `${shown} ${work.rebuilds}`);
  }
  const others = ['Klefki', 'Aggron', 'Skeledirge', 'Sinistcha', 'Garchomp'].map((species, i) => (
    { species, ability: ['Prankster', 'Sturdy', 'Blaze', 'Hospitality', 'Rough Skin'][i], evs: { hp: 32 }, moves: ['Protect'] }));
  // Guesses that are right but for what one line tells. A side without any is known.
  // `alone` asks it of the order that starts from common sets.
  for (const [game, wrong, most, alone] of [
    // The Weezing that acted too soon in the trial is a Zoroark there as well.
    [played('gen9ou', [
      [{ species: 'Gholdengo', ability: 'Good as Gold', nature: 'Modest', moves: ['Nasty Plot', 'Shadow Ball', 'Make It Rain'] }],
      [{ species: 'Zoroark-Hisui', ability: 'Illusion', nature: 'Quiet', evs: { hp: 252 }, ivs: { spe: 0 }, moves: ['Nasty Plot'] },
        { species: 'Weezing-Galar', ability: 'Levitate', moves: ['Protect'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 3', 'move 1']], 0),
    [null, { nature: 'Timid', evs: { spa: 252, spe: 252 }, ivs: { spe: 31 } }], 15],
    // The Maushold beside it did not shield the Slowbro: the hits that it took later are no larger.
    [played('gen9doublesou', [
      [{ species: 'Glimmora', ability: 'Corrosion', item: 'Leftovers', nature: 'Modest', evs: { hp: 252, spa: 252, spd: 4 }, moves: ['Power Gem'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
      [{ species: 'Maushold', ability: 'Technician', moves: ['Protect'] }, { species: 'Slowbro', ability: 'Oblivious', nature: 'Calm', evs: { hp: 252, spd: 252, def: 4 }, moves: ['Slack Off'] },
        { species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }],
    ], ['team 12', 'team 123'], ['move 1', 'move 1', 'move 1', 'move 1', 'switch 3', 'move 1', 'move 1', 'move 1'].map(beside => ['move 1 2, move 1', `${beside}, move 1`]), 0),
    [{ ability: 'Corrosion', item: 'Leftovers', nature: 'Modest', evs: { hp: 252, spa: 252, spd: 4 } }, { ability: 'Friend Guard' }], 300],
    // A spread move tells only by their places whom it reached.
    [played('gen9doublesou', [
      [{ species: 'Primarina', ability: 'Torrent', item: 'Leftovers', nature: 'Modest', evs: { hp: 252, spa: 252, spd: 4 }, moves: ['Hyper Voice'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
      [{ species: 'Kommo-o', ability: 'Bulletproof', item: 'Leftovers', nature: 'Calm', evs: { hp: 252, spd: 252, spe: 4 }, moves: ['Clangorous Soul'] }, { species: 'Heatran', ability: 'Flash Fire', moves: ['Will-O-Wisp'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1 2']], 0),
    [{ ability: 'Torrent', item: 'Leftovers', nature: 'Modest', evs: { hp: 252, spa: 252, spd: 4 } },
      { ability: 'Soundproof', item: 'Leftovers', nature: 'Calm', evs: { hp: 252, spd: 252, spe: 4 } }], 17],
    // One a Wiki Berry did not confuse has no nature that lowers its Sp. Atk.
    [played('gen9ou', [
      [{ species: 'Garchomp', ability: 'Rough Skin', evs: { hp: 252 }, moves: ['Earthquake'] }],
      [{ species: 'Kingambit', ability: 'Defiant', item: 'Wiki Berry', nature: 'Lonely', evs: { hp: 252, atk: 252, spd: 4 }, moves: ['Iron Head'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1']], 0),
    [null, {}], 20],
    // Sun makes a Hidden Power stronger only where that is Fire, and a Snorlax it hurts
    // that much then has no Thick Fat.
    [played('gen3ou', [
      [{ species: 'Snorlax', ability: 'Immunity', item: 'Leftovers', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Curse'] }],
      [{ species: 'Magneton', ability: 'Magnet Pull', item: 'Leftovers', nature: 'Modest', evs: { hp: 4, spa: 252, spe: 252 }, moves: ['Hidden Power Fire', 'Sunny Day'] }],
    ], ['move 1', 'move 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 1']], 0),
    [{ ability: 'Thick Fat', item: 'Leftovers', nature: 'Careful', evs: { hp: 252, spd: 252 } },
      { item: 'Leftovers', nature: 'Modest', evs: { hp: 4, spa: 252, spe: 252 }, moves: ['Hidden Power Rock', 'Sunny Day'] }], 12, true],
    // A Jirachi that left was not held by the Magneton it faced, which is not in the turn at all.
    [played('gen3ou', [
      [{ species: 'Jirachi', ability: 'Serene Grace', moves: ['Calm Mind'] }, { species: 'Zapdos', ability: 'Pressure', moves: ['Agility'] }],
      [...['Suicune', 'Celebi', 'Swampert', 'Blissey', 'Snorlax'].map((species, i) => (
        { species, ability: ['Pressure', 'Natural Cure', 'Torrent', 'Natural Cure', 'Immunity'][i], moves: ['Protect'] })), { species: 'Magneton', ability: 'Sturdy', moves: ['Thunder Wave'] }],
    ], ['move 1', 'move 1'], [2, 3, 4, 5, 6].map(i => ['move 1', `switch ${i}`]).concat([['switch 2', 'switch 2'], ['move 1', 'move 1']]), 0),
    [{}, { ability: 'Magnet Pull' }], 12],
    // One that flinched never said that it had chosen a move that comes last.
    [played('gen3ou', [
      [{ species: 'Dunsparce', ability: 'Serene Grace', moves: ['Headbutt'] }],
      [{ species: 'Aerodactyl', ability: 'Pressure', item: 'Leftovers', nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 }, moves: ['Agility', 'Sunny Day', 'Taunt', 'Roar'] }],
    ], ['move 1', 'move 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 3'], ['move 1', 'move 4']], 0, '7,2,3,4'),
    [null, { item: 'Leftovers', nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 } }], 12],
    // A Beartic ahead of its Ninetales is fast in the snow. An Iron Ball on the Ninetales does it as
    // well, but then a Trick Room puts that before the Gengar.
    [played('gen9championsdoublesou', [
      [{ species: 'Beartic', ability: 'Slush Rush', item: 'Leftovers', nature: 'Adamant', evs: { atk: 32, spe: 32 }, moves: ['Substitute', 'Swords Dance'] },
        { species: 'Ninetales-Alola', ability: 'Snow Warning', nature: 'Timid', evs: { spa: 32, spe: 32 }, moves: ['Nasty Plot'] }, ...bench],
      [{ species: 'Gardevoir', ability: 'Synchronize', nature: 'Quiet', evs: { hp: 32, spa: 32 }, moves: ['Trick Room', 'Calm Mind'] },
        { species: 'Gengar', ability: 'Cursed Body', nature: 'Modest', evs: { hp: 32, spa: 32 }, moves: ['Protect', 'Nasty Plot'] }, ...bench],
    ], ['team 123456', 'team 123456'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 2, move 2']], 0),
    [{}, null], 40],
    // A Roserade that uses a second move holds no Choice Scarf. It then needs the Speed to go first, and what it
    // took and drained asks for the rest again: one answer settles both.
    [played('gen9nationaldex', [
      [{ species: 'Roserade', ability: 'Natural Cure', item: 'Yache Berry', nature: 'Modest', evs: { hp: 100, spa: 156, spe: 252 }, moves: ['Giga Drain', 'Spikes'] }],
      [{ species: 'Togekiss', ability: 'Serene Grace', item: 'Colbur Berry', nature: 'Modest', evs: { hp: 60, spa: 196, spe: 252 }, moves: ['Dazzling Gleam', 'Roost'] }],
    ], ['team 1', 'team 1'], [1, 1, 2, 1, 1, 2, 1].map(n => ['move 1', `move ${n}`]).concat([['move 2', 'move 2']]), 0),
    [{ item: 'Choice Scarf' }, null], 400],
    // Sturdy leaves this Donphan 1 HP, whatever the hit: only out of 12 is that shown as 9%, and only a low IV gives it 12.
    [played('gen9ou', [
      [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Adamant', evs: { hp: 252, atk: 252, spe: 6 }, moves: ['Earthquake', 'Swords Dance'] }],
      [{ species: 'Donphan', ability: 'Sturdy', level: 1, item: 'Focus Band', nature: 'Adamant', evs: { atk: 252 }, ivs: { hp: 5, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, moves: ['Endeavor', 'Ice Shard'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0),
    [null, {}], 200],
    // A Landorus that hurts nobody who touches it holds no Rocky Helmet. Protective Pads explain a
    // U-turn as well, but the Cinderace then comes back over Stealth Rock unhurt, in its boots.
    [played('gen9ou', [
      [{ species: 'Cinderace', ability: 'Libero', item: 'Heavy-Duty Boots', nature: 'Adamant', evs: { hp: 252, atk: 252, spe: 4 }, moves: ['U-turn'] },
        { species: 'Tornadus-Therian', ability: 'Regenerator', item: 'Assault Vest', evs: { hp: 252, spa: 252, spe: 4 }, moves: ['U-turn'] }],
      [{ species: 'Landorus-Therian', ability: 'Intimidate', item: 'Soft Sand', nature: 'Impish', evs: { hp: 252, def: 252, spe: 4 }, moves: ['Stealth Rock', 'Swords Dance'] }],
    ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', ''], ['move 1', 'move 2'], ['switch 2', '']], 0),
    [{ item: 'Protective Pads', nature: 'Adamant' }, { item: 'Rocky Helmet', nature: 'Impish' }], 8],
    // Palafin changes forme as it leaves, which says just as well that it left too early.
    [played('gen9championsbssregmd', [
      [{ species: 'Palafin', ability: 'Zero to Hero', item: 'Sitrus Berry', nature: 'Adamant', evs: { hp: 32, atk: 32, spe: 2 }, moves: ['Jet Punch'] }, ...others],
      [{ species: 'Zangoose', ability: 'Immunity', item: 'Focus Sash', nature: 'Jolly', evs: { atk: 32, spe: 32, hp: 2 }, moves: ['Swords Dance'] }, ...others],
    ], ['team 123', 'team 123'], [['switch 2', 'switch 3'], ['move 1', 'move 1']], 0),
    [{ nature: 'Jolly', evs: { hp: 2, atk: 32, spe: 32 } }, { nature: 'Adamant', evs: { hp: 32, atk: 32, spe: 2 } }], 8],
    // So does Great Tusk, whose Protosynthesis ends without a word: slower than one, faster than the other.
    [played('gen9ou', [
      [{ species: 'Great Tusk', ability: 'Protosynthesis', item: 'Booster Energy', nature: 'Adamant', evs: { hp: 252, atk: 252, spe: 4 }, moves: ['Bulk Up'] },
        { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
      [{ species: 'Raging Bolt', ability: 'Protosynthesis', nature: 'Modest', evs: { hp: 252, spa: 252 }, moves: ['Calm Mind'] },
        { species: 'Kingambit', ability: 'Defiant', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Swords Dance'] }],
    ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2'], ['switch 2', 'switch 2'], ['move 1', 'move 1']], 0),
    [{ item: 'Booster Energy', nature: 'Jolly', evs: { atk: 252, spe: 252 } }, { nature: 'Timid', evs: { spa: 252, spe: 252 } }], 20],
    // One that leaves asleep and says nothing has no Natural Cure, whoever comes in for it.
    [played('gen9nationaldex', [
      [{ species: 'Breloom', ability: 'Technician', moves: ['Spore', 'Protect'] }],
      [{ species: 'Starmie', ability: 'Analytic', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Agility'] }, { species: 'Clefable', ability: 'Unaware', moves: ['Protect'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 2', 'move 1']], 0),
    [null, { ability: 'Natural Cure', nature: 'Timid', evs: { spa: 252, spe: 252 } }], 4],
    // What Magic Guard kept out needs Heavy-Duty Boots once the hit shows it is Unaware.
    [played('gen9ou', [
      [{ species: 'Clefable', ability: 'Magic Guard', item: 'Leftovers', nature: 'Modest', evs: { hp: 252, spa: 252, spd: 4 }, moves: ['Stealth Rock', 'Calm Mind', 'Moonblast'] }],
      [{ species: 'Clefable', ability: 'Unaware', item: 'Heavy-Duty Boots', nature: 'Calm', evs: { hp: 252, spd: 252, def: 4 }, moves: ['Protect'] },
        { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
    ], ['team 1', 'team 12'], [['move 1', 'switch 2'], ['move 2', 'move 1'], ['move 2', 'switch 2'], ['move 3', 'move 1'], ['move 3', 'move 1']], 0),
    [null, { ability: 'Magic Guard', item: 'Leftovers', nature: 'Calm', evs: { hp: 252, spd: 252, def: 4 } }], 20],
    // A Download that raised Attack compared two stats, one of which no hit had used.
    [played('gen9ou', [
      [{ species: 'Slowking', ability: 'Regenerator', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, spd: 252 }, moves: ['Slack Off'] }],
      [{ species: 'Garchomp', ability: 'Rough Skin', evs: { atk: 252 }, moves: ['Dragon Claw'] },
        { species: 'Porygon2', ability: 'Download', item: 'Eviolite', moves: ['Recover'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1']], 0),
    [{ item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252, spd: 4 } }, null], 30],
    // A web it walked over says that it wears boots, and that its hit before had more Attack behind it.
    [played('gen9ou', [
      [{ species: 'Hippowdon', ability: 'Sand Force', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Slack Off'] },
        { species: 'Galvantula', ability: 'Compound Eyes', item: 'Focus Sash', moves: ['Sticky Web'] }],
      [{ species: 'Kingambit', ability: 'Defiant', item: 'Heavy-Duty Boots', nature: 'Careful', evs: { hp: 252, atk: 252, spd: 4 }, moves: ['Kowtow Cleave', 'Protect'] },
        { species: 'Blissey', ability: 'Natural Cure', evs: { hp: 252 }, moves: ['Soft-Boiled'] }],
    ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['switch 2', 'move 2'], ['move 1', 'move 2'], ['switch 2', 'switch 2'], ['move 1', 'switch 2'], ['move 1', 'move 1']], 0),
    [null, { item: 'Black Glasses', nature: 'Careful', evs: { hp: 252, atk: 4, spd: 252 } }], 240],
    // Only a stronger item lets the Dragonite hit a Volcarona it knows this hard. Its Life Orb
    // would have told of itself and a Choice Band would have refused the second move, so the
    // hit is solved again without either.
    ...[9, 13].map(seed => [played('gen9championsou', [
      [{ species: 'Dragonite', ability: 'Inner Focus', item: 'Dragon Fang', nature: 'Adamant', evs: { hp: 2, atk: 32, spe: 32 }, moves: ['Outrage', 'Roost'] }, ...others],
      [{ species: 'Volcarona', ability: 'Flame Body', nature: 'Bold', evs: { hp: 32, def: 32 }, moves: ['Will-O-Wisp', 'Morning Sun'] }, ...others],
    ], ['team 123456', 'team 123456'], [['move 2', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 2']], 0, `1,2,3,${seed}`),
    [{ item: 'White Herb' }, null], 240]),
    // A Corviknight that hits as weakly as it can says how bulky the Hippowdon is, and with that
    // that the Dragonite before it held something that made its hit stronger.
    [played('gen9ou', [
      [{ species: 'Hippowdon', ability: 'Sand Force', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Stockpile', 'Slack Off'] }],
      [{ species: 'Dragonite', ability: 'Inner Focus', item: 'Choice Band', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Dragon Claw'] },
        { species: 'Corviknight', ability: 'Pressure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Brave Bird'] }],
    ], ['team 1', 'team 12'], [['move 2', 'move 1'], ['move 2', 'switch 2'], ['move 2', 'move 1']], 0),
    [{ nature: 'Gentle', evs: { hp: 252, spd: 252 } }, { item: 'Heavy-Duty Boots', nature: 'Adamant', evs: { hp: 252, atk: 252 } }], 240],
    // A Gengar that outran the Electrode is faster than any Breloom that outran it, but for a Choice Scarf.
    [played('gen9ou', [
      [{ species: 'Gengar', ability: 'Cursed Body', item: 'Air Balloon', nature: 'Modest', evs: { spa: 252, spe: 188 }, moves: ['Nasty Plot'] }],
      [{ species: 'Breloom', ability: 'Technician', item: 'Choice Scarf', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Swords Dance'] },
        { species: 'Electrode', ability: 'Static', item: 'Air Balloon', nature: 'Quiet', evs: { hp: 252 }, ivs: { spe: 0 }, moves: ['Light Screen'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1']], 0),
    [{ nature: 'Modest', evs: { spa: 252, spe: 252 } }, { item: 'Leftovers', nature: 'Jolly', evs: { atk: 252, spe: 252 } }], 60],
    // The Sticky Barb of an Alomomola whose own item was knocked off is that of the Clefable it touched.
    [played('gen9ou', [
      [{ species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Knock Off', 'Calm Mind'] }],
      [{ species: 'Alomomola', ability: 'Regenerator', item: 'Heavy-Duty Boots', nature: 'Relaxed', evs: { hp: 252, def: 252 }, moves: ['Protect', 'Body Slam'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 2'], ['move 2', 'move 2'], ['move 2', 'move 1']], 0),
    [{ nature: 'Bold', evs: { hp: 252, def: 252 } }, { nature: 'Relaxed', evs: { hp: 252, def: 252 } }], 5],
    // An Infestation lasts for seven turns only under a Grip Claw.
    [played('gen9ou', [
      [{ species: 'Toxapex', ability: 'Regenerator', item: 'Grip Claw', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Infestation', 'Recover'] }],
      [{ species: 'Blissey', ability: 'Natural Cure', item: 'Heavy-Duty Boots', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Soft-Boiled'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ...Array(6).fill(['move 2', 'move 1'])], 0),
    [{ nature: 'Calm', evs: { hp: 252, spd: 252 } }, { nature: 'Calm', evs: { hp: 252, spd: 252 } }], 8],
    // A dance that Dancer copied is not a move of the Oricorio, nor is it when its Choice Scarf stops it.
    [played('gen9doublesou', [
      [{ species: 'Volcarona', ability: 'Flame Body', nature: 'Modest', evs: { hp: 252, spa: 252 }, moves: ['Quiver Dance'] },
        { species: 'Mudsdale', ability: 'Stamina', moves: ['Iron Defense'] }],
      [{ species: 'Oricorio-Pom-Pom', ability: 'Dancer', item: 'Choice Scarf', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Taunt', 'Tailwind', 'Protect', 'Icy Wind'] },
        { species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1', 'move 2, move 1'], ['move 1, move 1', 'move 2, move 1']], 0),
    [{ nature: 'Modest', evs: { hp: 252, spa: 252 } }, { item: 'Choice Scarf', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Tailwind'] }], 4],
    // Nor is one that a Taunt kept it from, which it could never learn itself.
    [played('gen9doublesou', [
      [{ species: 'Whimsicott', ability: 'Prankster', nature: 'Timid', evs: { spe: 252 }, moves: ['Taunt', 'Protect'] },
        { species: 'Salamence', ability: 'Intimidate', nature: 'Jolly', evs: { spe: 252 }, moves: ['Dragon Dance'] }],
      [{ species: 'Oricorio-Pom-Pom', ability: 'Dancer', nature: 'Modest', evs: { spa: 252 }, moves: ['Air Cutter'] },
        { species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'] }],
    ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 1, move 1']], 0),
    [{ nature: 'Timid', evs: { spe: 252 } }, { nature: 'Modest', evs: { spa: 252 } }], 120],
    // The Z-Move of a Mew that transformed is one of the other's moves, but its own crystal.
    [played('gen9nationaldex', [
      [{ species: 'Mew', ability: 'Synchronize', item: 'Normalium Z', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Transform'] }],
      [{ species: 'Victini', ability: 'Victory Star', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Celebrate'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1 zmove', 'move 1']], 0),
    [{}, null], 6],
    // No spread of a Magneton makes a Hidden Power that goes by its Attack hit a Slaking as hard, but another type does.
    [played('gen3ou', [
      [{ species: 'Magneton', ability: 'Magnet Pull', item: 'Leftovers', nature: 'Modest', evs: { hp: 4, spa: 252, spe: 252 }, moves: ['Hidden Power Grass', 'Metal Sound'] }],
      [{ species: 'Slaking', ability: 'Truant', item: 'Leftovers', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Bulk Up', 'Slack Off'] }],
    ], ['move 2', 'move 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 2']], 0, '1,2,3,7'),
    [{ nature: 'Modest', evs: { hp: 4, spa: 252, spe: 252 }, moves: ['Hidden Power Rock', 'Metal Sound'] }, { nature: 'Adamant', evs: { hp: 252, atk: 252 } }], 100],
    // A Hidden Power of a type needs IVs of its own, which the guess leaves to Showdown and another Speed keeps.
    [played('gen3ou', [
      [{ species: 'Suicune', ability: 'Pressure', item: 'Leftovers', nature: 'Timid', evs: { hp: 4, spa: 252, spe: 252 }, moves: ['Ice Beam', 'Calm Mind'] }],
      [{ species: 'Celebi', ability: 'Natural Cure', item: 'Leftovers', nature: 'Timid', evs: { hp: 252, def: 4, spe: 252 }, moves: ['Hidden Power Fire', 'Calm Mind'] }],
    ], ['move 1', 'move 1'], [['move 1', 'move 1']], 0, '1,2,3,7'),
    [null, { moves: ['Hidden Power Fire', 'Calm Mind'], nature: 'Bold', evs: { hp: 252, def: 124, spa: 40, spd: 60, spe: 32 } }], 12],
    // A Maushold that outran the Glimmora after a Fake Out needs its Speed and what spared it the flinch.
    [played('gen9doublesou', [
      [{ species: 'Persian-Alola', ability: 'Technician', nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 }, moves: ['Fake Out'] },
        { species: 'Glimmora', ability: 'Corrosion', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Stealth Rock'] }],
      [{ species: 'Maushold', ability: 'Technician', item: 'Covert Cloak', nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 }, moves: ['Tidy Up'] },
        { species: 'Mudsdale', ability: 'Stamina', moves: ['Iron Defense'] }],
    ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0),
    [null, { item: 'Safety Goggles', nature: 'Adamant', evs: { hp: 252, atk: 252 } }], 60],
    // Nothing says why a sandstorm leaves a Blissey alone, but Showdown knows what makes it.
    [played('gen9ou', [
      [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Stealth Rock'] }],
      [{ species: 'Blissey', ability: 'Natural Cure', item: 'Safety Goggles', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0),
    [null, { item: 'Heavy-Duty Boots' }], 5],
    // Without the Rain Dish that the Blastoise was guessed to have, its Leftovers still come too early.
    [played('gen9ou', [
      [{ species: 'Scizor', ability: 'Technician', item: 'Leftovers', nature: 'Adamant', evs: { atk: 252, spe: 252 }, moves: ['Substitute', 'Protect'] }],
      [{ species: 'Blastoise', ability: 'Torrent', item: 'Leftovers', nature: 'Timid', evs: { hp: 252, spa: 252 }, moves: ['Substitute', 'Protect', 'Rain Dance'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 2'], ['move 2', 'move 3'], ['move 2', 'move 1']], 0),
    [null, { ability: 'Rain Dish', nature: 'Timid', evs: { spa: 252, spe: 252 } }], 12],
    // With a Choice Band the Tyranitar would have told of its Focus Punch again. Without one it was trained for more Attack, and slower.
    [played('gen3ou', [
      [{ species: 'Swampert', ability: 'Torrent', item: 'Leftovers', nature: 'Modest', evs: { spa: 252, spe: 252 }, moves: ['Toxic', 'Hydro Pump'] }],
      [{ species: 'Tyranitar', ability: 'Sand Stream', item: 'Leftovers', nature: 'Adamant', evs: { atk: 252 }, moves: ['Focus Punch', 'Rock Slide'] },
        { species: 'Skarmory', ability: 'Keen Eye', item: 'Leftovers', evs: { hp: 252 }, moves: ['Spikes'] }],
    ], ['move 1', 'move 1'], [['move 2', 'move 2'], ['', 'switch 2'], ['move 1', 'move 1']], 0),
    [null, { item: 'Choice Band', nature: 'Jolly', evs: { spe: 252 } }], 80],
    // An Iron Thorns whose best stat is its Speed was bred with low Attack and Defense.
    [played('gen9ou', [
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
      [{ species: 'Iron Thorns', ability: 'Quark Drive', item: 'Booster Energy', nature: 'Timid', evs: { hp: 4, spa: 252, spe: 252 }, ivs: { atk: 0, def: 0 }, moves: ['Stealth Rock'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0),
    [null, {}], 8],
    // The slower species Mega Evolved first, which neither of them alone makes up for.
    [played('gen9championsdoublesou', [
      [{ species: 'Salamence', ability: 'Intimidate', item: 'Salamencite', nature: 'Modest', evs: { hp: 32, spa: 32 }, moves: ['Protect'] }, ...others],
      [{ species: 'Tatsugiri', ability: 'Commander', item: 'Tatsugirinite', nature: 'Modest', evs: { spa: 32, spe: 32 }, moves: ['Protect'] }, ...others],
    ], ['team 123456', 'team 123456'], [['move 1 mega, move 1', 'move 1 mega, move 1']], 0),
    [{}, {}], 6],
    // A Protect that a guessed Assault Vest refused says nothing of the Protects guessed for others.
    [played('gen9doublesou', [
      [{ species: 'Volcarona', ability: 'Flame Body', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Quiver Dance'] },
        { species: 'Amoonguss', ability: 'Regenerator', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Protect', 'Spore'] }],
      [{ species: 'Incineroar', ability: 'Intimidate', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Throat Chop', 'Protect'] },
        { species: 'Kingambit', ability: 'Defiant', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Swords Dance'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 2, move 1'], ['move 1, move 2 1', 'move 2, move 1']], 0),
    [{}, { item: 'Assault Vest', nature: 'Careful' }], 5],
    // An Iron Valiant whose best stat is its Speed was still slower than a Tyrantrum: with a Choice Scarf.
    [played('gen9nationaldex', [
      [{ species: 'Iron Valiant', ability: 'Quark Drive', nature: 'Modest', evs: { hp: 252, spe: 252 }, moves: ['Calm Mind'] },
        { species: 'Tapu Koko', ability: 'Electric Surge', moves: ['Calm Mind'] }],
      [{ species: 'Tyrantrum', ability: 'Rock Head', item: 'Choice Scarf', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Stealth Rock'] }],
    ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 1'], ['switch 2', 'move 1']], 0),
    [{ nature: 'Modest' }, {}], 20],
    // Without the Choice Scarf that Showdown refuses, a Ninetales is faster than a Lilligant with
    // Hustle, which then needs less Attack for its hit than one with Chlorophyll.
    [played('gen9ou', [
      [{ species: 'Lilligant-Hisui', ability: 'Hustle', nature: 'Brave', evs: { hp: 252, spd: 252 }, moves: ['Axe Kick', 'Synthesis'] }],
      [{ species: 'Ninetales', ability: 'Drought', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Calm Mind', 'Will-O-Wisp'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 2'], ['move 2', 'move 1']], 0, '7,2,3,4'),
    [{ ability: 'Chlorophyll', nature: 'Brave' }, { item: 'Choice Scarf', nature: 'Timid' }], 200],
    // A Chilly Reception is told of before it is used, which is when its user's turn to move came.
    [played('gen9ou', [
      [{ species: 'Slowking-Galar', ability: 'Regenerator', nature: 'Sassy', evs: { hp: 252, spd: 252 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 0 }, moves: ['Chilly Reception'] },
        { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
      [{ species: 'Torkoal', ability: 'White Smoke', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Iron Defense'] }],
    ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 1']], 0),
    [{}, {}], 5],
    // What a Frisk finds is told of whoever holds it, but the Pokemon that looked is the one that came first.
    [played('gen9nationaldex', [
      [{ species: 'Banette', ability: 'Frisk', nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 }, moves: ['Protect'] }],
      [{ species: 'Landorus-Therian', ability: 'Intimidate', item: 'Leftovers', evs: { hp: 252, def: 252 }, moves: ['Protect'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0),
    [{ nature: 'Serious', evs: { hp: 252, atk: 252 } }, { nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 } }], 60],
    // The Iron Crown was ahead of a Quark Drive that raised the Speed of the Iron Treads, whose Attack a hit had shown before.
    // Slow enough for that, its Speed is still its best stat.
    [played('gen9ou', [
      [{ species: 'Iron Crown', ability: 'Quark Drive', item: 'Choice Scarf', nature: 'Timid', evs: { spa: 252, spd: 4, spe: 252 }, moves: ['Calm Mind'] }],
      [{ species: 'Iron Treads', ability: 'Quark Drive', item: 'Air Balloon', nature: 'Jolly', evs: { hp: 100, atk: 220, spe: 160 }, moves: ['Megahorn', 'Stealth Rock'] },
        { species: 'Pincurchin', ability: 'Electric Surge', moves: ['Spikes'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'switch 2'], ['move 1', 'move 2']], 0, '2,2,3,4'),
    [null, { nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 } }], 12],
    // Two hits of the Rillaboom come from a Choice Band, once a Download has shown that the Volcarona it hit is as bulky.
    [played('gen9championsou', [
      [{ species: 'Rillaboom', ability: 'Overgrow', item: 'Choice Band', nature: 'Jolly', evs: { hp: 2, atk: 32, spe: 32 }, moves: ['High Horsepower', 'U-turn'] },
        { species: 'Porygon-Z', ability: 'Download', evs: { hp: 32 }, moves: ['Recover'] }, ...others.slice(0, 4)],
      [{ species: 'Volcarona', ability: 'Swarm', item: 'Leftovers', nature: 'Bold', evs: { hp: 2, def: 32, spe: 32 }, moves: ['Sunny Day'] }, ...others],
    ], ['team 123456', 'team 123456'], [['move 1', 'move 1'], ['switch 3', 'move 1'], ['switch 3', 'move 1'], ['move 2', 'move 1'], ['switch 2', '']], 0), [{}, {}], 200],
    // Only a Choice Scarf has the Torkoal heal before the Rillaboom at the end of the turn. Its hit had been fitted with Choice Specs.
    [played('gen9ou', [
      [{ species: 'Torkoal', ability: 'White Smoke', item: 'Choice Scarf', nature: 'Timid', evs: { spa: 252, spd: 4, spe: 252 }, moves: ['Clear Smog'] }],
      [{ species: 'Rillaboom', ability: 'Grassy Surge', item: 'Miracle Seed', nature: 'Adamant', evs: { hp: 252, atk: 4 }, moves: ['Fake Out', 'Grassy Glide'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0),
    [{ item: 'Choice Specs', nature: 'Timid', evs: { hp: 4, spd: 252, spe: 252 } }, null], 40],
    // Two that turn out equally fast in the last turn threw for their order in the first one too, and every die since then moved.
    [played('gen3ou', [
      [{ species: 'Flygon', ability: 'Levitate', item: 'Leftovers', evs: { hp: 252, spd: 4 }, moves: ['Earthquake', 'Protect'] }, { species: 'Gengar', ability: 'Levitate', moves: ['Protect'] }],
      [{ species: 'Celebi', ability: 'Natural Cure', item: 'Leftovers', evs: { hp: 252, spd: 4 }, moves: ['Giga Drain', 'Protect'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
    ], ['move 1', 'move 1'], [['move 1', 'move 1'], ['switch 2', 'switch 2'], ['switch 2', 'switch 2'], ['move 2', 'move 2'], ['move 1', 'move 1']], 0, '533,2,3,4'),
    [{ item: 'Leftovers', nature: 'Serious', evs: { hp: 252, spd: 4, spe: 100 } }, null], 12],
    // A Primarina knocked out before it moved was not held to its Protect by a Choice item.
    [played('gen9ou', [
      [{ species: 'Zapdos', ability: 'Static', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Agility', 'Thunderbolt'] }],
      [{ species: 'Primarina', ability: 'Torrent', item: 'Pixie Plate', nature: 'Bold', evs: { hp: 252, spa: 252, spe: 4 }, moves: ['Moonblast', 'Protect'] },
        { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    ], ['team 1', 'team 12'], [['move 2', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'switch 2'], ['move 1', 'move 2'], ['move 2', 'move 1']], 0),
    [null, { item: 'Choice Specs', nature: 'Bold', evs: { hp: 252, def: 252, spe: 4 } }], 20],
  ]) {
    const sets = readOff(game).map((team, s) => wrong[s] ? team : game.sets[s]);
    for (const [s, patch] of wrong.entries()) if (patch) Object.assign(sets[s].at(patch.ability === 'Magnet Pull' ? -1 : 0), patch);
    const { built, work } = await searchReplay({ ...game, sets, known: wrong.map(patch => !patch), ...alone && { maxTrials: most } });
    assert(built.report.complete && work.rebuilds <= most, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // An Instruct uses a move again at the place it was aimed at, whoever drew it to itself then (Rage Powder).
  {
    const bulky = { nature: 'Bold', evs: { hp: 252, def: 252 } };
    const game = played('gen9doublesou', [[{ species: 'Sinistcha', ability: 'Hospitality', ...bulky, moves: ['Rage Powder', 'Calm Mind'] }, { species: 'Blissey', ability: 'Natural Cure', ...bulky, moves: ['Calm Mind'] }],
      [{ species: 'Kingambit', ability: 'Defiant', moves: ['Iron Head'] }, { species: 'Oranguru', ability: 'Telepathy', moves: ['Instruct', 'Calm Mind'] }]], ['team 12', 'team 12'],
    [['move 1, move 1', 'move 1 2, move 2'], ['move 2, move 1', 'move 1 1, move 1 -1']], 0);
    assert.deepEqual(game.observed.filter(line => line.includes('|Iron Head|')).map(line => line.split('|')[4]), ['p1a: Sinistcha', 'p1b: Blissey', 'p1a: Sinistcha']);
    const { report } = await reconstruct({ formatid: game.formatid, observed: game.observed, channel: 0, playerNames: ['A', 'B'], packedTeams: game.sets.map(team => Teams.pack(team)), sampleSeed: 1, threads: 1 });
    assert(report.complete, JSON.stringify(report.diffs[0]));
  }
  {
    // The sleep of a Gen 3 Effect Spore does not name it: its chance and the status after it are thrown for all the same.
    const game = played('gen3ou', [[{ species: 'Gengar', ability: 'Levitate', nature: 'Modest', evs: { spa: 252 }, moves: ['Ice Punch'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
      [{ species: 'Breloom', ability: 'Effect Spore', evs: { hp: 4 }, moves: ['Protect', 'Growth'] }, { species: 'Magneton', ability: 'Sturdy', moves: ['Protect'] }]], ['move 1', 'move 2'], [], 0, '52,2,3,4');
    assert(game.observed.includes('|-status|p1a: Gengar|slp'));
    const { report } = await reconstruct({ formatid: game.formatid, observed: game.observed, channel: 0, playerNames: ['A', 'B'], packedTeams: game.sets.map(team => Teams.pack(team)), sampleSeed: 1, threads: 1, maxProbes: 48 });
    assert(report.complete, JSON.stringify(report.diffs[0]));
  }
  {
    // A hit that a Focus Sash had to hold off was that strong by itself. The dice of this
    // seed make a weaker one a critical hit, which nobody was told of.
    const bird = spa => [{ species: 'Pelipper', ability: 'Drizzle', nature: 'Bold', evs: { hp: 32, spa }, moves: ['Weather Ball', 'Tailwind'] }, ...others];
    const game = played('gen9championsdoublesou', [bird(32), [{ species: 'Flamigo', ability: 'Scrappy', item: 'Focus Sash', nature: 'Jolly', evs: { atk: 32, spe: 32 }, moves: ['Protect', 'Bulk Up'] }, ...others]],
      ['team 123456', 'team 123456'], [['move 2, move 1', 'move 1, move 1'], ['move 1 1, move 1', 'move 2, move 1']], 0);
    const weak = checkedTeam(game.formatid, bird(0).map(set => ({ nature: 'Serious', item: '', ...set })), 'p1');
    const built = await reconstruct({ formatid: game.formatid, observed: game.observed, channel: 0, playerNames: ['A', 'B'], packedTeams: [weak, game.sets[1]].map(team => Teams.pack(team)),
      sampleSeed: 23, threads: 1, maxProbes: 96, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 4, stopAtMismatch: true, fixedReadings: true });
    const [{ expected, actual }] = built.report.diffs;
    assert.deepEqual([expected, actual.split('|', 3).join('|')], ['|-enditem|p2a: Flamigo|Focus Sash', '|-damage|p2a: Flamigo']);
  }
  {
    // Who a Zoroark was shown as says who stood last, until it has Terastallized.
    const names = ['Skarmory', 'Zoroark', 'Dondozo', 'Garganacl'], sheet = { leads: 1, members: names.map(name => ({ name, illusion: name === 'Zoroark' })) };
    const lines = name => ['|switch|p2a: Skarmory|Skarmory, M|100/100', '|turn|1', `|switch|p2a: ${name}|${name}, M|100/100`, '|turn|2'];
    const tera = '|-terastallize|p2a: Zoroark|Ghost', fits = (order, before, after) => partyMatchesDisguises(order,
      [...before, ...lines('Zoroark'), ...after], [...before, ...lines('Garganacl'), ...after], 'p2', sheet);
    const [right, wrong] = [names, ['Skarmory', 'Zoroark', 'Garganacl', 'Dondozo']];
    assert.deepEqual([fits(right, [], []), fits(wrong, [], []), fits(right, [], [tera]), fits(wrong, [], [tera]), fits(wrong, [tera], [])], [true, false, true, false, true]);
  }
  {
    // A Slowbro that no sound reaches after a Skill Swap says what the Kommo-o it swapped with had.
    const game = played('gen9doublesou', [
      [{ species: 'Primarina', ability: 'Torrent', nature: 'Quiet', ivs: { spe: 0 }, moves: ['Alluring Voice'] },
        { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
      [{ species: 'Kommo-o', ability: 'Overcoat', moves: ['Iron Defense'] },
        { species: 'Slowbro', ability: 'Regenerator', nature: 'Timid', evs: { spe: 252 }, moves: ['Skill Swap'] }],
    ], ['team 12', 'team 12'], [['move 1 2, move 1', 'move 1, move 1 -1']], 0);
    for (const ability of ['Soundproof', 'Overcoat']) {
      const lines = [...game.observed, `|-immune|p2b: Slowbro|[from] ability: ${ability}`];
      assert.equal(setsFromLog(lines, 'p2', game.formatid, { standIn: true, channel: 0 }).sets[0].ability, ability);
    }
  }
  {
    // The hits of a Beat Up also show where in a supplied team those never seen stood.
    const party = ['Dugtrio', 'Alakazam', 'Metagross', 'Chansey', 'Skarmory'];
    const game = played('gen3ou', [
      party.map((species, i) => ({ species, ability: ['Arena Trap', 'Synchronize', 'Clear Body', 'Natural Cure', 'Keen Eye'][i], moves: [i ? 'Protect' : 'Beat Up'] })),
      [{ species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] }],
    ], ['move 1', 'move 1'], [['move 1', 'move 1'], ['switch 3', 'move 1'], ['switch 5', 'move 1']], 0);
    const [lead, ...rest] = game.sets[0];
    const mine = alignedTeam({ formatid: game.formatid, lines: game.observed }, Teams.pack([lead, ...rest.reverse()]), 0);
    assert.deepEqual(Teams.unpack(mine).map(set => set.species), party);
    // Several can deal one of the hits, and only one order deals all of them: the last here is Articuno's.
    const called = { Charizard: 'Blaze', Skarmory: 'Keen Eye', Magneton: 'Magnet Pull', Slaking: 'Truant', Lickitung: 'Oblivious', Articuno: 'Pressure' }, six = Object.keys(called);
    const lines = ['|gen|3', '|tier|[Gen 3] OU', '|teamsize|p1|1', '|teamsize|p2|6', '|start', '|switch|p1a: Gengar|Gengar, F|100/100', '|switch|p2a: Charizard|Charizard, F|100/100', '|turn|1',
      '|move|p2a: Charizard|Beat Up|p1a: Gengar', ...[96, 92, 88, 80, 77, 72].map(hp => `|-damage|p1a: Gengar|${hp}/100`), '|-hitcount|p1a: Gengar|6'];
    for (const back of [[1, 5, 3, 2, 4], [4, 5, 2, 1, 3], [5, 4, 3, 2, 1]]) {
      const packed = Teams.pack([0, ...back].map(i => ({ name: six[i], species: six[i], ability: called[six[i]], item: '', moves: [i ? 'Protect' : 'Beat Up'], nature: 'Serious', evs: { hp: 4 } })));
      const last = Teams.unpack(alignedTeam({ formatid: 'gen3ou', lines }, packed, 1)).map(set => set.species);
      assert.deepEqual([last[3], ...[last[1], last[5]].sort()], ['Slaking', 'Articuno', 'Skarmory'], last.join());
    }
  }
  {
    // Whole percentages leave each hit of a Beat Up open, but what they come to together
    // says which places those never seen stood in: the simulator's damage, followed from hit to hit.
    const lines = ['|gen|3', '|tier|[Gen 3] OU', '|teamsize|p1|6', '|teamsize|p2|6', '|start',
      '|switch|p1a: Golduck|Golduck, M|100/100', '|switch|p2a: Blissey|Blissey, F|100/100', '|turn|1',
      '|switch|p2a: Dugtrio|Dugtrio, F|100/100', '|move|p1a: Golduck|Calm Mind|p1a: Golduck', '|turn|2',
      '|move|p2a: Dugtrio|Beat Up|p1a: Golduck', ...[98, 94, 91, 87, 87, 84].map(hp => `|-damage|p1a: Golduck|${hp}/100`),
      '|-hitcount|p1a: Golduck|6', '|switch|p2a: Aerodactyl|Aerodactyl, F|100/100'];
    const { sets, gaps } = setsFromLog(lines, 'p2', 'gen3ou');
    assert.deepEqual(sets.map(set => set.species), ['Blissey', 'Aerodactyl', 'Dugtrio']);
    assert.deepEqual(gaps.map(gap => gap.at), [2, 3, 5]);
    const explains = (nth, species) => gaps[nth].likely.has(Dex.mod('gen3').species.get(species).baseStats.atk);
    assert(['Zapdos', 'Swampert', 'Venomoth'].every((species, nth) => explains(nth, species)));
    assert(!explains(0, 'Tyranitar') && !explains(1, 'Venomoth') && !explains(2, 'Swampert'));
    // One that fainted by its own Explosion shows no damage, and deals no hit.
    const party = ['Weavile', 'Gengar', 'Blissey', 'Metagross'];
    assert(beatUpOff(party, [17, 11, 6, 18], ['|switch|p1a: Gengar|Gengar|100/100', '|switch|p2a: Suicune|Suicune|100/100',
      '|move|p1a: Gengar|Explosion|p2a: Suicune', '|faint|p1a: Gengar', '|switch|p1a: Weavile|Weavile|100/100',
      '|move|p1a: Weavile|Beat Up|p2a: Suicune', '|-damage|p2a: Suicune|83/100', '|-damage|p2a: Suicune|77/100', '|-damage|p2a: Suicune|59/100',
      '|-hitcount|p2a: Suicune|3'], 'p1') < 1);
    // A critical one is as strong as it is for that.
    const told = ['|gen|9', '|switch|p1a: Weavile|Weavile|100/100', '|switch|p2a: Suicune|Suicune|100/100', '|move|p1a: Weavile|Beat Up|p2a: Suicune',
      '|-damage|p2a: Suicune|83/100', '|-crit|p2a: Suicune', '|-damage|p2a: Suicune|67/100', '|-damage|p2a: Suicune|49/100'];
    assert(beatUpOff(['Weavile', 'Gengar', 'Metagross'], [17, 11, 18], told, 'p1') < 1 && beatUpOff(['Weavile', 'Metagross', 'Gengar'], [17, 18, 11], told, 'p1') > 9);
    // A Multiscale halves the first alone, and a knockout takes nothing from the hits before it.
    for (const [start, ...after] of [['100', '96/100', '90/100', '81/100'], ['30', '21/100', '15/100', '0 fnt']]) {
      const told = ['|gen|9', '|switch|p1a: Weavile|Weavile|100/100', `|switch|p2a: Dragonite|Dragonite|${start}/100`, '|move|p1a: Weavile|Beat Up|p2a: Dragonite', ...after.map(hp => `|-damage|p2a: Dragonite|${hp}`)];
      assert(beatUpOff(['Weavile', 'Gengar', 'Metagross'], [17, 11, 18], told, 'p1') < 6 && beatUpOff(['Weavile', 'Metagross', 'Gengar'], [17, 18, 11], told, 'p1') > 15, start);
    }
  }
  {
    // After an Agility, Mega Metagross still moves behind a Darkrai: that takes a
    // Choice Scarf, and little Speed on the other side as well.
    const game = played('gen9championsnationaldex', [
      [{ species: 'Metagross', ability: 'Clear Body', item: 'Metagrossite', evs: { hp: 32 }, moves: ['Agility', 'Meteor Mash'] }, ...bench],
      [{ species: 'Magearna', ability: 'Soul-Heart', item: 'Assault Vest', nature: 'Modest', evs: { hp: 32, spa: 32 }, moves: ['Volt Switch'] },
        { species: 'Darkrai', ability: 'Bad Dreams', item: 'Choice Scarf', nature: 'Timid', evs: { hp: 2, spa: 32, spe: 32 }, moves: ['Dark Pulse'] }, ...bench],
    ], ['team 12345', 'team 123456'], [['move 1', 'move 1'], ['', 'switch 2'], ['move 2 mega', 'move 1']], 0);
    const { built, work } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 100, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  {
    // A Sucker Punch hit, so the Ceruledge it knocked out had chosen an attack.
    const game = played('gen9ou', [
      [{ species: 'Samurott-Hisui', ability: 'Sharpness', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Ceaseless Edge', 'Sucker Punch'] }],
      [{ species: 'Ceruledge', ability: 'Weak Armor', item: 'Focus Sash', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Swords Dance', 'Bitter Blade'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
    const sets = readOff(game), [ghost] = sets[1], standIns = ['Helping Hand', 'Endure', 'Quick Guard'];
    sets[1] = [Object.defineProperty({ ...ghost, moves: ['Swords Dance', ...standIns] }, 'boxes', { value: { ...ghost.boxes, standIns } })];
    const { built, work } = await searchReplay({ ...game, sets, known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 12, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // A Sucker Punch failed, so the Weavile that paralysis then stopped had chosen no attack, and nothing that comes before one.
  {
    const game = played('gen9ou', [
      [{ species: 'Kingambit', ability: 'Defiant', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Swords Dance', 'Sucker Punch'] }, { species: 'Zapdos', ability: 'Static', moves: ['Thunder Wave'] }],
      [{ species: 'Weavile', ability: 'Pressure', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Fake Out', 'Fling', 'Poison Jab', 'Nasty Plot'] }],
    ], ['team 21', 'team 1'], [['move 1', 'move 3'], ['switch 2', 'move 3'], ['move 1', 'move 2'], ['move 2', 'move 4']], 0);
    assert(['|move|p1a: Kingambit|Sucker Punch||[still]', '|cant|p2a: Weavile|par'].every(line => game.observed.includes(line)), game.observed.join('\n'));
    const sets = readOff(game), [weavile] = sets[1], standIns = ['Helping Hand'];
    sets[1] = [Object.defineProperty({ ...weavile, moves: [...weavile.moves.slice(0, 3), ...standIns] }, 'boxes', { value: { ...weavile.boxes, standIns } })];
    const { built, work } = await searchReplay({ ...game, sets, known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 15, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // A line does not say which foe a Thunderclap failed on. The Iron Treads showed an attack, so it was the Gardevoir knocked out before its Trick Room.
  {
    const game = played('gen9doublesou', [
      [{ species: 'Raging Bolt', ability: 'Protosynthesis', nature: 'Modest', evs: { hp: 252, spa: 252 }, moves: ['Thunderclap', 'Calm Mind'] },
        { species: 'Excadrill', ability: 'Mold Breaker', nature: 'Adamant', evs: { atk: 252, spe: 4 }, moves: ['Iron Head'] }],
      [{ species: 'Iron Treads', ability: 'Quark Drive', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Rapid Spin'] },
        { species: 'Gardevoir', ability: 'Synchronize', nature: 'Quiet', evs: { spa: 252 }, moves: ['Dazzling Gleam', 'Trick Room'] }],
    ], ['team 12', 'team 12'], [['move 1 2, move 1 2', 'move 1 1, move 2']], 0);
    assert(game.observed.includes('|move|p1a: Raging Bolt|Thunderclap||[still]'), game.observed.join('\n'));
    const sets = readOff(game), [treads, gardevoir] = sets[1], standIns = ['Moonblast', 'Psychic'];
    for (const set of sets.flat()) set.item = 'Covert Cloak';
    gardevoir.ability = 'Synchronize';
    sets[1] = [treads, Object.defineProperty({ ...gardevoir, moves: standIns }, 'boxes', { value: { ...gardevoir.boxes, standIns } })];
    const { built, work } = await searchReplay({ ...game, sets, known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 15, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // An IV that makes the Porygon2 slower does not make its Hidden Power any weaker: nobody gives that away.
  {
    const game = played('gen3ou', [
      [{ species: 'Porygon2', ability: 'Trace', nature: 'Quiet', evs: { hp: 252, spa: 252 }, moves: ['Hidden Power Grass', 'Ice Beam'] }],
      [{ species: 'Swampert', ability: 'Torrent', nature: 'Relaxed', evs: { hp: 252, spd: 252 }, moves: ['Curse'] }],
    ], ['move 1', 'move 1'], [['move 2', 'move 1'], ['move 1', 'move 1'], ['move 2', 'move 1']], 0);
    const sets = readOff(game);
    Object.assign(sets[0][0], { nature: 'Modest', evs: { hp: 252, spa: 252 } });
    Object.assign(sets[1][0], { nature: 'Relaxed', evs: { hp: 252 } });
    const { built } = await searchReplay({ ...game, sets, known: [false, false] });
    const [{ ivs }] = Teams.unpack(JSON.parse(built.inputLog.find(line => line.startsWith('>player p1 ')).slice(11)).team);
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert.deepEqual(Dex.mod('gen3').getHiddenPower(ivs), { type: 'Grass', power: 70 }, JSON.stringify(ivs));
  }
  // A hit held at 1 HP by the only ability its target can have was too strong, though the
  // replay never shows a Sturdy. Its user is known, so the target is bulkier.
  {
    const game = played('gen9ou', [
      [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Calm Mind'] },
        { species: 'Ogerpon-Cornerstone', ability: 'Sturdy', item: 'Cornerstone Mask', nature: 'Bold', evs: { def: 252, hp: 4 }, moves: ['Swords Dance'] }],
      [{ species: 'Heracross', ability: 'Guts', evs: { hp: 252 }, moves: ['Close Combat'] }],
    ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 1']], 0);
    const { built, work } = await searchReplay({ ...game, sets: [readOff(game)[0], game.sets[1]], known: [false, true] });
    assert(built.report.complete && work.rebuilds <= 80, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // A move nothing showed: the priority attack an Upper Hand stopped, and the Protect
  // of one that hit itself in confusion before anyone had moved.
  for (const [game, s, seen, standIns, shown, most, other] of [
    [played('gen9ou', [
      [{ species: 'Hitmontop', ability: 'Technician', nature: 'Jolly', evs: { spe: 252 }, moves: ['Upper Hand'] }],
      [{ species: 'Dragonite', ability: 'Multiscale', moves: ['Roost', 'Extreme Speed'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 2']], 0), 1, ['Roost'], ['Helping Hand', 'Dragon Claw', 'Haze'], '|cant|p2a: Dragonite|flinch', 20],
    [played('gen9nationaldex', [
      [{ species: 'Slowbro', ability: 'Oblivious', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind', 'Protect'] }],
      [{ species: 'Crobat', ability: 'Inner Focus', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Confuse Ray', 'Nasty Plot'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 1', 'move 2']], 0, '4,2,3,4'),
    0, ['Calm Mind'], ['Psychic', 'Ice Beam', 'Surf'], '|-damage|p1a: Slowbro|96/100|[from] confusion', 80],
    // In doubles, the first choice guessed for one knocked out before it acted is one of many.
    [played('gen9doublesou', [
      [{ species: 'Flamigo', ability: 'Costar', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Upper Hand', 'Protect'] },
        { species: 'Garchomp', ability: 'Rough Skin', moves: ['Swords Dance'] }],
      [{ species: 'Weavile', ability: 'Pressure', nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 }, moves: ['Protect', 'Ice Shard'] },
        { species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'] }],
    ], ['team 12', 'team 12'], [['move 2, move 1', 'move 1, move 1'], ['move 1 1, move 1', 'move 2 1, move 1']], 0), 1, ['Protect'], ['Swords Dance', 'Knock Off', 'Ice Shard'], '|-damage|p2a: Weavile|0 fnt', 8],
    // What an ability tells of its foes' moves as it comes in, or does not.
    ...[[['Light Screen', 'Hex'], ['Thunder Wave', 'Dragon Dance', 'Will-O-Wisp'], '|-ability|p1a: Hatterene|Anticipation'],
      [['Light Screen', 'Thunder'], ['Thunder Wave', 'Hex', 'Shadow Ball'], '|turn|1']].map(([moves, standIns, shown]) => [played('gen9ou', [
      [{ species: 'Hatterene', ability: 'Anticipation', moves: ['Calm Mind'] }], [{ species: 'Dragapult', ability: 'Infiltrator', moves }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0), 1, ['Light Screen'], standIns, shown, 4]),
    [played('gen9nationaldex', [
      [{ species: 'Jynx', ability: 'Forewarn', moves: ['Calm Mind'] }], [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect', 'Earthquake'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0), 1, ['Protect'], ['Fire Blast', 'Stone Edge', 'Swords Dance'], '|-activate|p1a: Jynx|ability: Forewarn|Earthquake', 6],
    // It names the strongest of them all, so a stronger one was only a guess.
    [played('gen9nationaldex', [
      [{ species: 'Jynx', ability: 'Forewarn', moves: ['Calm Mind'] }], [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Earthquake', 'Protect'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0), 1, ['Earthquake'], ['Draco Meteor', 'Stone Edge', 'Swords Dance'], '|-activate|p1a: Jynx|ability: Forewarn|Earthquake', 30],
    // One without Iron Barbs would have told of a move that is only a guess.
    [played('gen9nationaldex', [
      [{ species: 'Ferrothorn', ability: 'Anticipation', nature: 'Relaxed', evs: { hp: 252, def: 252 }, moves: ['Leech Seed'] }],
      [{ species: 'Iron Thorns', ability: 'Quark Drive', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Ice Punch'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0), 1, ['Ice Punch'], ['Fire Punch', 'Low Kick', 'Stone Edge'], '|-damage|p1a: Ferrothorn', 86, { ability: 'Iron Barbs' }],
  ]) {
    assert(game.observed.some(line => line.startsWith(shown)), game.observed.join('\n'));
    const [guess, ...rest] = readOff(game)[s], team = [Object.defineProperty({ ...guess, moves: [...seen, ...standIns] }, 'boxes', { value: { ...guess.boxes, standIns } }), ...rest];
    const sets = game.sets.with(s, team);
    if (other) sets[1 - s] = [Object.assign(readOff(game)[1 - s][0], other)];
    const { built, work } = await searchReplay({ ...game, sets, known: [s !== 0 && !other, s !== 1 && !other] });
    assert(built.report.complete && work.rebuilds <= most, `${shown} ${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // An older log states every maximum, which the IVs of a typed move have to leave as it is. Where the usual
  // ones for its type take a point off the highest HP there is, others give the same type.
  for (const [spread, max] of [
    [{ evs: { hp: 44, spe: 252 }, ivs: { hp: 30, atk: 30, def: 30, spa: 30, spd: 30, spe: 31 } }, '341/341'],
    [{ evs: { hp: 252, atk: 252 }, ivs: { hp: 31, atk: 30, def: 31, spa: 30, spd: 30, spe: 30 } }, '394/394'],
  ]) {
    const game = played('gen3ou', [
      [{ species: 'Salamence', ability: 'Intimidate', nature: 'Jolly', ...spread, moves: ['Hidden Power Flying'] }],
      [{ species: 'Skarmory', ability: 'Keen Eye', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Spikes'] }],
    ], ['move 1', 'move 1'], [['move 1', 'move 1']], -1);
    assert(game.observed.some(line => line.endsWith(`|${max}`)));
    const { built, work } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 120, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // The type of a Hidden Power can take an even IV: 0 is one then, and 31 is not. The fastest
  // such a set gets is one point slower.
  {
    const magneton = { species: 'Magneton', ability: 'Magnet Pull', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Hidden Power Fire', 'Thunderbolt'],
      ivs: { hp: 31, atk: 30, def: 31, spa: 30, spd: 31, spe: 30 } };
    const ivs = legalIvs(TeamValidator.get('gen3ou'), magneton, 'spe', 31);
    assert.deepEqual([ivs[0], ivs.at(-1), ivs.length], [0, 30, 16]);
  }
  // How well a Hidden Power did on two that it hit leaves one type, and that is the guess.
  {
    const game = played('gen9nationaldex', [
      [{ species: 'Roserade', ability: 'Natural Cure', nature: 'Modest', evs: { spa: 252, spe: 252 }, moves: ['Hidden Power Psychic'] }],
      [{ species: 'Metagross', ability: 'Clear Body', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Protect'] },
        { species: 'Toxapex', ability: 'Merciless', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Protect'] }],
    ], ['team 1', 'team 12'], [['move 1', 'switch 2'], ['move 1', 'switch 2']], 0);
    assert(['-supereffective', '-resisted'].every(kind => game.observed.some(line => line.startsWith(`|${kind}|`))));
    const sets = readOff(game);
    assert.equal(sets[0][0].moves[0], 'Hidden Power Psychic');
    sets[0][0].moves[0] = 'Hidden Power Grass';
    const { built, work } = await searchReplay({ ...game, sets, known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 140, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // A Sticky Barb goes to an empty-handed attacker without a line, so the Trick that brings it
  // back with nothing in return does not say that its first holder never had an item.
  {
    const game = played('gen9ou', [
      [{ species: 'Lycanroc-Dusk', ability: 'Tough Claws', item: 'Air Balloon', moves: ['Accelerock'] }],
      [{ species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Swift', 'Healing Wish'] },
        { species: 'Uxie', ability: 'Levitate', item: 'Sticky Barb', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Trick'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['', 'switch 2'], ['move 1', 'move 1']], 0);
    assert(game.observed.some(line => line.startsWith('|-enditem|p1a: Lycanroc|Sticky Barb|[silent]')));
    const sets = readOff(game), uxie = sets[1].find(set => set.species === 'Uxie');
    assert.deepEqual([uxie.item, uxie.boxes.item, uxie.boxes.assumedItems], ['Sticky Barb', 'assumed', ['Sticky Barb', '']]);
    const { built, work } = await searchReplay({ ...game, sets, known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 260, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // One that ended a turn unhurt had no such Barb, and nothing else either where one came to it later.
  for (const turns of [2, 1]) {
    const game = played('gen9ou', [
      [{ species: 'Vivillon', ability: 'Shield Dust', moves: ['Protect', 'Pounce'] }],
      [{ species: 'Alomomola', ability: 'Regenerator', item: 'Sticky Barb', nature: 'Relaxed', evs: { hp: 252, def: 252 }, moves: ['Wish'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']].slice(-turns), 0);
    assert(game.observed.some(line => /^\|-damage\|p1a: Vivillon\|.*\|\[from\] item: Sticky Barb$/.test(line)));
    const [[vivillon], [alomomola]] = readOff(game);
    assert.deepEqual([vivillon.item, alomomola.item === 'Sticky Barb', alomomola.boxes.item], turns > 1 ? ['', true, 'read'] : ['Sticky Barb', false, 'assumed']);
    if (turns < 2) continue;
    const { built, work } = await searchReplay({ ...game, sets: [[vivillon], [alomomola]], known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 140, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // And one that went back and came again is still the first one's when it touches another later.
  {
    const bulky = { nature: 'Relaxed', evs: { hp: 252, def: 252 } };
    const game = played('gen9ou', [
      [{ species: 'Vivillon', ability: 'Shield Dust', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Tailwind', 'Pounce'] }],
      [{ species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', ...bulky, moves: ['Wish', 'Knock Off'] }, { species: 'Vaporeon', ability: 'Water Absorb', ...bulky, moves: ['Wish'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 1'], ['move 2', 'switch 2']], 0);
    assert.equal(game.observed.filter(line => line.endsWith('|[from] item: Sticky Barb')).length, 3);
    const [[vivillon], theirs] = readOff(game), item = species => theirs.find(set => set.species === species);
    assert.deepEqual([vivillon.item, item('Clefable').item, item('Clefable').boxes.item, item('Vaporeon').boxes.item], ['', 'Sticky Barb', 'read', 'assumed']);
  }
  // One that touched two gave way to the Barb of the one known to hold it, and passes that one on.
  {
    const bulky = { nature: 'Relaxed', evs: { hp: 252, def: 252 } };
    const game = played('gen9ou', [
      [{ species: 'Vivillon', ability: 'Shield Dust', ...bulky, moves: ['Tailwind', 'Pounce'] }, { species: 'Hariyama', ability: 'Thick Fat', item: 'Air Balloon', ...bulky, moves: ['Knock Off', 'Drain Punch'] },
        { species: 'Alomomola', ability: 'Regenerator', item: 'Heavy-Duty Boots', ...bulky, moves: ['Wish'] }],
      [{ species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', ...bulky, moves: ['Wish'] }, { species: 'Vaporeon', ability: 'Water Absorb', item: 'Leftovers', ...bulky, moves: ['Tackle'] },
        { species: 'Blissey', ability: 'Natural Cure', item: 'Heavy-Duty Boots', ...bulky, moves: ['Soft-Boiled'] }],
    ], ['team 123', 'team 123'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'switch 2'], ['move 1', 'move 1'], ['switch 3', 'move 1'], ['switch 2', 'move 1'], ['switch 3', 'switch 3'], ['move 2', 'move 1'], ['move 2', 'switch 3']], 0);
    assert.deepEqual(game.observed.filter(line => line.endsWith('|[from] item: Sticky Barb')).map(line => line.split('|')[2]), ['p1a: Vivillon', 'p2a: Vaporeon', 'p1a: Hariyama']);
    const [, theirs] = readOff(game), item = species => theirs.find(set => set.species === species);
    assert.deepEqual([item('Clefable').item, item('Clefable').boxes.item, item('Vaporeon').item, item('Blissey').boxes.item], ['Sticky Barb', 'read', 'Leftovers', 'assumed']);
  }
  // What a Pokemon chose with the item it brought says which items that is not: no Assault Vest leaves
  // it a status move, and no Choice item a second move before it leaves.
  {
    const barred = (moves, choices) => readOff(played('gen9ou', [
      [{ species: 'Hatterene', ability: 'Magic Bounce', item: 'Leftovers', moves }, { species: 'Pawmot', ability: 'Iron Fist', moves: ['Protect'] }],
      [{ species: 'Clodsire', ability: 'Unaware', item: 'Leftovers', moves: ['Toxic', 'Recover'] }],
    ], ['team 12', 'team 1'], choices.map(choice => [choice, 'move 2']), 0))[0][0].boxes.barredItems;
    const choice = ['Choice Band', 'Choice Scarf', 'Choice Specs'];
    assert.deepEqual(barred(['Psychic', 'Calm Mind'], ['move 1', 'move 1']), undefined);
    assert.deepEqual(barred(['Psychic', 'Calm Mind'], ['move 2', 'move 2']), ['Assault Vest']);
    assert.deepEqual(barred(['Psychic', 'Mystical Fire'], ['move 1', 'move 2']).sort(), choice);
    assert.deepEqual(barred(['Psychic', 'Mystical Fire'], ['move 1', 'switch 2', 'switch 2', 'move 2']), undefined);
    // One that readies a Focus Punch chose it, also where it is knocked out before it can throw it.
    const charging = played('gen3ou', [
      [{ species: 'Heracross', ability: 'Swarm', item: 'Leftovers', evs: { hp: 4 }, moves: ['Rock Slide', 'Focus Punch'] }],
      [{ species: 'Skarmory', ability: 'Keen Eye', item: 'Leftovers', nature: 'Adamant', evs: { atk: 252 }, moves: ['Protect', 'Drill Peck'] }],
    ], ['move 1', 'move 1'], [['move 2', 'move 2']], 0);
    assert(charging.observed.includes('|faint|p1a: Heracross') && !charging.observed.some(line => line.startsWith('|move|p1a: Heracross|Focus Punch')));
    assert.deepEqual(readOff(charging)[0][0].boxes.barredItems?.sort(), choice);
    // What comes back with a Trick is another one's.
    assert.deepEqual(barred(['Trick', 'Mystical Fire'], ['move 1', 'move 2']), undefined);
    // Neither is it one that would have spared it what a sandstorm or the rocks on its side did to it.
    const hurt = (theirs, choices, item = 'Expert Belt') => readOff(played('gen9ou', [
      [{ species: 'Hatterene', ability: 'Anticipation', item, moves: ['Psychic'] }, { species: 'Pawmot', ability: 'Iron Fist', item: 'Expert Belt', moves: ['Protect'] }],
      [{ species: 'Garganacl', ability: 'Purifying Salt', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: theirs }],
    ], ['team 12', 'team 1'], choices.map(choice => [choice, 'move 1']), 0))[0].map(set => set.boxes.barredItems);
    assert.deepEqual(hurt(['Sandstorm'], ['move 1']), [['Safety Goggles'], undefined]);
    assert.deepEqual(hurt(['Stealth Rock'], ['move 1', 'switch 2', 'switch 2']), [['Heavy-Duty Boots'], ['Heavy-Duty Boots']]);
    assert.deepEqual(hurt(['Stealth Rock'], ['move 1', 'switch 2', 'switch 2'], 'Heavy-Duty Boots'), [undefined, ['Heavy-Duty Boots']]);
    // The same in a format whose own team list a spectator can't see.
    const game = played('gen9championsvgc2026regmd', [
      [{ species: 'Gengar', ability: 'Cursed Body', item: 'Leftovers', moves: ['Shadow Ball', 'Sludge Bomb'] }, ...bench],
      [{ species: 'Slowbro', ability: 'Oblivious', item: 'Leftovers', moves: ['Slack Off'] }, ...bench],
    ].map(team => [...team, { species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect'] }].map(set => ({ evs: { hp: 32 }, ...set }))), ['team 1234', 'team 1234'],
    [1, 2].map(n => [`move ${n} 1, move 1`, 'move 1, move 1']), 0);
    assert.deepEqual(readOff(game)[0].find(set => set.species === 'Gengar').boxes.barredItems?.sort(), choice);
  }
  // A screen or a weather that lasts longer than it does by itself says what its user held when it began.
  {
    const hatterene = item => ({ species: 'Hatterene', ability: 'Magic Bounce', item, moves: ['Light Screen', 'Calm Mind'] });
    const held = (first, second, choices) => readOff(played('gen9ou', [first, second], ['team 12', 'team 12'].map((team, i) => team.slice(0, 5 + [first, second][i].length)), choices, 0))
      .map(sets => sets.map(set => set.boxes.item === 'read' && set.item));
    const bulky = { species: 'Clodsire', ability: 'Unaware', moves: ['Recover'] }, calm = n => Array(n).fill(['move 2', 'move 1']);
    assert.deepEqual(['Light Clay', ''].map(item => held([hatterene(item)], [bulky], [['move 1', 'move 1'], ...calm(8)])[0]), [['Light Clay'], [false]]);
    const toad = item => ({ species: 'Politoed', ability: 'Drizzle', item, moves: ['Protect', 'Haze'] });
    assert.deepEqual(['Damp Rock', ''].map(item => held([toad(item)], [bulky], calm(8))[0]), [['Damp Rock'], [false]]);
    // Those that changed sides are still their users' own.
    const ace = { species: 'Cinderace', ability: 'Blaze', moves: ['Court Change', 'Bulk Up'] };
    assert.deepEqual(held([hatterene(''), ace], [hatterene('Light Clay')], [['move 1', 'move 2'], ['switch 2', 'move 1'], ['move 1', 'move 2'], ...Array(7).fill(['move 2', 'move 2'])]), [[false, false], ['Light Clay']]);
  }
  // A replay can be saved before its battle is over: at the start of a turn, or where one is to be replaced. Others can have left since.
  {
    const game = played('gen9ou', [
      [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Adamant', evs: { atk: 252, spe: 252 }, moves: ['Earthquake', 'Swords Dance'] }],
      [{ species: 'Pawmot', ability: 'Iron Fist', evs: { spa: 4 }, moves: ['Bulk Up'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    ], ['team 1', 'team 12'], [['move 2', 'move 1'], ['move 1', 'move 1']], 0);
    const ends = [game.observed.indexOf('|turn|2') + 1, game.observed.length];
    assert(game.observed.at(-1) !== '|turn|3' && game.observed.includes('|faint|p2a: Pawmot'), game.observed.slice(-4).join('\n'));
    for (const end of ends) {
      const built = await reconstruct({ ...game, observed: [...game.observed.slice(0, end), '|l|C', ''], packedTeams: game.sets.map(team => Teams.pack(team)) });
      assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    }
  }
  // A trap that takes more or holds longer than it does by itself says what the one that set it held.
  {
    const toxapex = item => ({ species: 'Toxapex', ability: 'Regenerator', item, moves: ['Infestation', 'Recover'] }), blissey = { species: 'Blissey', ability: 'Natural Cure', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Protect', 'Stealth Rock'] };
    for (const channel of [0, -1]) for (const item of ['Binding Band', 'Grip Claw', '']) for (const seed of ['1,2,3,4', '5,2,3,4']) {
      const game = played('gen9nationaldex', [[toxapex(item)], [blissey]], ['team 1', 'team 1'], [['move 1', 'move 2'], ...Array(6).fill(['move 2', 'move 2'])], channel, seed);
      assert(game.observed.some(line => line.endsWith('[partiallytrapped]')));
      const [[{ item: read, boxes }]] = readOff(game);
      assert.equal(boxes.item === 'read' ? read : '', item);
    }
  }
  // One that a partial trap holds can only leave with an item for that.
  {
    const bulky = { nature: 'Calm', evs: { hp: 252, spd: 252 } };
    const game = played('gen9ou', [
      [{ species: 'Toxapex', ability: 'Merciless', ...bulky, moves: ['Infestation'] }],
      [{ species: 'Clodsire', ability: 'Unaware', item: 'Shed Shell', ...bulky, moves: ['Recover'] }, { species: 'Dondozo', ability: 'Unaware', ...bulky, moves: ['Rest'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2']], 0);
    const { built, work } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 60, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // Roots and a Leech Seed that give more than their share are the item's work, which also
  // makes more of what was cut to a whole number: few maxima print every line.
  {
    const game = played('gen9championsnationaldex', [
      [{ species: 'Pelipper', ability: 'Drizzle', nature: 'Modest', evs: { hp: 32, spa: 32 }, moves: ['Air Cutter', 'Protect'] }],
      [{ species: 'Scovillain', ability: 'Chlorophyll', item: 'Big Root', nature: 'Calm', evs: { spd: 32, spe: 32 }, moves: ['Ingrain', 'Leech Seed'] }],
    ], ['team 1', 'team 1'], [['move 2', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 1']], 0);
    const { built, work } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 80, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // A move that draws its own damage takes a number the HP shown tells, whoever it hits.
  {
    const game = played('gen9nationaldex', [
      [{ species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Psywave'] }],
      [{ species: 'Gholdengo', ability: 'Good as Gold', nature: 'Timid', evs: { hp: 40, spa: 216, spe: 252 }, moves: ['Nasty Plot'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1']], 0);
    const { built, work } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 40, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // Two effects at the end of a turn come in the order of their holders' Speeds, and an
  // Immunity would have kept the poison off.
  {
    const game = played('gen9nationaldex', [
      [{ species: 'Zangoose', ability: 'Toxic Boost', item: 'Toxic Orb', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Protect'] }],
      [{ species: 'Blaziken', ability: 'Speed Boost', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Swords Dance'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0);
    const told = ['|-ability|p2a: Blaziken|Speed Boost|boost', '|-status|p1a: Zangoose|tox|[from] item: Toxic Orb'].map(line => game.observed.indexOf(line));
    assert(told[0] > 0 && told[0] < told[1], game.observed.join('\n'));
    const sets = readOff(game);
    assert.equal(sets[0][0].ability, 'Toxic Boost');
    const { built, work } = await searchReplay({ ...game, sets, known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 12, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // Neither a flinch nor a drop, on two that were hit: each has an item that spares it that,
  // and the hit on one was fitted with another.
  {
    const cloaked = (species, ability, moves) => ({ species, ability, item: 'Covert Cloak', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves });
    const game = played('gen9doublesou', [
      [{ species: 'Incineroar', ability: 'Blaze', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Fake Out'] },
        { species: 'Milotic', ability: 'Marvel Scale', nature: 'Modest', evs: { hp: 252, spa: 252 }, moves: ['Icy Wind'] }],
      [cloaked('Blastoise', 'Torrent', ['Iron Defense']), cloaked('Rillaboom', 'Overgrow', ['Drum Beating'])],
    ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1 2']], 0);
    assert(game.observed.some(line => line.startsWith('|move|p2a: Blastoise')) && !game.observed.some(line => /^\|-unboost\|p2/.test(line)), game.observed.join('\n'));
    const sets = readOff(game).map((team, s) => team.map((set, i) => {
      const { ability, nature, evs, moves } = game.sets[s][i];
      return Object.assign(set, { ability, nature, evs, moves });
    }));
    Object.assign(sets[1][1], { item: 'Assault Vest', evs: { ...sets[1][1].evs, def: 252, spd: 0 }, nature: 'Bold' });
    const { built, work } = await searchReplay({ ...game, sets, known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 260, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // A choice Showdown refuses for the item that put the hits or an order right before it: what
  // else does that is an ability with other Speeds (Slush Rush), or other spreads, and then the
  // guesses beside the moves it showed are in the way as well (Last Resort).
  const spare = { species: 'Pinsir', ability: 'Hyper Cutter', evs: { hp: 32 }, moves: ['Protect'] };
  for (const { formatid, teams, lead, choices, guess, maxTrials, most = maxTrials, probes = Infinity, seed } of [
    { formatid: 'gen9championsdoublesou', lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 2 2, move 1'], ['move 1, move 1', 'move 1 1, move 1']], most: 60,
      teams: [
        [{ species: 'Weavile', ability: 'Pressure', evs: { hp: 32, spd: 32, def: 2 }, moves: ['Swords Dance'] }, { species: 'Slowbro', ability: 'Oblivious', evs: { hp: 32, spd: 32, def: 2 }, moves: ['Calm Mind'] }, ...bench],
        [{ species: 'Beartic', ability: 'Slush Rush', evs: { hp: 2, atk: 32, spe: 32 }, moves: ['Aqua Jet', 'Icicle Crash'] }, { species: 'Ninetales-Alola', ability: 'Snow Warning', evs: { hp: 32, spd: 32, def: 2 }, moves: ['Nasty Plot'] }, ...bench],
      ],
      guess: ([, [beartic]]) => Object.assign(beartic, { ability: 'Swift Swim', item: 'Choice Scarf' }) },
    { formatid: 'gen9championsou', lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 2', 'move 1']], most: 60,
      teams: [
        [{ species: 'Kangaskhan', ability: 'Scrappy', nature: 'Adamant', evs: { hp: 2, atk: 32, spe: 32 }, moves: ['Fake Out', 'Last Resort'] }, spare, ...bench],
        [{ species: 'Slowbro', ability: 'Oblivious', nature: 'Bold', evs: { hp: 32, def: 32, spd: 2 }, moves: ['Calm Mind'] }, spare, ...bench],
      ],
      guess: ([[kangaskhan]]) => {
        Object.assign(kangaskhan, { item: 'Choice Band', nature: 'Jolly', evs: { ...kangaskhan.evs, atk: 0, hp: 32 }, moves: ['Fake Out', 'Last Resort', 'Sucker Punch', 'Crunch'] });
        kangaskhan.boxes.standIns = ['Sucker Punch', 'Crunch'];
      } },
    // A Silvally that used two moves in a row holds no Choice Scarf, but the Poltergeist that hit it says that it holds something.
    { formatid: 'gen9nationaldex', lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 1']], most: 60,
      teams: [
        [{ species: 'Golurk', ability: 'Iron Fist', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Poltergeist', 'Iron Defense'] }],
        [{ species: 'Silvally', ability: 'RKS System', item: 'Lum Berry', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Multi-Attack', 'Crunch'] }],
      ],
      guess: ([, [silvally]]) => Object.assign(silvally, { item: 'Choice Scarf' }) },
    // The Avalugg flinched from a hit of the Maushold, though the Blissey has moved since.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1 1, move 1', 'move 1, move 1']], most: 100, seed: '7,2,3,4',
      teams: [
        [{ species: 'Maushold', ability: 'Friend Guard', item: "King's Rock", moves: ['Population Bomb'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
        [{ species: 'Avalugg', ability: 'Sturdy', moves: ['Recover'] }, { species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }],
      ],
      guess: ([[maushold]]) => Object.assign(maushold, { item: 'Wide Lens' }) },
    // An Electric move that never came would have used up the Charge: the Bellibolt that flinched chose another.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 3, move 1', 'move 1 1, move 1'], ['move 1 1, move 1', 'move 2, move 1'], ['move 2 1, move 1', 'move 2, move 1'], ['move 3, move 1', 'move 2, move 1']], most: 10,
      teams: [
        [{ species: 'Bellibolt', ability: 'Electromorphosis', evs: { hp: 252, spa: 252 }, moves: ['Thunderbolt', 'Thunder', 'Muddy Water'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
        [{ species: 'Incineroar', ability: 'Blaze', evs: { hp: 252, atk: 252 }, moves: ['Fake Out', 'Bulk Up'] }, { species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }],
      ],
      guess: sets => { for (const set of sets.flat()) set.item = ''; } },
    // Through Gen 4 an Imprison fails where no foe knows a move of its user: the Misdreavus had one of the Jolteon's.
    { formatid: 'gen3ou', lead: ['move 1', 'move 1'], choices: [], most: 6,
      teams: [
        [{ species: 'Jolteon', ability: 'Volt Absorb', evs: { spe: 252 }, moves: ['Rain Dance', 'Agility'] }],
        [{ species: 'Misdreavus', ability: 'Levitate', evs: { hp: 252 }, moves: ['Imprison', 'Rain Dance'] }],
      ],
      guess: ([, [misdreavus]]) => { misdreavus.moves = ['Imprison']; } },
    // A Rough Skin would have hurt the Snorlax: the Druddigon has Sheer Force, for which its own hit is solved again.
    { formatid: 'gen9nationaldex', lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 1', 'move 2']], most: 400,
      teams: [
        [{ species: 'Druddigon', ability: 'Sheer Force', item: 'Leftovers', nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 }, moves: ['Fire Punch'] }],
        [{ species: 'Snorlax', ability: 'Immunity', item: 'Leftovers', evs: { def: 252 }, moves: ['Amnesia', 'Headbutt'] }],
      ],
      guess: ([[druddigon], [snorlax]]) => {
        for (const set of [druddigon, snorlax]) { Object.assign(set, { nature: '', evs: {} }); set.boxes.item = 'read'; }
        druddigon.ability = 'Rough Skin';
      } },
    // The Suicune that a sleeping Snorlax knocked out had been the faster one until then: it had chosen a Roar.
    { formatid: 'gen3ou', lead: ['move 1', 'move 1'], choices: [['move 2', 'move 2']], most: 12, seed: '1,2,3,4',
      teams: [
        [{ species: 'Suicune', ability: 'Pressure', nature: 'Timid', evs: { spe: 252 }, moves: ['Surf', 'Roar'] }],
        [{ species: 'Snorlax', ability: 'Thick Fat', nature: 'Adamant', evs: { atk: 252 }, moves: ['Rest', 'Sleep Talk', 'Self-Destruct'] }],
      ],
      guess: ([[suicune]]) => { suicune.moves = ['Surf', 'Calm Mind']; Object.assign(suicune.boxes, { standIns: ['Calm Mind'] }); } },
    // What a Throat Chop stopped without a name was a move that sounds.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1 1, move 1', 'move 1, move 1']], most: 300,
      teams: [
        [{ species: 'Incineroar', ability: 'Blaze', nature: 'Jolly', evs: { spe: 252 }, moves: ['Throat Chop'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
        [{ species: 'Farigiraf', ability: 'Sap Sipper', evs: { hp: 252, def: 252 }, moves: ['Hyper Voice'] }, { species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }],
      ],
      guess: ([, [farigiraf]]) => {
        farigiraf.moves = ['Psychic', 'Trick Room', 'Calm Mind', 'Protect'];
        Object.assign(farigiraf.boxes, { standIns: [...farigiraf.moves] });
      } },
    // The Croagunk is only slower than the Slowking beside it: what its Anticipation saw stays among the foes' moves.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1, move 1']], most: 12,
      teams: [
        [{ species: 'Ursaluna-Bloodmoon', ability: "Mind's Eye", moves: ['Calm Mind', 'Earth Power'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
        [{ species: 'Slowking-Galar', ability: 'Curious Medicine', evs: { spe: 252 }, moves: ['Nasty Plot'] }, { species: 'Croagunk', ability: 'Anticipation', evs: { hp: 252 }, moves: ['Nasty Plot'] }],
      ],
      guess: ([[ursaluna], team]) => {
        for (const set of team) Object.assign(set, { nature: '', evs: {} });
        Object.assign(ursaluna.boxes, { standIns: ['Earth Power'] });
      } },
    // Nobody can use a Gigaton Hammer twice in a row: the Tinkaton knows another move that comes no sooner than the Overheat.
    { formatid: 'gen9ou', lead: ['team 12', 'team 1'], choices: [['move 1', 'move 1'], ['move 2', 'move 2'], ['switch 2', ''], ['move 1', 'move 1']], most: 12,
      teams: [
        [{ species: 'Tinkaton', ability: 'Mold Breaker', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Gigaton Hammer', 'Ice Hammer'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
        [{ species: 'Charizard', ability: 'Blaze', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Protect', 'Overheat'] }],
      ],
      guess: ([[tinkaton]]) => {
        tinkaton.moves = ['Gigaton Hammer', 'Fake Out', 'Feint', 'Protect'];
        tinkaton.boxes.standIns = ['Fake Out', 'Feint', 'Protect'];
      } },
    // The King's Rock that made the Primarina flinch shows nothing while a guess has the Armarouge ahead of it.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1 2, move 1', 'move 1 2, move 1 2']], most: 40, seed: '13,2,3,4',
      teams: [
        [{ species: 'Weavile', ability: 'Pressure', item: "King's Rock", nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Triple Axel'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
        [{ species: 'Armarouge', ability: 'Flash Fire', nature: 'Quiet', evs: { hp: 252, spa: 252 }, moves: ['Psychic'] }, { species: 'Primarina', ability: 'Torrent', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Moonblast'] }],
      ],
      guess: ([[weavile], [armarouge, primarina]]) => {
        weavile.item = '';
        Object.assign(armarouge, { nature: '', evs: { spa: 252, spe: 252 } });
        Object.assign(primarina, { nature: '', evs: { hp: 252, spa: 252 } });
      } },
    // The Attack of the Raging Bolt was no less than its Special Attack, bred as low as its event allows, and of two equal stats the first is raised.
    { formatid: 'gen9ou', lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1']], most: 12,
      teams: [
        [{ species: 'Raging Bolt', ability: 'Protosynthesis', item: 'Life Orb', nature: 'Adamant', evs: { hp: 4, atk: 252, spe: 252 }, ivs: { spa: 20 }, moves: ['Outrage'] }],
        [{ species: 'Torkoal', ability: 'Drought', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Amnesia'] }],
      ],
      guess: ([[bolt]]) => Object.assign(bolt, { nature: '', evs: {}, ivs: {} }) },
    // Only a physical Tera Blast sets off a Weak Armor: the Typhlosion was trained for Attack, not for Special Attack.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1 1 terastallize, move 1', 'move 1, move 1']], most: 12,
      teams: [
        [{ species: 'Typhlosion', ability: 'Blaze', nature: 'Jolly', evs: { atk: 252, spe: 252 }, teraType: 'Water', moves: ['Tera Blast'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
        [{ species: 'Magcargo', ability: 'Weak Armor', item: 'Focus Sash', moves: ['Amnesia'] }, { species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }],
      ],
      guess: ([[typhlosion]]) => Object.assign(typhlosion, { nature: '', evs: {} }) },
    // Under an Assault Vest the guess left the Bellibolt that flinched nothing but the Electric move, which would have used up the Charge.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1 1, move 1']], most: 8,
      teams: [
        [{ species: 'Bellibolt', ability: 'Electromorphosis', item: 'Assault Vest', evs: { hp: 252, spa: 252 }, moves: ['Muddy Water'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
        [{ species: 'Incineroar', ability: 'Blaze', evs: { hp: 252, atk: 252 }, moves: ['Fake Out', 'Bulk Up'] }, { species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }],
      ],
      guess: (sets) => {
        const [[bellibolt]] = sets;
        for (const set of sets.flat()) set.item = '';
        Object.assign(bellibolt, { item: 'Assault Vest', moves: ['Slack Off', 'Thunderbolt', 'Soak'] });
        Object.assign(bellibolt.boxes, { item: 'read', standIns: [...bellibolt.moves] });
      } },
    // A Florges with Symbiosis would have handed the Pelipper its Sitrus Berry once the Focus Sash had gone.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1 1, move 1', 'move 1, move 1']], most: 10,
      teams: [
        [{ species: 'Zapdos', ability: 'Pressure', evs: { hp: 4, spa: 252, spe: 252 }, moves: ['Thunderbolt'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
        [{ species: 'Pelipper', ability: 'Keen Eye', item: 'Focus Sash', moves: ['Roost'] }, { species: 'Florges', ability: 'Flower Veil', item: 'Sitrus Berry', moves: ['Calm Mind'] }],
      ],
      guess: ([, [, florges]]) => Object.assign(florges, { ability: 'Symbiosis' }) },
    // An Inner Focus would have stopped the Intimidate, and without it the Oranguru that a Fake Out did not make flinch holds a Covert Cloak.
    { formatid: 'gen9ou', lead: ['team 12', 'team 12'], choices: [['switch 2', 'switch 2'], ['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'switch 2'], ['move 1', 'move 2']], most: 60,
      teams: [
        [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }, { species: 'Oranguru', ability: 'Telepathy', item: 'Covert Cloak', evs: { hp: 252 }, moves: ['Calm Mind'] }],
        [{ species: 'Dragapult', ability: 'Clear Body', evs: { spe: 252 }, moves: ['Dragon Dance'] }, { species: 'Incineroar', ability: 'Intimidate', evs: { hp: 252 }, moves: ['Fake Out', 'Bulk Up'] }],
      ],
      guess: ([[, oranguru]]) => Object.assign(oranguru, { ability: 'Inner Focus', item: '' }) },
    // Only the size of the hit tells that the Maushold beside the Slowbro shielded it.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 123'], choices: ['move 1', 'switch 3', 'move 1', 'switch 3', 'move 1'].map(beside => ['move 1 2, move 1', `${beside}, move 1`]), most: 4,
      teams: [
        [{ species: 'Glimmora', ability: 'Corrosion', evs: { hp: 252, spa: 252 }, moves: ['Power Gem'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
        [{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }, { species: 'Slowbro', ability: 'Oblivious', moves: ['Slack Off'] }, { species: 'Maushold', ability: 'Friend Guard', moves: ['Protect'] }],
      ],
      guess: ([[glimmora], [, slowbro, maushold]]) => {
        for (const [set, evs] of [[glimmora, { hp: 252, spa: 252 }], [slowbro, { hp: 252 }]]) Object.assign(set, { item: '', nature: 'Serious', evs });
        maushold.ability = 'Technician';
      } },
    // Asleep before it acted, the Comfey had chosen no healing move, which would have come first, and was slower than two others.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1 1, move 1']], most: 30,
      teams: [
        [{ species: 'Comfey', ability: 'Triage', evs: { hp: 252, spa: 252 }, moves: ['Calm Mind'] }, { species: 'Kommo-o', ability: 'Bulletproof', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Iron Defense'] }],
        [{ species: 'Breloom', ability: 'Technician', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Spore'] }, { species: 'Pelipper', ability: 'Rain Dish', moves: ['Roost'] }],
      ],
      guess: ([[comfey]]) => {
        Object.assign(comfey, { nature: 'Timid', evs: { hp: 4, spa: 252, spe: 252 }, moves: ['Draining Kiss', 'Floral Healing', 'Giga Drain', 'Acrobatics'] });
        comfey.boxes.standIns = [...comfey.moves];
      } },
    // Two moves in one stay: no Choice Scarf put the Hydreigon ahead of the Excadrill, which has no Sand Rush.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 2, move 2']], most: 10,
      teams: [
        [{ species: 'Excadrill', ability: 'Sand Force', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Swords Dance'] }, { species: 'Tyranitar', ability: 'Sand Stream', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Dragon Dance'] }],
        [{ species: 'Greninja', ability: 'Torrent', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Spikes', 'Substitute'] }, { species: 'Hydreigon', ability: 'Levitate', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Nasty Plot', 'Work Up'] }],
      ],
      guess: ([[excadrill]]) => { excadrill.ability = 'Sand Rush'; } },
    // The Great Tusk was shown to have its Speed for its best stat, so a Garchomp faster than that is slower than no Breloom without a scarf.
    { formatid: 'gen9ou', lead: ['team 1', 'team 12'], choices: [['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'switch 2'], ['move 1', 'switch 2'], ['move 1', 'move 1']], most: 20,
      teams: [
        [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { hp: 4, spe: 252 }, moves: ['Swords Dance'] }],
        [{ species: 'Breloom', ability: 'Technician', item: 'Choice Scarf', nature: 'Jolly', evs: { hp: 4, spe: 252 }, moves: ['Bulk Up'] },
          { species: 'Great Tusk', ability: 'Protosynthesis', item: 'Booster Energy', nature: 'Jolly', evs: { hp: 4, spe: 252 }, moves: ['Bulk Up'] }],
      ],
      guess: ([[garchomp], [breloom]]) => { garchomp.item = breloom.item = ''; } },
    // Nothing the Sinistcha holds spares it the first drop and not the second: beside it stood a Flower Veil.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 123'], choices: [['move 1 1, move 1', 'move 1, move 1'], ['move 1 1, move 1', 'move 1, switch 3']], most: 25,
      teams: [
        [{ species: 'Forretress', ability: 'Sturdy', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Lunge'] }, { species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] }],
        [{ species: 'Sinistcha', ability: 'Hospitality', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] }, { species: 'Comfey', ability: 'Flower Veil', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Calm Mind'] },
          { species: 'Clodsire', ability: 'Unaware', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Recover'] }],
      ],
      guess: ([, [sinistcha, comfey]]) => { sinistcha.item = ''; comfey.ability = 'Triage'; } },
    // Without the recoil that a Rock Head spares it, the Life Orb shows: another item made its hit a knockout.
    { formatid: 'gen9nationaldex', lead: ['team 1', 'team 12'], choices: [['move 1', 'move 1'], ['', 'switch 2'], ['move 1', 'move 1']], most: 20,
      teams: [
        [{ species: 'Steelix', ability: 'Rock Head', item: 'Choice Band', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Head Smash'] }],
        [{ species: 'Alakazam', ability: 'Inner Focus', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Calm Mind'] }, { species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Protect'] }],
      ],
      guess: ([[steelix]]) => Object.assign(steelix, { ability: 'Sturdy', item: 'Life Orb', nature: 'Adamant', evs: { hp: 252, atk: 252, def: 4 } }) },
    // The Big Root that explains the first heal takes too much with the Leech Seed: the Venusaur has fewer HP.
    { formatid: 'gen9ou', lead: ['team 1', 'team 12'], choices: [['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 3', 'move 1']], most: 40,
      teams: [
        [{ species: 'Venusaur', ability: 'Chlorophyll', nature: 'Calm', evs: { spd: 252 }, moves: ['Giga Drain', 'Leech Seed', 'Protect'] }],
        [{ species: 'Pawmot', ability: 'Iron Fist', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Super Fang'] }, { species: 'Snorlax', ability: 'Thick Fat', evs: { atk: 252 }, ivs: { hp: 0 }, moves: ['Amnesia'] }],
      ],
      guess: (sets) => { for (const set of sets.flat()) set.item = ''; } },
    // With the Compound Eyes that it was given the Sinistcha could not have missed: the Venonat had another ability.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1 -2, move 1'], ['move 1, move 1', 'move 2, move 1']], most: 4, seed: '5,2,3,4',
      teams: [
        [{ species: 'Blissey', ability: 'Natural Cure', evs: { hp: 252, spa: 252 }, moves: ['Calm Mind'] }, { species: 'Snorlax', ability: 'Thick Fat', evs: { hp: 252, atk: 252 }, moves: ['Amnesia'] }],
        [{ species: 'Venonat', ability: 'Tinted Lens', moves: ['Skill Swap', 'Rage Powder'] }, { species: 'Sinistcha', ability: 'Heatproof', evs: { hp: 252, spa: 252 }, moves: ['Matcha Gotcha'] }],
      ],
      guess: (sets) => {
        for (const set of sets.flat()) set.item = '';
        sets[1][0].ability = 'Compound Eyes';
      } },
    // Imprison refuses its foes the moves its user knows as well.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1, move 1 -1'], ['move 1, move 1', 'move 1, move 1 -1']], most: 4,
      teams: [
        [{ species: 'Farigiraf', ability: 'Armor Tail', moves: ['Imprison'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
        [{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }, { species: 'Indeedee-F', ability: 'Own Tempo', moves: ['Helping Hand'] }],
      ],
      guess: ([[farigiraf]]) => {
        farigiraf.moves = ['Imprison', 'Helping Hand'];
        farigiraf.boxes.standIns = ['Helping Hand'];
      } },
    // Held to its Protect by an Encore it could only struggle: the Sableye that sealed it knows that move.
    { formatid: 'gen9ou', lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 3', 'move 1'], ['move 1', 'move 1']], maxTrials: 12,
      teams: [[{ species: 'Sableye', ability: 'Prankster', moves: ['Recover', 'Encore', 'Imprison', 'Protect'] }], [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Protect', 'Calm Mind'] }]],
      guess: ([[sableye]]) => { sableye.moves = ['Recover', 'Encore', 'Imprison']; } },
    // Whimsicott flinched with a choice its Prankster does not bring forward, unlike all it is known
    // by, and it was faster than the Glimmora beside it.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1 1, move 1', 'move 1 1, move 1'], ['move 2, move 1', 'move 2, move 1'], ['move 3, move 1', 'move 2, move 1']], maxTrials: 30,
      teams: [
        [{ species: 'Whimsicott', ability: 'Prankster', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Moonblast', 'Tailwind', 'Cotton Guard'] },
          { species: 'Glimmora', ability: 'Corrosion', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Spikes'] }],
        [{ species: 'Incineroar', ability: 'Blaze', evs: { hp: 252, atk: 252 }, moves: ['Fake Out', 'Bulk Up'] },
          { species: 'Dragapult', ability: 'Clear Body', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Dragon Dance'] }],
      ],
      guess: ([[whimsicott]]) => {
        Object.assign(whimsicott, { nature: 'Brave', evs: { ...whimsicott.evs, atk: 252, spe: 0 }, moves: ['Tailwind', 'Cotton Guard', 'Leech Seed', 'Stun Spore'] });
        whimsicott.boxes.standIns = ['Leech Seed', 'Stun Spore'];
      } },
    // Knocked out with a choice it never showed. That only comes to light where the terrain that the
    // Indeedee was guessed to set is gone.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 123'], choices: [['move 1 2, move 1', 'switch 3, move 1 1'], ['', 'pass, switch 3'], ['move 2, move 1', 'move 1, move 1']], most: 20,
      teams: [
        [{ species: 'Tinkaton', ability: 'Pickpocket', nature: 'Adamant', evs: { atk: 252, spe: 252 }, moves: ['Gigaton Hammer', 'Swords Dance'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
        [{ species: 'Clefable', ability: 'Unaware', moves: ['Calm Mind'] }, { species: 'Grimmsnarl', ability: 'Prankster', moves: ['Spirit Break'] }, { species: 'Indeedee-F', ability: 'Own Tempo', moves: ['Calm Mind'] }],
      ],
      guess: ([, [, grimmsnarl, indeedee]]) => {
        grimmsnarl.moves = ['Fake Out'];
        grimmsnarl.boxes.standIns = ['Fake Out'];
        indeedee.ability = 'Psychic Surge';
      } },
    // Of all the dice before a hit that takes far too little, none is why.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 1, move 1']], most: 100, probes: 2000,
      teams: [
        [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Adamant', evs: { atk: 252, spd: 252 }, moves: ['Rock Slide'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
        [{ species: 'Milotic', ability: 'Marvel Scale', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Muddy Water'] }, { species: 'Zapdos', ability: 'Static', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Discharge'] }],
      ],
      guess: ([[garchomp]]) => Object.assign(garchomp, { evs: { ...garchomp.evs, atk: 0, hp: 252 } }) },
    // Both faint, and the last one of the faster side falls to the Spikes before the other replacement, which no line shows, enters.
    { formatid: 'gen3ou', lead: ['switch 2', 'move 1'], choices: [['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'switch 2']], most: 4,
      teams: [
        [{ species: 'Blissey', ability: 'Natural Cure', evs: { hp: 4, def: 252 }, moves: ['Soft-Boiled'] }, { species: 'Forretress', ability: 'Sturdy', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Spikes', 'Explosion'] }],
        [{ species: 'Alakazam', ability: 'Synchronize', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Calm Mind'] }, { species: 'Shedinja', ability: 'Wonder Guard', evs: { atk: 252 }, moves: ['Shadow Ball'] }],
      ],
      guess: () => {} },
    // Toxic takes a share more every turn, which with that of a Substitute leaves one maximum in many.
    { formatid: 'gen3ou', lead: ['move 1', 'move 1'], choices: [['move 2', 'move 2'], ['move 1', 'move 2'], ['move 1', 'move 2']], maxTrials: 4, seed: '8,2,3,4',
      teams: [
        [{ species: 'Aerodactyl', ability: 'Pressure', nature: 'Jolly', evs: { hp: 60, atk: 252, spe: 100 }, ivs: { hp: 30 }, moves: ['Agility', 'Substitute'] }],
        [{ species: 'Blissey', ability: 'Natural Cure', evs: { hp: 4, def: 252 }, moves: ['Toxic', 'Soft-Boiled'] }],
      ],
      guess: (teams) => { for (const [set] of teams) Object.assign(set, { item: '', evs: { hp: 4, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 } }); } },
    // A Focus Punch is told of before anybody acts, so one that was paralyzed before a faster foe moved had chosen something else that comes early.
    { formatid: 'gen3ou', lead: ['move 1', 'move 1'], choices: [['move 2', 'move 2'], ['move 2', 'move 1']], most: 120, seed: '4,2,3,4',
      teams: [
        [{ species: 'Blissey', ability: 'Natural Cure', nature: 'Timid', evs: { spe: 252 }, moves: ['Thunder Wave', 'Seismic Toss'] }],
        [{ species: 'Breloom', ability: 'Effect Spore', evs: { hp: 252 }, moves: ['Leech Seed', 'Mach Punch'] }],
      ],
      guess: ([, [breloom]]) => {
        breloom.moves = ['Leech Seed', 'Focus Punch'];
        breloom.boxes.standIns = ['Focus Punch'];
      } },
    // And one that a Focus Punch knocked out before it moved had chosen something that comes even later.
    { formatid: 'gen3ou', lead: ['move 1', 'move 1'], choices: [['move 2', 'move 3'], [null, 'switch 2'], ['move 1', 'move 1']], most: 120,
      teams: [
        [{ species: 'Machamp', ability: 'Guts', nature: 'Adamant', evs: { hp: 4, atk: 252 }, moves: ['Bulk Up', 'Focus Punch'] }],
        [{ species: 'Snorlax', ability: 'Immunity', evs: { hp: 4 }, moves: ['Shadow Ball', 'Focus Punch', 'Counter'] }, { species: 'Skarmory', ability: 'Keen Eye', evs: { hp: 252 }, moves: ['Protect'] }],
      ],
      guess: ([, [snorlax]]) => {
        snorlax.moves = ['Shadow Ball', 'Focus Punch'];
        snorlax.boxes.standIns = ['Focus Punch'];
      } },
    // A Pursuit that paralysis stopped as its target left, where another one than the first behind it came in.
    { formatid: 'gen9championsnationaldex', lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 2', 'switch 5'], ['move 1', 'move 1']], maxTrials: 2, probes: 40, seed: '2,2,3,4',
      teams: [
        [{ species: 'Kingambit', ability: 'Defiant', evs: { hp: 32 }, moves: ['Swords Dance', 'Pursuit', 'Sucker Punch', 'Iron Head'] }],
        [{ species: 'Cresselia', ability: 'Levitate', evs: { hp: 32, def: 32 }, moves: ['Thunder Wave', 'Trick Room', 'Lunar Dance', 'Moonlight'] }, { species: 'Porygon2', ability: 'Trace', evs: { hp: 32 }, moves: ['Recover'] },
          { species: 'Heatran', ability: 'Flash Fire', evs: { hp: 32 }, moves: ['Protect'] }, { species: 'Solgaleo', ability: 'Full Metal Body', evs: { hp: 32 }, moves: ['Protect'] }, { species: 'Iron Hands', ability: 'Quark Drive', evs: { hp: 32 }, moves: ['Swords Dance'] }],
      ],
      guess: () => {} },
    // The same for one that never showed a move at all.
    { formatid: 'gen3ou', lead: ['move 1', 'move 1'], choices: [['move 1', 'switch 2'], ['move 2', 'move 1'], [null, 'switch 2'], ['move 1', 'move 1']], most: 60,
      teams: [
        [{ species: 'Tyranitar', ability: 'Sand Stream', nature: 'Adamant', evs: { hp: 4, atk: 252, spe: 252 }, moves: ['Dragon Dance', 'Rock Slide'] }],
        [{ species: 'Skarmory', ability: 'Keen Eye', evs: { hp: 252 }, moves: ['Protect'] }, { species: 'Charizard', ability: 'Blaze', evs: { hp: 4 }, moves: ['Flamethrower'] }],
      ],
      guess: ([, [, charizard]]) => {
        charizard.moves = ['Focus Punch'];
        charizard.boxes.standIns = ['Focus Punch'];
      } },
    // Gen 3 prints nothing of the Quick Claw that let the slower one go first.
    { formatid: 'gen3ou@@@+item:quickclaw', lead: ['move 1', 'move 1'], choices: [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 1']], most: 60, seed: '14,2,3,4',
      teams: [
        [{ species: 'Torkoal', ability: 'White Smoke', item: 'Quick Claw', nature: 'Quiet', evs: { hp: 252, spa: 252 }, moves: ['Amnesia', 'Fire Blast'] }],
        [{ species: 'Starmie', ability: 'Natural Cure', nature: 'Timid', evs: { hp: 4, spa: 252, spe: 252 }, moves: ['Recover'] }],
      ],
      guess: ([[torkoal]]) => { torkoal.item = 'Leftovers'; } },
    // A drop that never came is one a Clear Amulet kept away as well as a Covert Cloak, which would have kept the Throat Chop away too.
    { formatid: 'gen9ou', lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 2', 'move 1']], most: 60,
      teams: [
        [{ species: 'Incineroar', ability: 'Blaze', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Snarl', 'Throat Chop'] }],
        [{ species: 'Entei', ability: 'Inner Focus', item: 'Clear Amulet', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] }],
      ],
      guess: ([, [entei]]) => Object.assign(entei, { item: 'Covert Cloak' }) },
    // What hurts a Mew that transformed goes by the ability of the one it copied.
    { formatid: 'gen9ou', lead: ['team 12', 'team 12'], choices: [['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1'], ['move 1', 'move 1']], most: 40,
      teams: [
        [{ species: 'Mew', ability: 'Synchronize', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Transform'] }],
        [{ species: 'Clefable', ability: 'Unaware', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] }, { species: 'Garganacl', ability: 'Purifying Salt', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Salt Cure'] }],
      ],
      guess: ([, [clefable]]) => Object.assign(clefable, { ability: 'Magic Guard' }) },
    // After a Skill Swap between allies, which names no ability, what one takes goes by the ability the other one had.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 2 1, move 1'], ['move 1, move 1', 'move 1 -2, move 1'], ['move 1, move 1', 'move 2 1, move 1']], maxTrials: 60, seed: '5,2,3,4',
      teams: [
        [{ species: 'Dondozo', ability: 'Oblivious', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Curse'] }, { species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] }],
        [{ species: 'Sableye', ability: 'Prankster', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Skill Swap', 'Shadow Claw'] }, { species: 'Clodsire', ability: 'Unaware', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Stockpile'] }],
      ],
      guess: ([, [, clodsire]]) => Object.assign(clodsire, { ability: 'Water Absorb' }) },
    // What nobody else could dodge missed one that holds a Bright Powder.
    { formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1, move 1']], most: 60, seed: '29,2,3,4',
      teams: [
        [{ species: 'Pincurchin', ability: 'Electric Surge', nature: 'Modest', evs: { hp: 252, spa: 252 }, moves: ['Discharge'] }, { species: 'Clodsire', ability: 'Unaware', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Stockpile'] }],
        [{ species: 'Spectrier', ability: 'Grim Neigh', item: 'Bright Powder', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Nasty Plot'] }, { species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] }],
      ],
      guess: ([, [spectrier]]) => Object.assign(spectrier, { item: 'Life Orb' }) },
    // Two Speeds put the abilities of two that came in together in their order. An Iron Ball does as well, but has its holder healed by the terrain.
    { formatid: 'gen9championsvgc2026regmd', lead: ['team 1234', 'team 1234'], choices: [['move 1, move 1', 'move 1 1, move 1 1']], most: 60, seed: '1,2,3,4',
      teams: [
        [{ species: 'Pelipper', ability: 'Drizzle', nature: 'Relaxed', evs: { hp: 32, def: 32 }, moves: ['Tailwind'] }, { species: 'Archaludon', ability: 'Stamina', nature: 'Modest', evs: { hp: 32, spa: 32 }, moves: ['Protect'] }],
        [{ species: 'Incineroar', ability: 'Intimidate', nature: 'Careful', evs: { hp: 32, spd: 32 }, moves: ['Fake Out'] }, { species: 'Rillaboom', ability: 'Grassy Surge', nature: 'Adamant', evs: { hp: 32, atk: 32 }, moves: ['Fake Out'] }],
      ].map(team => [...team, ...bench, { species: 'Garchomp', ability: 'Rough Skin', evs: { hp: 32 }, moves: ['Protect'] }].slice(0, 6)),
      guess: ([[pelipper], [incineroar]]) => { Object.assign(pelipper, { nature: 'Timid', evs: { hp: 2, spa: 32, spe: 32 }, item: '' }); Object.assign(incineroar, { nature: 'Sassy', evs: { hp: 32, spd: 32 } }); } },
    // A rain that goes on is a Damp Rock's, also for a search that nobody told so, and in the place of an Iron Ball it takes two other Speeds.
    { formatid: 'gen9ou', lead: ['team 1', 'team 1'], choices: [['move 2', 'move 2'], ...Array(5).fill(['move 1', 'move 1'])], most: 300, seed: '1,2,3,4',
      teams: [
        [{ species: 'Politoed', ability: 'Drizzle', item: 'Damp Rock', nature: 'Relaxed', evs: { hp: 252, def: 252 }, moves: ['Haze', 'Weather Ball'] }],
        [{ species: 'Umbreon', ability: 'Synchronize', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Curse', 'Foul Play'] }],
      ],
      guess: ([[politoed], [umbreon]]) => { Object.assign(politoed, { nature: 'Timid', evs: { hp: 252, spe: 252 }, item: 'Iron Ball' }); politoed.boxes.item = 'assumed'; Object.assign(umbreon, { nature: 'Sassy', evs: { hp: 252, spd: 252 } }); } },
    // What a Flare Blitz costs says how much was left of the Klefki it knocked out, which only a Big Root had healed that far.
    { formatid: 'gen9nationaldex', lead: ['team 1', 'team 1'], choices: [['move 2', 'move 1'], ['move 2', 'move 2'], ['move 1', 'move 2']], most: 400, seed: '2,2,3,4',
      teams: [
        [{ species: 'Arcanine', ability: 'Flash Fire', nature: 'Adamant', evs: { atk: 252, spe: 252 }, moves: ['Flare Blitz', 'Extreme Speed'] }],
        [{ species: 'Klefki', ability: 'Prankster', item: 'Big Root', nature: 'Modest', evs: { hp: 252, spa: 252 }, moves: ['Calm Mind', 'Draining Kiss'] }],
      ],
      guess: ([, [klefki]]) => Object.assign(klefki, { item: '' }) },
    // A Volbeat that goes behind a Clodsire under a Tailwind holds a Lagging Tail, and what it did first before that takes Prankster.
    { formatid: 'gen9nationaldex', lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 2', 'move 2']], most: 60,
      teams: [
        [{ species: 'Volbeat', ability: 'Prankster', item: 'Lagging Tail', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Tailwind', 'Bug Buzz'] }],
        [{ species: 'Clodsire', ability: 'Unaware', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Stealth Rock', 'Toxic'] }],
      ],
      guess: ([[volbeat]]) => Object.assign(volbeat, { ability: 'Illuminate', item: '' }) },
    // Alone against one foe, which only the battle tells that its move was refused.
    { formatid: 'gen9ou', lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1']], most: 4,
      teams: [[{ species: 'Mew', ability: 'Synchronize', nature: 'Timid', evs: { spe: 252 }, moves: ['Imprison'] }], [{ species: 'Glimmora', ability: 'Toxic Debris', moves: ['Stealth Rock'] }]],
      guess: ([[mew]]) => {
        mew.moves = ['Imprison', 'Stealth Rock'];
        mew.boxes.standIns = ['Stealth Rock'];
      } },
    // What a Hidden Power did to a Forretress says that it is one of the types that the Snorlax before it only took so little of with a Thick Fat.
    { formatid: 'gen3ou', teams: [
      [{ species: 'Electrode', ability: 'Static', nature: 'Modest', evs: { spa: 252, spe: 252 }, moves: ['Hidden Power Ice'] }],
      [{ species: 'Snorlax', ability: 'Thick Fat', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Curse'] }, { species: 'Forretress', ability: 'Sturdy', evs: { hp: 252 }, moves: ['Spikes'] }],
    ], lead: ['move 1', 'move 1'], choices: [['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1']],
    guess: sets => { Object.assign(sets[0][0], { moves: ['Hidden Power Grass'], ivs: undefined }); sets[1][0].ability = 'Immunity'; }, most: 400 },
    // Neither the Stamina nor the Life Orb, which would each have been told of, and the hits on two foes then ask for another item.
    { formatid: 'gen9doublesou', teams: [
      [{ species: 'Gholdengo', ability: 'Good as Gold', item: 'Choice Specs', nature: 'Modest', evs: { spa: 252, spe: 252 }, moves: ['Dazzling Gleam'] },
        { species: 'Clefable', ability: 'Unaware', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Follow Me'] }],
      [{ species: 'Mudsdale', ability: 'Inner Focus', item: 'Leftovers', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Iron Defense'] },
        { species: 'Greninja', ability: 'Protean', item: 'Leftovers', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Rain Dance'] }],
    ], lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 1, move 1']],
    guess: sets => { Object.assign(sets[0][0], { item: 'Life Orb', nature: '', evs: {} }); Object.assign(sets[1][0], { ability: 'Stamina', nature: '', evs: {} }); }, most: 400 },
    // Two of a team made for the Trick Room hold an Iron Ball: with one alone, the order of an earlier action is off.
    { formatid: 'gen9doublesou', teams: [
      [{ species: 'Garganacl', ability: 'Purifying Salt', item: 'Leftovers', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Iron Defense', 'Wide Guard'] },
        { species: 'Clefable', ability: 'Unaware', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Helping Hand'] }],
      [{ species: 'Falinks', ability: 'Defiant', item: 'Iron Ball', nature: 'Relaxed', evs: { hp: 252, atk: 220, def: 36 }, moves: ['No Retreat', 'Close Combat', 'Protect'] },
        { species: 'Iron Valiant', ability: 'Quark Drive', item: 'Iron Ball', nature: 'Modest', evs: { hp: 252, spa: 252 }, moves: ['Trick Room', 'Calm Mind'] }],
    ], lead: ['team 12', 'team 12'], choices: [['move 1, move 1 -1', 'move 1, move 1'], ['move 2, move 1 -1', 'move 2 1, move 2'], ['move 1, move 1 -1', 'move 3, move 2']],
    guess: sets => { Object.assign(sets[1][0], { item: 'Black Belt', evs: { hp: 252, def: 252 } }); sets[1][1].item = 'Black Belt'; }, most: 40 },
    // A Download adds up what both foes have, so one of them can take all of the change or both a part of it.
    { formatid: 'gen9doublesou', teams: [
      [{ species: 'Cresselia', ability: 'Levitate', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] },
        { species: 'Amoonguss', ability: 'Regenerator', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Protect'] }],
      [{ species: 'Porygon2', ability: 'Download', item: 'Eviolite', nature: 'Modest', evs: { hp: 252, spa: 252 }, moves: ['Ice Beam'] },
        { species: 'Clefable', ability: 'Unaware', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Follow Me'] }],
    ], lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1 1, move 1']],
    guess: sets => { for (const set of sets[0]) Object.assign(set, { nature: '', evs: {} }); }, most: 20 },
    // The Encore came before the Whimsicott did anything, so it had not chosen the Sunny Day that it then had to use, nor anything else its Prankster puts first.
    { formatid: 'gen9nationaldex', teams: [
      [{ species: 'Whimsicott', ability: 'Prankster', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Sunny Day', 'Moonblast'] }],
      [{ species: 'Alakazam', ability: 'Magic Guard', item: 'Leftovers', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Encore', 'Nasty Plot'] }],
    ], lead: ['team 1', 'team 1'], choices: [['move 1', 'move 2'], ['move 2', 'move 1']],
    guess: sets => { sets[0][0].moves = ['Sunny Day', 'Tailwind']; Object.assign(sets[0][0].boxes, { ability: 'read', standIns: ['Tailwind'] }); }, most: 40 },
    // The Sableye goes ahead by its Prankster, which puts it before the Grafaiai unless that has it too, and that then needs the Whimsicott to have it.
    { formatid: 'gen9doublesou', teams: [
      [{ species: 'Grafaiai', ability: 'Prankster', item: 'Leftovers', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Toxic', 'Protect', 'Knock Off'] },
        { species: 'Sableye', ability: 'Prankster', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Foul Play', 'Protect', 'Will-O-Wisp'] }],
      [{ species: 'Staraptor', ability: 'Intimidate', item: 'Leftovers', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Agility', 'Protect'] },
        { species: 'Whimsicott', ability: 'Prankster', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Tailwind', 'Light Screen', 'Protect', 'Moonblast'] }],
    ], lead: ['team 12', 'team 12'], choices: [['move 1 1, move 1 2', 'move 1, move 1'], ['move 1 1, move 1 2', 'move 2, move 2'], ['move 2, move 2', 'move 1, move 3'], ['move 3 1, move 3 2', 'move 1, move 4 2']],
    guess: sets => { sets[0][0].ability = 'Unburden'; sets[0][1].ability = 'Keen Eye'; sets[1][1].ability = 'Infiltrator'; }, most: 40 },
    // A Reuniclus that gave its Regenerator away comes back with no more than it left with, so its partner had none to give.
    { formatid: 'gen9doublesou', teams: [
      [{ species: 'Reuniclus', ability: 'Regenerator', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Skill Swap'] },
        { species: 'Toxapex', ability: 'Merciless', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Iron Defense'] },
        { species: 'Incineroar', ability: 'Blaze', item: 'Leftovers', nature: 'Relaxed', evs: { hp: 252, def: 252 }, moves: ['Parting Shot'] },
        { species: 'Dondozo', ability: 'Unaware', item: 'Leftovers', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Curse'] }],
      [{ species: 'Gholdengo', ability: 'Good as Gold', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, spe: 252 }, moves: ['Shadow Ball', 'Nasty Plot'] },
        { species: 'Clefable', ability: 'Unaware', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] }],
    ], lead: ['team 1234', 'team 12'], choices: [['move 1 -2, move 1', 'move 1 1, move 1'], ['switch 3, switch 4', 'move 2, move 1'], ['move 1 2, move 1', 'move 2, move 1'], ['switch 3, pass', '']],
    guess: sets => { sets[0][1].ability = 'Regenerator'; }, maxTrials: 7 },
    // Whoever's confusion ends has begun its turn there, ahead of the other one.
    { formatid: 'gen9nationaldex', teams: [
      [{ species: 'Dragonite', ability: 'Inner Focus', item: 'Leftovers', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Extreme Speed', 'Dragon Dance'] }],
      [{ species: 'Chandelure', ability: 'Infiltrator', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Confuse Ray', 'Calm Mind'] }],
    ], lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 2']],
    guess: sets => { Object.assign(sets[0][0], { nature: 'Adamant', evs: { hp: 252, atk: 252 } }); Object.assign(sets[1][0], { nature: 'Timid', evs: { spa: 252, spe: 252 } }); }, most: 20 },
    // A Beast Boost that goes to the Speed leaves its holder little Attack, and with that Speed the one that was faster still needs all of its own.
    { formatid: 'gen9nationaldex', teams: [
      [{ species: 'Latios', ability: 'Levitate', item: 'Leftovers', nature: 'Timid', evs: { hp: 4, spe: 252 }, moves: ['Psychic'] }, { species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', moves: ['Protect'] }],
      [{ species: 'Kartana', ability: 'Beast Boost', item: 'Leftovers', nature: 'Timid', evs: { hp: 252, spe: 252 }, ivs: { atk: 0 }, moves: ['Night Slash', 'Protect'] }],
    ], lead: ['team 12', 'team 1'], choices: [['move 1', 'move 1'], ['move 1', 'move 1'], ['switch 2', ''], ['move 1', 'move 2']],
    guess: sets => { for (const team of sets) Object.assign(team[0], { nature: '', evs: {} }); }, maxTrials: 400 },
  ]) {
    const game = played(formatid, teams, lead, choices, 0, seed), sets = readOff(game).map((team, s) => team.map((set, i) => {
      const { ability, nature, evs, moves } = game.sets[s][i];
      return Object.assign(set, { ability, nature, evs, moves });
    }));
    guess(sets);
    const { built, work } = await searchReplay({ ...game, sets, known: [false, false], maxTrials });
    assert(built.report.complete && work.rebuilds <= most && work.probes <= probes, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds} ${work.probes}`);
  }
  // Safety Goggles spare a Clefairy the sandstorm only with other stats for the hits before it, which the
  // next hit refutes. Magic Guard does it with the Eviolite and all, so it comes before any new stats.
  {
    const teams = [
      [{ species: 'Clefairy', ability: 'Magic Guard', item: 'Eviolite', nature: 'Calm', evs: { hp: 244, def: 12, spd: 252 }, moves: ['Moonblast', 'Life Dew'] }],
      [{ species: 'Dondozo', ability: 'Unaware', evs: { hp: 120, atk: 252, spd: 40 }, moves: ['Liquidation'] },
        { species: 'Tyranitar', ability: 'Sand Stream', nature: 'Adamant', evs: { hp: 100, atk: 148, spd: 100 }, moves: ['Earthquake', 'Flamethrower', 'Iron Defense'] }],
    ];
    const game = played('gen9ou', teams, ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 2'], ...Array.from({ length: 15 }, () => ['move 2', 'move 3'])], 0, '5,2,3,4');
    const sets = readOff(game).map((team, s) => team.map((set, i) => {
      const { ability, nature, evs, moves } = game.sets[s][i];
      return Object.assign(set, { ability, nature, evs, moves });
    }));
    Object.assign(sets[0][0], { ability: 'Cute Charm', item: 'Eviolite' });
    const { built, work } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 12 });
    assert(built.report.complete && work.probes <= 250, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds} ${work.probes}`);
  }
  // What a Leech Seed took from the Corviknight gave the Forretress less than the Electrode, which had a Big Root.
  {
    const game = played('gen9ou', [
      [{ species: 'Corviknight', ability: 'Unnerve', nature: 'Impish', evs: { def: 252, spd: 252 }, moves: ['Iron Defense', 'Body Press'] }],
      [{ species: 'Electrode-Hisui', ability: 'Soundproof', item: 'Big Root', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Substitute', 'Leech Seed'] },
        { species: 'Forretress', ability: 'Sturdy', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Spikes'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 2', 'switch 2']], 0);
    const sets = readOff(game);
    for (const set of sets.flat()) set.item = '';
    const { built, work } = await searchReplay({ ...game, sets, known: [false, false], budgetScale: 0.02 });
    assert(built.report.complete && work.rebuilds <= 25, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // One that may hold a Quick Claw can have gone first at any Speed.
  for (const [formatid, any] of [['gen3ou@@@+item:quickclaw', true], ['gen3ou', false]]) {
    const game = played(formatid, [
      [{ species: 'Swampert', ability: 'Torrent', item: any ? 'Quick Claw' : 'Lum Berry', nature: any ? 'Relaxed' : 'Jolly', evs: { hp: 252, spe: any ? 0 : 252 }, moves: ['Growl'] }],
      [{ species: 'Milotic', ability: 'Marvel Scale', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Recover'] }],
    ], ['move 1', 'move 1'], [['move 1', 'move 1']], 0, any ? '24,2,3,4' : undefined), [[swampert]] = readOff(game);
    assert.deepEqual(game.observed.flatMap(line => /^\|move\|(p.)/.exec(line)?.[1] || []), ['p1', 'p2', 'p1', 'p2']);
    Object.assign(swampert, { ability: 'Torrent', nature: 'Jolly', evs: { hp: 4, atk: 0, def: 0, spa: 0, spd: 252, spe: 252 }, moves: ['Growl'] });
    const read = await inferSpreads({ ...game, sets: [[swampert], game.sets[1]], known: [false, true], threads: 1, battleDate: '2024-10-09' });
    const [{ knowledge }] = JSON.parse(JSON.stringify(inferenceRecord(read, ['p1']))).pokemon;
    assert(read.complete);
    assert.equal(acceptsEVs(knowledge, { hp: 252 }, 'Relaxed', {}), any);
  }
  // A battle put back to an earlier turn keeps the rules added to its format's name.
  {
    const game = played('gen9ou@@@hproundeddownmod', [
      [{ species: 'Raikou', ability: 'Pressure', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Scald', 'Volt Switch'] }],
      [{ species: 'Great Tusk', ability: 'Protosynthesis', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Rapid Spin', 'Bulk Up'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0, '1,2,3,6');
    const { built, work } = await searchReplay({ ...game, known: [true, true] });
    assert(built.report.complete && work.rebuilds <= 2, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // Arbok comes back with more HP than it left with, so the Zoroark behind it was
  // one of the two. That reading comes first, before any search under the names shown.
  const mon = (species, ability, moves) => ({ species, ability, evs: { hp: 32 }, moves });
  const game = played('gen9championsou', [
    [mon('Corviknight', 'Pressure', ['Protect']), mon('Zoroark-Hisui', 'Illusion', ['Nasty Plot', 'U-turn', 'Protect']), ...bench],
    [mon('Garchomp', 'Rough Skin', ['Dragon Claw', 'Protect', 'Swords Dance']), mon('Snorlax', 'Thick Fat', ['Curse']), ...bench],
  ], ['team 134526', 'team 123456'], [['switch 6', 'move 1'], ['switch 6', 'move 2'], ['switch 5', 'move 2'], ['move 3', 'move 3'], ['switch 5', 'move 2']], 0);
  const entries = game.observed.filter(line => line.startsWith('|switch|p1a: Arbok|') || line.startsWith('|-damage|p1a: Arbok|')).map(line => line.split('|').at(-1));
  assert.deepEqual(entries, ['100/100', '68/100', '100/100']);
  const { built, work } = await searchReadings({ ...game, sets: readOff(game), known: [false, false] });
  assert(built.report.complete && work.rebuilds <= 100, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  // Here a hit breaks the disguise of a shiny Zoroark, which the preview does not say of it. By the HP it was the second Arbok as well.
  const shone = played('gen9ou', [
    [mon('Corviknight', 'Pressure', ['Protect']), { ...mon('Zoroark-Hisui', 'Illusion', ['Nasty Plot', 'Protect']), shiny: true }, mon('Arbok', 'Intimidate', ['Protect'])],
    [mon('Garchomp', 'Rough Skin', ['Dragon Claw', 'Swords Dance'])],
  ], ['team 123', 'team 1'], [['switch 3', 'move 1'], ['switch 3', 'move 2'], ...Array(3).fill(['switch 2', 'move 2']), ['move 1', 'move 1']], 0);
  assert.deepEqual(shone.observed.flatMap(line => /^\|(?:switch|replace)\|p1a: [^|]*\|([^|]*)/.exec(line)?.[1] || []).map(x => x.replace(/, [MF]/, '')), ['Corviknight', 'Arbok', 'Corviknight', 'Arbok', 'Corviknight', 'Arbok', 'Zoroark-Hisui, shiny']);
  const seen = await searchReadings({ ...shone, sets: [readOff(shone)[0], shone.sets[1]], known: [false, true] });
  assert(seen.built.report.complete && seen.work.rebuilds <= 400, `${JSON.stringify(seen.built.report.diffs[0])} ${seen.work.rebuilds}`);
  // A Nasty Plot tells who the first Arbok was, and the HP who the second was. The third is Arbok, which cannot learn it.
  const twice = played('gen9championsou', [
    [mon('Corviknight', 'Pressure', ['Protect']), mon('Zoroark-Hisui', 'Illusion', ['Nasty Plot', 'U-turn', 'Protect']), ...bench],
    [mon('Garchomp', 'Rough Skin', ['Stealth Rock', 'Protect', 'Swords Dance']), mon('Snorlax', 'Thick Fat', ['Curse']), ...bench],
  ], ['team 123456', 'team 123456'], [['switch 2', 'move 2'], ['move 1', 'move 1'], ['switch 2', 'move 2'], ['switch 2', 'move 3'], ['switch 2', 'move 2'], ['switch 6', 'move 2'], ['move 1', 'move 3']], 0);
  assert.deepEqual(twice.observed.filter(line => /^\|(switch|-damage|move)\|p1a: Arbok\|/.test(line)).map(line => line.split('|')[line[1] === 's' ? 4 : 3]),
    ['100/100', 'Nasty Plot', '100/100', '87/100', '100/100', '88/100', 'Protect']);
  const told = await searchReadings({ ...twice, sets: readOff(twice), known: [false, false] });
  assert(told.built.report.complete && told.work.rebuilds <= 50, `${JSON.stringify(told.built.report.diffs[0])} ${told.work.rebuilds}`);
  // What the Spikes took from one that a Nasty Plot tells to be the Zoroark goes by its own maximum.
  const spiked = played('gen9ou', [
    [mon('Corviknight', 'Pressure', ['Protect']), { ...mon('Zoroark-Hisui', 'Illusion', ['Nasty Plot', 'Protect']), evs: { hp: 4, spa: 252 } }, mon('Arbok', 'Intimidate', ['Protect'])],
    [mon('Garchomp', 'Rough Skin', ['Spikes', 'Swords Dance'])],
  ], ['team 123', 'team 1'], [...Array(3).fill(['move 1', 'move 1']), ['switch 2', 'move 2'], ['move 1', 'move 2']], 0);
  assert(spiked.observed.includes('|-damage|p1a: Arbok|75/100|[from] Spikes'));
  const own = await searchReadings({ ...spiked, sets: [readOff(spiked)[0], spiked.sets[1]], known: [false, true] });
  assert(own.built.report.complete && own.work.rebuilds <= 20, `${JSON.stringify(own.built.report.diffs[0])} ${own.work.rebuilds}`);
  console.log('PASS: a heal by a stat, two wrong guesses on one holder, a copied ability, two lasting effects, a first move, a happiness, a move brought forward, a move never made, a hit held at 1 HP, an item for the Speed, an attack never made, a move nothing showed, a flinch, Spikes that did nothing, a hit worked out two turns before, a holder its item sent out, a best stat, the order of a party and an HP that jumps on the bench each name what to change.');
}

// Every hit of a battle read at its real spreads takes what the log shows, and
// from no investment one fit of them all replays it.
if (mine()) {
  const formatid = 'gen9ou', { played, inputLog } = await fixture({ ...plantOf('fuzz:gen9ou:dev:104'), channel: 0 });
  const observed = played.channels[0], turns = splitTurns(battleLines(observed)), end = turns.length - 1;
  const model = new Battle({ formatid });
  const real = played.players.map(({ team }) => Teams.unpack(team).map(set => ({ ...set, species: set.species || set.name, name: set.name || set.species,
    nature: set.nature || 'Serious', level: set.level || 100 })));
  const slots = real.flatMap((team, s) => team.map((set, i) => ({ s, i, side: sides[s], name: set.name, max: null })));
  const { hits } = await readHits({ built: { inputLog: played.inputLog || inputLog } }, slots, turns, 0, { turn: end, index: turns[end].length });
  assert(hits.length > 9, String(hits.length));
  for (const { key, takes, top, max, low } of hits) {
    assert(takes[0] <= top / max * 1.0001 && takes[1] >= top / max * low * 0.9999, `${key} ${takes} ${top / max}`);
  }
  const bare = real.map(team => team.map(set => ({ ...set, nature: 'Serious', evs: { ...set.evs, atk: 0, def: 0, spa: 0, spd: 0 } })));
  const patches = fitHits(model, hits, bare, { training: trainingFor(formatid), fixed: () => false });
  model.destroy();
  for (const { slot, patch } of patches) Object.assign(bare[slot.s][slot.i], patch);
  let built;
  for (let round = 0; round < 12 && !built?.report.complete; round++) {
    built = await reconstruct({ formatid, observed, channel: 0, packedTeams: bare.map(team => Teams.pack(team)), playerNames: played.players.map(p => p.name),
      sampleSeed: 1, threads: 1, maxProbes: 96, maxBacktracks: 3, maxDieBacktracks: 1, maxVariants: 8, stopAtMismatch: true, fixedReadings: true,
      pins: built && { ...built.pins, layouts: built.layouts } });
  }
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
}
// Champions rounds a percentage down and marks a half, the others round it up. The HP
// behind every line is in the share read for it, the leads' first hits are seen though
// a server says more before the battle than the simulator, and the stats Download
// compared are told.
for (const [formatid, marked] of [['gen9championsbssregmd', true], ['gen9ou', false], ['gen3ou', false]]) {
  const lead = { gen9championsbssregmd: ['Slowbro', 'Oblivious', 'Surf'], gen9ou: ['Porygon2', 'Download', 'Tri Attack'], gen3ou: ['Porygon2', 'Trace', 'Tri Attack'] }[formatid];
  const bench = marked ? [['Venusaur', 'Overgrow'], ['Charizard', 'Blaze'], ['Pidgeot', 'Keen Eye'], ['Arbok', 'Intimidate'], ['Garchomp', 'Rough Skin']]
    .map(([species, ability]) => ({ species, ability, moves: ['Protect'] })) : [];
  const teams = [
    [{ species: lead[0], ability: lead[1], moves: [lead[2]] }, ...bench],
    [{ species: 'Snorlax', ability: 'Thick Fat', item: 'Leftovers', moves: ['Curse'] }, ...bench],
  ].map((team, s) => Teams.pack(checkedTeam(formatid, team.map(set => ({ nature: 'Serious', evs: { hp: trainingFor(formatid).evs ? 252 : 32 }, item: '', ...set })), sides[s])));
  const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  if (game.requestState === 'teampreview') game.makeChoices('team 123', 'team 123');
  for (let i = 0; i < 6 && !game.ended; i++) game.makeChoices('move 1', 'move 1');
  const inputLog = game.inputLog.slice(), shown = extractChannelMessages(game.log.join('\n'), [0])[0];
  game.destroy();
  if (marked) assert(shown.some(line => /\b(50|20)\/100[gyr]/.test(line)), shown.join('\n'));
  shown.splice(shown.findIndex(line => line === '|start'), 0, '|rated|');
  const turns = splitTurns(battleLines(shown)), end = turns.length - 1;
  const slots = teams.flatMap((team, s) => Teams.unpack(team).map((set, i) => ({ s, i, side: sides[s], name: set.name || set.species, max: null })));
  const { hits, lines, ranks } = await readHits({ built: { inputLog } }, slots, turns, 0, { turn: end, index: turns[end].length });
  assert(lines.length > 6 && lines.every(({ now, max, room }) => !max || room && now / max >= room[0] - 1e-9 && now / max <= room[1] + 1e-9),
    `${formatid} ${JSON.stringify(lines.map(({ now, max, room, line }) => [now, max, room, line]))}`);
  assert.equal(hits[0]?.turn, 1, formatid);
  assert.equal(hits.length, turns.flat().filter(line => line.startsWith('|-damage|p2a: Snorlax|')).length, formatid);
  if (lead[1] === 'Download') assert.deepEqual([ranks[0].slot.side, [ranks[0].first, ...ranks[0].others].map(x => x.stat).sort()], ['p2', ['def', 'spd']], JSON.stringify(ranks));
}
// What goes by the HP of another Pokemon (Endeavor, Leech Seed) ties the two maxima
// together: read from a guess with other maxima, each line still allows the real ones.
if (mine()) {
  const formatid = 'gen9ou', play = hp => {
    const teams = [
      [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Leech Seed', 'Endeavor'] }],
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] }],
    ].map((team, s) => Teams.pack(checkedTeam(formatid, team.map(set => ({ nature: 'Serious', evs: { hp: hp[s] }, item: '', ...set })), sides[s])));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    game.makeChoices('team 1', 'team 1');
    for (const move of [1, 1, 2]) game.makeChoices(`move ${move}`, 'move 1');
    const maxima = game.sides.map(side => side.pokemon[0].maxhp), inputLog = game.inputLog.slice();
    const turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    game.destroy();
    return { maxima, inputLog, turns };
  };
  const real = play([252, 252]), guess = play([4, 4]), end = real.turns.length - 1;
  const slots = ['Whimsicott', 'Blissey'].map((name, s) => ({ s, i: 0, side: sides[s], name, max: null }));
  const { hits } = await readHits({ built: { inputLog: guess.inputLog } }, slots, real.turns, 0, { turn: end, index: real.turns[end].length });
  const between = hits.filter(hit => hit.given);
  assert.deepEqual([between.filter(hit => hit.leaves).length, between.filter(hit => hit.leaves === undefined).length >= 2], [1, true], JSON.stringify(hits));
  for (const { key, given, target, top, low, takes } of between) {
    const most = top * real.maxima[given.slot.s] / given.value / real.maxima[target.s];
    assert(takes[0] <= most && takes[1] >= most * low, `${key} ${takes} ${most}`);
  }
}
// Endeavor only reaches a target with more HP than its user's. Whether it did says which
// of two maxima was the larger, also where the guess has it the other way round.
for (const real of [[252, 4], [4, 252]]) {
  const formatid = 'gen9ou', play = hp => {
    const teams = [{ species: 'Lycanroc-Dusk', ability: 'Tough Claws', moves: ['Endeavor'] }, { species: 'Empoleon', ability: 'Competitive', moves: ['Roost'] }]
      .map((set, s) => Teams.pack(checkedTeam(formatid, [{ nature: 'Serious', evs: { hp: hp[s] }, item: '', ...set }], sides[s])));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    game.makeChoices('team 1', 'team 1');
    game.makeChoices('move 1', 'move 1');
    const maxima = game.sides.map(side => side.pokemon[0].maxhp), inputLog = game.inputLog.slice();
    const turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    game.destroy();
    return { maxima, inputLog, turns };
  };
  const { turns, maxima } = play(real), guess = play([...real].reverse()), index = turns[1].findIndex((line, i) => line !== guess.turns[1][i]);
  const slots = ['Lycanroc', 'Empoleon'].map((name, s) => ({ s, i: 0, side: sides[s], name, max: null }));
  const { hits } = await readHits({ built: { inputLog: guess.inputLog } }, slots, turns, 0, { turn: 1, index, expected: turns[1][index], actual: guess.turns[1][index] });
  const [hit] = hits.filter(hit => hit.key === `1|${index}` && hit.weighed === maxima[0] >= maxima[1]);
  assert(hit, `${turns[1][index]} ${JSON.stringify(hits)}`);
  const allowed = ([user, target]) => { const most = hit.top * user / hit.given.value / target; return hit.takes[0] <= most && hit.takes[1] >= most * hit.low; };
  assert.deepEqual([maxima, guess.maxima].map(allowed), [true, false], JSON.stringify([hit, maxima, guess.maxima]));
}
// A Grass type is immune to Leech Seed whatever HP the two have, though Showdown reads
// everyone's as it asks for the type.
if (mine()) {
  const formatid = 'gen3ou', packed = sides.map(side => Teams.pack(checkedTeam(formatid, [{ species: 'Celebi', nature: 'Serious', evs: { hp: side === 'p1' ? 4 : 252 }, item: '', ability: 'Natural Cure', moves: ['Leech Seed'] }], side)));
  const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: packed[0] }, p2: { name: 'B', team: packed[1] } });
  if (game.requestState === 'teampreview') game.makeChoices('team 1', 'team 1');
  game.makeChoices('move 1', 'move 1');
  const inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
  game.destroy();
  assert.equal(turns[1].filter(line => line.startsWith('|-immune|')).length, 2, turns[1].join('\n'));
  const slots = sides.map((side, s) => ({ s, i: 0, side, name: 'Celebi', max: null }));
  const { hits } = await readHits({ built: { inputLog } }, slots, turns, 0, { turn: 1, index: turns[1].length });
  assert.deepEqual(hits, []);
}
// A Wish heals by the maximum of the one that made it, Strength Sap by the target's Attack.
for (const [from, teams, choices, tag] of [
  ['given', evs => [
    [{ species: 'Snorlax', ability: 'Thick Fat', evs, moves: ['Curse'] }, { species: 'Jirachi', ability: 'Serene Grace', evs, moves: ['Wish'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', evs: { hp: 252 }, moves: ['Seismic Toss'] }],
  ], [['move 1', 'move 1'], ['move 1', 'move 1'], ['switch 2', 'move 1'], ['move 1', 'move 1'], ['switch 2', 'move 1']], '|[from] move: Wish'],
  ['raises', evs => [
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: evs.hp > 4 ? { atk: 252 } : { hp: 4 }, moves: ['Dragon Claw'] }],
    [{ species: 'Brambleghast', ability: 'Wind Rider', evs, moves: ['Strength Sap'] }],
  ], [['move 1', 'move 1']], '|-heal|p2a: Brambleghast|'],
]) {
  const formatid = 'gen9ou', play = hp => {
    const packed = teams({ hp }).map((team, s) => Teams.pack(checkedTeam(formatid, team.map(set => ({ nature: 'Serious', item: '', ...set })), sides[s])));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: packed[0] }, p2: { name: 'B', team: packed[1] } });
    game.makeChoices('team 12', 'team 1');
    for (const both of choices) game.makeChoices(...both);
    const stats = game.sides.map(side => side.team.map(set => { const { maxhp, storedStats } = side.pokemon.find(mon => mon.set === set); return { ...storedStats, hp: maxhp }; }));
    const inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    game.destroy();
    return { stats, inputLog, turns };
  };
  const real = play(252), guess = play(4), end = real.turns.length - 1;
  const slots = teams({}).flatMap((team, s) => team.map(({ species }, i) => ({ s, i, side: sides[s], name: species, max: null })));
  const { hits } = await readHits({ built: { inputLog: guess.inputLog } }, slots, real.turns, 0, { turn: end, index: real.turns[end].length });
  const healed = hits.filter(hit => hit.gained && real.turns[hit.turn][hit.index].includes(tag));
  assert(healed.length && healed.every(hit => hit[from]), `${tag} ${JSON.stringify(hits.map(x => [x.key, x.takes]))} ${real.turns.flat().join('\n')}`);
  for (const { key, [from]: { slot, stat = 'hp', value }, target, top, takes } of healed) {
    const share = top * real.stats[slot.s][slot.i][stat] / value / real.stats[target.s][target.i].hp;
    assert(takes[0] <= share && takes[1] >= share, `${tag} ${key} ${takes} ${share}`);
  }
}
if (mine()) {
  // Strength Sap gives a whole number that only the target's Attack decides, also after a drop
  // and with a Big Root: from the numbers of one battle follow those of the same with another Attack.
  const formatid = 'gen9ou', play = atk => {
    const teams = [
      [{ species: 'Espeon', ability: 'Synchronize', item: '', evs: { atk }, moves: ['Psychic'] }],
      [{ species: 'Drifblim', ability: 'Aftermath', item: 'Big Root', evs: { hp: 252 }, moves: ['Strength Sap', 'Tailwind'] }],
    ].map((team, s) => Teams.pack(checkedTeam(formatid, team.map(set => ({ nature: 'Serious', ...set })), sides[s])));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } }), gave = [];
    game.makeChoices('team 1', 'team 1');
    const mon = game.p2.pokemon[0], { heal } = mon;
    mon.heal = function (amount, ...args) { gave.push(amount); return heal.call(this, amount, ...args); };
    for (const move of ['move 2', 'move 2', 'move 1', 'move 1']) game.makeChoices('move 1', move);
    const { atk: value } = game.p1.pokemon[0].storedStats, inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    game.destroy();
    return { gave, value, inputLog, turns };
  };
  const real = play(252), guess = play(4), end = real.turns.length - 1;
  const slots = ['Espeon', 'Drifblim'].map((name, s) => ({ s, i: 0, side: sides[s], name, max: null }));
  for (const known of [slots, slots.slice(1)]) {
    const { hits, chains } = await readHits({ built: { inputLog: guess.inputLog } }, known, real.turns, 0, { turn: end, index: real.turns[end].length });
    const healed = hits.filter(hit => hit.gained);
    assert(healed.length === 2 && real.gave.length === 2 && new Set(real.gave).size > 1, real.turns.flat().join('\n'));
    for (const [i, { exact, raises }] of healed.entries()) {
      assert.equal(Boolean(raises), known === slots);
      assert.deepEqual([[guess.value], [real.value]].map(stats => exact.amounts(1, stats)[0][0]), [guess, raises ? real : guess].map(({ gave }) => gave[i]));
    }
    assert(chains.some(({ slot, items }) => slot.name === 'Drifblim' && items.some(({ key, gain }) => gain && healed.some(hit => hit.key === key))));
  }
}
if (mine()) {
  // Struggle takes a quarter of its user's own maximum. Only a move's recoil goes by the hit.
  const formatid = 'gen9ou', teams = [
    [{ species: 'Snorlax', ability: 'Thick Fat', item: 'Assault Vest', moves: ['Curse'] }],
    [{ species: 'Talonflame', ability: 'Flame Body', item: '', moves: ['Brave Bird'] }],
  ].map((team, s) => Teams.pack(checkedTeam(formatid, team.map(set => ({ nature: 'Serious', evs: { hp: 252 }, ...set })), sides[s])));
  const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  game.makeChoices('team 1', 'team 1');
  game.makeChoices('move struggle', 'move 1');
  const inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0])), end = turns.length - 1;
  game.destroy();
  const slots = ['Snorlax', 'Talonflame'].map((name, s) => ({ s, i: 0, side: sides[s], name, max: null }));
  const { hits } = await readHits({ built: { inputLog } }, slots, turns, 0, { turn: end, index: turns[end].length });
  const read = tag => { const at = turns[1].findIndex(line => line.endsWith(tag)); assert(at > 0, turns[1].join('\n')); return hits.some(hit => hit.key === `1|${at}`); };
  assert.deepEqual([read('|[from] recoil'), read('|[from] Recoil')], [false, true]);
}
// A drain or a recoil that is a whole share does not show how Showdown cuts one that is not,
// but what each other roll of that hit would have given is known all the same.
for (const [formatid, user, target, tag] of ['gen3ou', 'gen9ou'].flatMap(formatid => [
  [formatid, { species: 'Venusaur', ability: 'Overgrow', evs: { hp: 252 }, moves: ['Substitute', 'Giga Drain'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }, '[from] drain'],
  [formatid, { species: 'Snorlax', ability: 'Immunity', evs: { hp: 252 }, moves: ['Curse', 'Double-Edge'] }, { species: 'Skarmory', ability: 'Keen Eye', moves: ['Spikes'] }, '[from] Recoil'],
])) {
  const teams = [user, target].map((set, s) => Teams.pack(checkedTeam(formatid, [{ nature: 'Serious', evs: { hp: 252 }, item: '', ...set }], sides[s])));
  const plays = Array.from({ length: 30 }, (_, n) => {
    const game = new Battle({ formatid, seed: `${n + 1},2,3,4`, p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    if (formatid === 'gen9ou') game.makeChoices('team 1', 'team 1');
    game.makeChoices('move 1', 'move 1');
    const before = game.sides.map(side => side.active[0].hp), shown = game.log.length;
    game.makeChoices('move 2', 'move 1');
    const lines = extractChannelMessages(game.log.slice(shown).join('\n'), [-1])[-1], inputLog = game.inputLog.slice();
    const hpIn = (start, end) => { const line = lines.find(line => line.startsWith(start) && line.includes(end)); return line && parseInt(line.split('|')[3]); };
    const [left, own] = [hpIn('|-damage|p2a: ', ''), hpIn(tag === '[from] drain' ? '|-heal|p1a: ' : '|-damage|p1a: ', tag)];
    const turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    game.destroy();
    return { inputLog, turns, dealt: before[1] - left, by: Math.abs(own - before[0]) };
  }).filter(({ dealt, by }) => dealt > 0 && by > 0);
  const slots = [user, target].map(({ species }, s) => ({ s, i: 0, side: sides[s], name: species, max: null }));
  const amounts = [];
  for (const { inputLog, turns } of plays) {
    const at = turns[2].findIndex(line => line.includes(tag)), { hits } = await readHits({ built: { inputLog } }, slots, turns, 0, { turn: 2, index: turns[2].length });
    const share = hits.find(hit => hit.key === `2|${at}`), first = hits.find(hit => hit.key === share?.exact?.of);
    if (share) amounts.push(first.exact.amounts(1).map((dealt, i) => [dealt, share.exact.amounts(1)[i]].flat()));
  }
  assert(plays.length > 20 && amounts.length === plays.length && new Set(plays.map(({ dealt }) => dealt % 2)).size === 2, `${formatid} ${tag} ${plays.length} ${amounts.length}`);
  for (const rolls of amounts) {
    for (const { dealt, by } of plays) for (const [hit, ...given] of rolls) if (hit === dealt) assert.deepEqual([...new Set(given)], [by], `${formatid} ${tag} ${dealt}`);
  }
}
// A drain that filled its user up in a guess was cut there. It still says how much another hit, or
// the HP of another that fell to it, would have given back.
for (const [species, ability, idle, evs, wrong] of [['Suicune', 'Pressure', 'Rain Dance', [{}, { hp: 252 }], [{ spa: 252 }, { hp: 252 }]], ['Diglett', 'Sand Force', 'Hone Claws', [{}, { atk: 4 }], [{}, { hp: 252 }]]]) {
  const formatid = 'gen9ou', play = evs => {
    const teams = [{ species: 'Venusaur', ability: 'Overgrow', moves: ['Substitute', 'Giga Drain'] }, { species, ability, moves: [idle, 'Protect'] }]
      .map((set, s) => Teams.pack(checkedTeam(formatid, [{ nature: 'Serious', item: '', ...set, evs: { ...(s ? {} : { hp: 252 }), ...evs[s] } }], sides[s])));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    game.makeChoices('team 1', 'team 1');
    game.makeChoices('move 1', 'move 2');
    const [mine, theirs] = game.sides.map(side => side.active[0]), had = [mine.hp, theirs.hp];
    game.makeChoices('move 2', 'move 1');
    const inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    const seen = { inputLog, turns, by: mine.hp - had[0], hp: had[1], fell: !theirs.hp };
    game.destroy();
    return seen;
  };
  const [real, guess] = [play(evs), play(wrong)], at = real.turns[2].findIndex(line => line.includes('[from] drain'));
  const slots = ['Venusaur', species].map((name, s) => ({ s, i: 0, side: sides[s], name, max: null }));
  assert(real.fell === (species === 'Diglett') && /\|9\d\/100\|/.test(real.turns[2][at]) && /\|100\/100\|/.test(guess.turns[2][at]), `${species} ${real.turns[2][at]} ${guess.turns[2][at]}`);
  const { hits } = await readHits({ built: { inputLog: guess.inputLog } }, slots, real.turns, 0, { turn: 2, index: at, expected: real.turns[2][at], actual: guess.turns[2][at] });
  const share = hits.find(hit => hit.key === `2|${at}`), was = hits.find(hit => hit.key === share?.exact?.of);
  assert(share, `${species} ${JSON.stringify(hits.map(hit => hit.key))}`);
  const given = share.exact.amounts(was ? 236 / 299 : real.hp / guess.hp).flat(), room = share.exact.room(share.max);
  assert(given.includes(real.by) && given.some(by => by >= room[0] && by <= room[1]), `${species} ${real.by} ${given} ${room}`);
}
// Two rolls that only together print the third line of six hits stand while the rest of that turn is drawn. A play
// that starts them over takes the first roll that prints each line, and has none left for the third.
if (mine()) {
  const formatid = 'gen9doublesubers';
  const set = (species, gender, ability, moves, more = {}) => ({ species, gender, ability, moves, nature: 'Serious', evs: { hp: 252 }, item: '', ...more });
  const teams = [
    [set('Blissey', 'F', 'Natural Cure', ['Calm Mind']), set('Clefairy', 'F', 'Magic Guard', ['Calm Mind'])],
    [set('Archaludon', 'M', 'Stamina', ['Iron Defense'], { item: 'Leftovers', nature: 'Bold', evs: { hp: 216, def: 140, spe: 128 } }),
      set('Whimsicott', 'M', 'Prankster', ['Beat Up'], { nature: 'Timid', evs: { hp: 4, spa: 252, spe: 252 } }),
      set('Kingambit', 'M', 'Defiant', ['Protect']), set('Landorus', 'M', 'Sheer Force', ['Protect']), set('Ogerpon', 'F', 'Defiant', ['Protect']), set('Tornadus', 'M', 'Prankster', ['Protect'])],
  ].map((team, s) => Teams.pack(checkedTeam(formatid, team, `p${s + 1}`)));
  const battle = new Battle({ formatid, seed: '654,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  battle.makeChoices('team 12', 'team 123456');
  battle.makeChoices('move 1, move 1', 'move 1, move 1 -1');
  const observed = inTodaysLines(extractChannelMessages(battle.log.join('\n'), [0])[0]);
  battle.destroy();
  const [dropped, kept] = await Promise.all([false, true].map(settledRolls => reconstruct({ formatid, observed, channel: 0, packedTeams: teams, playerNames: ['A', 'B'],
    sampleSeed: 1, threads: 1, maxProbes: 96, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 4, stopAtMismatch: true, fixedReadings: true, directed: 0.03,
    pins: { subs: { 2: 0, 4: 0 }, turns: { 2: 1, 4: 1 }, variants: [] }, settledRolls })));
  assert.equal(dropped.report.diffs[0]?.index, 7);
  assert(kept.report.complete, JSON.stringify(kept.report.diffs[0]));
  console.log('PASS: rolls worked out for the lines of a turn stand while the rest of it is drawn.');
}

// A Counter gives back a hit its user has just taken: read from a guess with another Attack, it goes by the one
// who dealt that hit, by the same roll, also where it falls on another one that this move brought in.
for (const [formatid, one, other, next] of [
  ['gen3ou', { species: 'Snorlax', ability: 'Immunity', moves: ['Body Slam'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Counter'] }],
  ['gen9ou', { species: 'Snorlax', ability: 'Immunity', moves: ['Body Slam'] }, { species: 'Donphan', ability: 'Sturdy', moves: ['Counter'] }],
  ['gen9ou', { species: 'Dragonite', ability: 'Multiscale', moves: ['Extreme Speed'] }, { species: 'Kingambit', ability: 'Defiant', moves: ['Metal Burst'] }],
  ['gen9ou', { species: 'Raging Bolt', ability: 'Protosynthesis', moves: ['Volt Switch'] }, { species: 'Araquanid', ability: 'Water Bubble', moves: ['Mirror Coat'] },
    { species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'], evs: { hp: 252 } }],
]) {
  const stat = next ? 'spa' : 'atk', play = by => {
    const teams = [[{ ...one, evs: { hp: 252, [stat]: by } }, ...(next ? [next] : [])], [{ ...other, evs: { hp: 252, def: 252 } }]].map((team, s) => Teams.pack(checkedTeam(formatid,
      team.map(set => ({ nature: 'Serious', item: '', ...set })), sides[s])));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    if (formatid === 'gen9ou') game.makeChoices('team 12', 'team 1');
    game.makeChoices('move 1', 'move 1');
    if (next) game.makeChoices('switch 2', '');
    const inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    const [mon] = game.p1.pokemon, dealer = game.p1.pokemon.find(x => x.species.name === one.species);
    const seen = { inputLog, turns, by: mon.maxhp - mon.hp, stat: dealer.storedStats[stat] };
    game.destroy();
    return seen;
  };
  const [real, guess] = [play(252), play(0)], [dealt, at] = ['p2a', 'p1a'].map(who => real.turns[1].findIndex(line => line.startsWith(`|-damage|${who}: `)));
  const slots = [[one, ...(next ? [next] : [])], [other]].flatMap((team, s) => team.map(({ species }, i) => ({ s, i, side: sides[s], name: species, max: null })));
  const { hits } = await readHits({ built: { inputLog: guess.inputLog } }, slots, real.turns, 0, { turn: 1, index: real.turns[1].length });
  const back = hits.find(hit => hit.key === `1|${at}`), given = back?.exact?.amounts(real.stat / guess.stat).flat();
  assert(real.by > guess.by && back?.raises?.stat === stat && back.exact.of === `1|${dealt}` && given.includes(real.by), `${formatid} ${other.species} ${real.by} ${guess.by} ${given}`);
}
// Read from a guess with other stats, a hit still tells the amount of each roll at the real
// ones, and a spread is only offered where one of them leaves an HP the log allows.
for (const [formatid, attacker, defender, choice] of [
  ['gen9ou', { species: 'Garchomp', ability: 'Rough Skin', item: 'Life Orb', moves: ['Earthquake'] }, { species: 'Hippowdon', ability: 'Sand Force', moves: ['Slack Off'] }, 'move 1'],
  ['gen9ou', { species: 'Weavile', ability: 'Pressure', item: '', moves: ['Ice Shard'] }, { species: 'Suicune', ability: 'Pressure', moves: ['Calm Mind'] }, 'move 1'],
  ['gen3ou', { species: 'Snorlax', ability: 'Immunity', item: 'Leftovers', moves: ['Body Slam'] }, { species: 'Skarmory', ability: 'Keen Eye', moves: ['Spikes'] }, 'move 1'],
]) {
  const training = trainingFor(formatid), play = (atk, def) => {
    const teams = [[{ ...attacker, evs: { hp: 4, atk } }], [{ ...defender, evs: { hp: 252, def } }]].map((team, s) => Teams.pack(checkedTeam(formatid,
      team.map(set => ({ nature: 'Serious', item: '', ...set })), sides[s])));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    if (formatid === 'gen9ou') game.makeChoices('team 1', 'team 1');
    for (let n = 0; n < 2; n++) game.makeChoices(choice, 'move 1');
    const inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    game.destroy();
    return { inputLog, turns };
  };
  const slots = [attacker, defender].map(({ species }, s) => ({ s, i: 0, side: sides[s], name: species, max: null }));
  const real = play(180, 88), guess = play(0, 252), end = real.turns.length - 1;
  const [is, was] = await Promise.all([real, guess].map(async ({ inputLog }) => (await readHits({ built: { inputLog } }, slots, real.turns, 0,
    { turn: end, index: real.turns[end].length })).hits.filter(hit => hit.exact)));
  assert(is.length >= 2 && was.length === is.length, JSON.stringify([is.length, was.length, real.turns.slice(1)]));
  for (const [i, hit] of was.entries()) {
    const other = is[i], times = other.raises.value / hit.raises.value * hit.against.value / other.against.value;
    assert.deepEqual(hit.exact.amounts(times), other.exact.amounts(1), `${formatid} ${attacker.species}`);
    // Only one amount, that of the real spreads' weakest roll, is left to it.
    const least = other.exact.amounts(1).at(-1) / hit.max, exact = { ...hit.exact, room: () => [least * hit.max, least * hit.max].map(Math.round) };
    const bare = [attacker, defender].map((set, s) => [{ ...set, level: 100, nature: 'Serious', evs: { hp: s ? 252 : 4, atk: 0, def: s ? 252 : 0, spa: 0, spd: 0, spe: 0 } }]);
    const [model, one] = [new Battle({ formatid }), { ...hit, exact, takes: [least - 1 / hit.max, least + 1 / hit.max] }];
    const evs = fitHits(model, [one], bare, { training, fixed: () => true }).reduce((sets, { slot, patch }) => sets.map((x, s) => (s === slot.s ? patch.evs : x)), bare.map(([x]) => x.evs));
    const at = (s, stat) => model.statModify(model.dex.species.get(bare[s][0].species).baseStats, { ...bare[s][0], evs: evs[s], ivs: { [stat]: 31 } }, stat);
    const dealt = hit.exact.amounts(at(0, 'atk') / hit.raises.value * hit.against.value / at(1, 'def'));
    model.destroy();
    assert(dealt.includes(Math.round(least * hit.max)), `${formatid} ${attacker.species} ${dealt} ${least * hit.max}`);
  }
}
// A confused Pokemon hits itself by its own Attack over its own Defense, which says as
// much of the two as any other hit.
if (mine()) {
  const formatid = 'gen9ou', play = (atk, def) => {
    const teams = [
      [{ species: 'Dragonite', ability: 'Inner Focus', evs: { hp: 4, atk, def }, moves: ['Roost'] }],
      [{ species: 'Gengar', ability: 'Cursed Body', evs: { hp: 252 }, moves: ['Confuse Ray'] }],
    ].map((team, s) => Teams.pack(checkedTeam(formatid, team.map(set => ({ nature: 'Serious', item: '', ...set })), sides[s])));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    game.makeChoices('team 1', 'team 1');
    for (let n = 0; n < 12 && !game.log.some(line => line.includes('[from] confusion')); n++) game.makeChoices('move 1', 'move 1');
    const inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    game.destroy();
    return { inputLog, turns };
  };
  const slots = ['Dragonite', 'Gengar'].map((name, s) => ({ s, i: 0, side: sides[s], name, max: null }));
  const real = play(252, 0), guess = play(0, 252), end = real.turns.length - 1;
  const [is, was] = await Promise.all([real, guess].map(async ({ inputLog }) => (await readHits({ built: { inputLog } }, slots, real.turns, 0,
    { turn: end, index: real.turns[end].length })).hits.filter(hit => hit.exact)));
  assert.deepEqual([is.length, was.length], [1, 1], JSON.stringify(real.turns.slice(1)));
  const times = is[0].raises.value / was[0].raises.value * was[0].against.value / is[0].against.value;
  assert(times > 1.4 && was[0].raises.slot === slots[0] && was[0].against.slot === slots[0]);
  assert.deepEqual(was[0].exact.amounts(times), is[0].exact.amounts(1));
}
// A Hidden Power keeps its type while the IVs that do not ask for less are the highest, so
// that every maximum the investment gives can be found.
if (mine()) {
  const formatid = 'gen3ou', model = new Battle({ formatid }), validator = TeamValidator.get(formatid), training = { ...trainingFor(formatid), ivsOf: (set, stat) => legalIvs(validator, set, stat, 31) };
  const set = { species: 'Tyranitar', name: 'Tyranitar', level: 100, ability: 'Sand Stream', item: 'Leftovers', nature: 'Adamant', moves: ['Rock Slide', 'Hidden Power Bug'],
    evs: { hp: 252, atk: 252, def: 0, spa: 0, spd: 0, spe: 4 }, ivs: { hp: 29, atk: 30, def: 30, spa: 31, spd: 30, spe: 31 } }, slot = { s: 0, i: 0, side: 'p1', name: 'Tyranitar', max: null };
  const found = fitHits(model, [], [[set], []], { training, fixed: () => true, health: true, chains: [{ slot, max: 402, body: 'Tyranitar', items: [] }], unshown: () => max => Number(max !== 404) });
  const { evs, ivs } = found[0].patch, type = model.dex.getHiddenPower(ivs).type;
  model.destroy();
  assert.deepEqual([found.unfit, evs.hp, ivs.hp, type], [0, 252, 31, 'Bug'], JSON.stringify(found));
}
// Showdown gives one with the highest IVs everywhere those that its Hidden Power needs, so 116 EVs make a maximum of 359 here, not 360.
if (mine()) {
  const formatid = 'gen3ou', model = new Battle({ formatid }), validator = TeamValidator.get(formatid), base = trainingFor(formatid);
  const training = { ...base, ivsOf: (set, stat) => legalIvs(validator, set, stat, 31), settled: set => ({ ...set, ivs: ivsLeftOpen(validator, set, 31) || set.ivs }) };
  const highest = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, set = { species: 'Salamence', name: 'Salamence', level: 100, ability: 'Intimidate', item: 'Leftovers', nature: 'Adamant',
    moves: ['Dragon Dance', 'Hidden Power Flying'], evs: { hp: 64, atk: 252, def: 0, spa: 0, spd: 0, spe: 140 }, ivs: highest }, slot = { s: 0, i: 0, side: 'p1', name: 'Salamence', max: null };
  const found = fitHits(model, [], [[set], []], { training, fixed: () => true, health: true, chains: [{ slot, max: 346, body: 'Salamence', items: [] }], unshown: () => max => Number(max !== 360) });
  const { evs, ivs } = found[0].patch;
  model.destroy();
  assert.deepEqual([found.unfit, evs.hp, ivs], [0, 120, { hp: 30, atk: 30, def: 30, spa: 30, spd: 30, spe: 31 }], JSON.stringify(found));
  assert.equal(ivsLeftOpen(validator, { ...set, ivs }, 31), undefined);
  assert.equal(ivsLeftOpen(validator, { ...set, moves: ['Dragon Dance'] }, 31), undefined);
}
// The event a Raging Bolt comes from leaves each of its IVs at 20, or at 31 by training.
if (mine()) {
  const formatid = 'gen9ou', validator = TeamValidator.get(formatid), training = { ...trainingFor(formatid), ivsOf: (set, stat) => legalIvs(validator, set, stat, 31) }, model = new Battle({ formatid });
  const set = { species: 'Raging Bolt', name: 'Raging Bolt', level: 100, ability: 'Protosynthesis', item: 'Leftovers', nature: 'Modest', moves: ['Thunderclap'], evs: { hp: 0, atk: 0, def: 0, spa: 252, spd: 4, spe: 252 } };
  const slot = { s: 0, i: 0, side: 'p1', name: 'Raging Bolt', max: null };
  const all = Array.from({ length: 8 }, (_, seed) => fitHits(model, [], [[set], []], { training, fixed: () => true, health: true, seed, chains: [{ slot, max: 391, body: 'Raging Bolt', items: [] }], unshown: () => max => Number(max > 387) }));
  model.destroy();
  for (const found of all) assert(!found.unfit && found[0].patch.ivs.hp === 20 && !validator.validateSet({ ...set, ...found[0].patch }, {}), JSON.stringify(found));
}
// Slower than one is without any investment it gets by whole IVs, also from the few points that a spread has left over.
if (mine()) {
  const formatid = 'gen9ou', training = trainingFor(formatid), model = new Battle({ formatid }), slot = { s: 0, i: 0, side: 'p1', name: 'Tyranitar', max: null };
  const set = { species: 'Tyranitar', name: 'Tyranitar', level: 100, ability: 'Sand Stream', item: 'Leftovers', nature: 'Adamant', moves: ['Rock Slide'], evs: { hp: 246, atk: 252, def: 4, spa: 0, spd: 0, spe: 6 } };
  const all = Array.from({ length: 20 }, (_, seed) => fitHits(model, [], [[set], []], { training, fixed: () => true, health: true, seed, chains: [{ slot, max: 402, body: 'Tyranitar', items: [] }], unshown: () => max => Number(max !== 404),
    paces: [{ fast: { by: 1, value: 150 }, slow: { slot, by: 1, value: 159, species: 'Tyranitar' } }] }));
  model.destroy();
  for (const found of all) assert(!found.unpaced && Object.values(found[0].patch.ivs || {}).every(Number.isInteger), JSON.stringify(found));
}
// Where the points a hit needs are in Speed, they can come from there, as far as whoever the
// log shows to be slower stays slower.
if (mine()) {
  const formatid = 'gen9ou', training = trainingFor(formatid), play = (evs) => {
    const teams = [
      [{ species: 'Dragonite', ability: 'Inner Focus', evs, moves: ['Outrage'] }],
      [{ species: 'Hippowdon', ability: 'Sand Force', evs: { hp: 252, def: 252 }, moves: ['Ice Fang'] }],
    ].map((team, s) => Teams.pack(checkedTeam(formatid, team.map(set => ({ nature: 'Serious', item: '', ...set })), sides[s])));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    game.makeChoices('team 1', 'team 1');
    game.makeChoices('move 1', 'move 1');
    const inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    game.destroy();
    return { inputLog, turns };
  };
  const slots = [{ s: 0, i: 0, side: 'p1', name: 'Dragonite', max: null }, { s: 1, i: 0, side: 'p2', name: 'Hippowdon', max: null, pinned: true }];
  const bare = evs => ({ hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0, ...evs });
  const real = play({ hp: 252, atk: 252 }), end = real.turns.length - 1, guess = { hp: 252, atk: 4, spe: 252 };
  const read = await readHits({ built: { inputLog: play(guess).inputLog } }, slots, real.turns, 0, { turn: end, index: real.turns[end].length });
  const own = read.paces.filter(({ fast, slow }) => fast.slot === slots[0] && slow.slot === slots[1]);
  assert.equal(own.length, 1, JSON.stringify(read.paces));
  const sets = [[{ species: 'Dragonite', level: 100, nature: 'Serious', evs: bare(guess) }], [{ species: 'Hippowdon', level: 100, nature: 'Serious', evs: bare({ hp: 252, def: 252 }) }]];
  const model = new Battle({ formatid }), fit = paces => fitHits(model, read.hits, sets, { training, fixed: () => true, paces });
  // As much of it as the roll shown needs has to be in Attack, whatever that leaves for Speed.
  const strong = read.hits.find(hit => hit.raises.slot === slots[0]);
  strong.takes = [strong.top / strong.max * 1.2, strong.takes[1] * 1.3];
  delete strong.exact;
  const [held, free] = [fit(), fit(read.paces)];
  // A maximum the caller sets stays, and the rest pays for it.
  const bulky = [[{ ...sets[0][0], evs: bare({ hp: 4, atk: 252, spe: 252 }) }], sets[1]];
  const [{ patch: set }] = fitHits(model, read.hits, bulky, { training, fixed: () => true, health: true, paces: read.paces, maxima: new Map([[slots[0], 128]]) });
  assert(set.evs.hp === 128 && Object.values(set.evs).reduce((sum, v) => sum + v) <= training.budget, JSON.stringify(set));
  // Where one maximum in 64 prints every line, it goes straight to that one though no hit names it.
  const likely = { training, fixed: () => true, health: true, paces: read.paces, unshown: slot => max => Number(slot === slots[0] && max !== 361) };
  for (let seed = 1; seed <= 8; seed++) {
    const found = fitHits(model, read.hits, sets, { ...likely, seed, steps: 1500 }), { hp } = found.find(({ slot }) => slot === slots[0]).patch.evs;
    assert(hp === 152 && found.unfit === 0, `${seed}: ${hp} ${found.unfit}`);
  }
  const { evs } = free.find(({ slot }) => slot === slots[0]).patch, spe = model.statModify(model.dex.species.get('Dragonite').baseStats, { ...sets[0][0], evs, ivs: { spe: 31 } }, 'spe');
  model.destroy();
  assert(held.unfit > 0 && free.unfit === 0, JSON.stringify([held, held.unfit, free, free.unfit]));
  assert(evs.spe < 252 && spe >= own[0].slow.by * own[0].slow.value, JSON.stringify(evs));
}
// The order of two equally fast ones is drawn again before the first of them acts. Only the last one shows.
if (mine()) {
  for (let seed = 1; seed <= 6; seed++) {
    const formatid = 'gen9ou', slots = ['Zapdos', 'Charizard'].map((name, s) => ({ s, i: 0, side: sides[s], name, max: null }));
    const [one, other] = [['Zapdos', 'Static'], ['Charizard', 'Blaze']].map(([species, ability], s) => Teams.pack(checkedTeam(formatid, [{ species, ability, nature: 'Serious', item: '', evs: { hp: 4 }, moves: ['Protect', 'Substitute'] }], sides[s])));
    const game = new Battle({ formatid, seed: `${seed},2,3,4`, p1: { name: 'A', team: one }, p2: { name: 'B', team: other } });
    for (const choice of ['team 1', 'move 2', 'move 1', 'move 2']) game.makeChoices(choice, choice);
    const inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    game.destroy();
    for (const turn of [1, 2, 3]) {
      const { paces } = await readHits({ built: { inputLog } }, slots, turns, 0, { turn, index: turns[turn].length });
      const shown = turns.slice(1, turn + 1).map(lines => lines.find(line => line.startsWith('|move|')).split('|')[2].slice(5));
      assert.deepEqual(new Set(paces.map(({ fast }) => fast.slot.name)), new Set(shown), `${seed} ${turn}`);
    }
  }
  console.log('PASS: only the last order of two equally fast ones shows.');
}
// Leftovers and burns between two hits leave few whole numbers of HP that print every line.
// Read from a guess with another maximum, they still leave the real ones.
if (mine()) {
  const formatid = 'gen9ou', play = hp => {
    const teams = [
      [{ species: 'Snorlax', ability: 'Thick Fat', item: 'Leftovers', evs: { hp, def: 128 }, moves: ['Curse'] }],
      [{ species: 'Ninetales', ability: 'Flash Fire', evs: { hp: 252 }, moves: ['Will-O-Wisp', 'Flamethrower', 'Calm Mind'] }],
    ].map((team, s) => Teams.pack(checkedTeam(formatid, team.map(set => ({ nature: 'Serious', item: '', ...set })), sides[s])));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    game.makeChoices('team 1', 'team 1');
    for (const move of [2, 1, 3, 3, 2, 3, 2]) game.makeChoices('move 1', `move ${move}`);
    const inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    const max = game.p1.pokemon[0].maxhp;
    game.destroy();
    return { inputLog, turns, max };
  };
  const slots = ['Snorlax', 'Ninetales'].map((name, s) => ({ s, i: 0, side: sides[s], name, max: null }));
  const real = play(156), guess = play(4), end = real.turns.length - 1;
  const [is, was] = await Promise.all([real, guess].map(async ({ inputLog }) => (await readHits({ built: { inputLog } }, slots, real.turns, 0,
    { turn: end, index: real.turns[end].length })).hits.filter(hit => hit.exact)));
  assert(is.length >= 3 && was.length === is.length, JSON.stringify(real.turns.slice(1)));
  for (const [i, hit] of was.entries()) {
    const room = hit.exact.room(real.max), rolls = is[i].exact.amounts(1);
    assert.deepEqual(room, is[i].exact.room(real.max), hit.key);
    assert(rolls.some(x => x >= room[0] && x <= room[1]) && room[1] - room[0] <= 5, `${hit.key} ${room} ${rolls}`);
  }
  // Some maxima print none of it.
  const none = Array.from({ length: 64 }, (_, k) => 461 + k).filter(max => was.some(hit => !hit.exact.room(max)));
  assert(none.length > 0 && none.length < 64 && !none.includes(real.max), `${none}`);
}
// A Leech Seed heal one percent off is the two maxima, down to the whole numbers of HP
// that print each line: the share of those maxima can still sit inside the percentages.
if (mine()) {
  const formatid = 'gen3ou', play = hp => {
    const teams = [
      [{ species: 'Celebi', ability: 'Natural Cure', item: 'Leftovers', nature: 'Calm', evs: { hp, spd: 252 }, moves: ['Leech Seed', 'Recover', 'Calm Mind'] }],
      [{ species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', nature: 'Modest', evs: { hp: 252, spa: 252 }, moves: ['Ice Beam', 'Soft-Boiled', 'Seismic Toss'] }],
    ].map((team, s) => Teams.pack(checkedTeam(formatid, team, sides[s])));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    for (const both of [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 1']]) game.makeChoices(...both);
    const inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    const max = game.p1.pokemon[0].maxhp, gained = [];
    let had = 0;
    for (const line of extractChannelMessages(game.log.join('\n'), [-1])[-1]) {
      if (!/^\|-(damage|heal)\|p1a: Celebi\|/.test(line)) continue;
      const hp = parseInt(line.split('|')[3]);
      if (line.includes('[silent]')) gained.push(hp - had);
      had = hp;
    }
    game.destroy();
    return { inputLog, turns, max, gained };
  };
  const slots = ['Celebi', 'Blissey'].map((name, s) => ({ s, i: 0, side: sides[s], name, max: null }));
  const real = play(72), guess = play(80), end = real.turns.length - 1;
  const silent = turns => turns.flat().findLast(line => line.includes('[silent]'));
  assert.notEqual(silent(real.turns), silent(guess.turns));
  const [is, was] = await Promise.all([real, guess].map(async ({ inputLog }) => (await readHits({ built: { inputLog } }, slots, real.turns, 0,
    { turn: end, index: real.turns[end].length })).hits.filter(hit => hit.gained)));
  assert(is.length >= 2 && was.length === is.length, JSON.stringify([is.length, was.length, real.turns.slice(1)]));
  for (const [i, hit] of was.entries()) {
    const room = hit.exact?.room(real.max);
    assert(room && real.gained[i] >= room[0] && real.gained[i] <= room[1], `${hit.key} ${room} without ${real.gained[i]} of ${real.max}`);
  }
  const last = was.at(-1), other = last.exact?.room(guess.max);
  assert(other && !(last.top >= other[0] && last.top <= other[1]), `${last.key} ${other} still allows ${last.top} of ${guess.max}`);
  console.log('PASS: a Leech Seed heal is read by the whole numbers of HP that print each line.');
}
// A hit that reads no stat and throws no damage roll, Seismic Toss, still tells the
// target's maximum by the whole numbers of HP that print the line.
if (mine()) {
  const formatid = 'gen3ou', play = hp => {
    const teams = [
      [{ species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Seismic Toss', 'Soft-Boiled'] }],
      [{ species: 'Claydol', ability: 'Levitate', item: 'Leftovers', nature: 'Bold', evs: { hp, def: 252 }, moves: ['Earthquake', 'Rest'] }],
    ].map((team, s) => Teams.pack(checkedTeam(formatid, team, sides[s])));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    game.makeChoices('move 1', 'move 1');
    const inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
    const max = game.p2.pokemon[0].maxhp;
    const secret = extractChannelMessages(game.log.join('\n'), [-1])[-1];
    const at = secret.findIndex(entry => entry.startsWith('|-damage|p2a: Claydol|'));
    const hit = max - parseInt(secret[at].split('|')[3]);
    const line = turns[1].find(entry => entry.startsWith('|-damage|p2a: Claydol|'));
    game.destroy();
    return { inputLog, turns, max, hit, line };
  };
  const slots = ['Blissey', 'Claydol'].map((name, s) => ({ s, i: 0, side: sides[s], name, max: null }));
  const real = play(252), guess = play(4), end = real.turns.length - 1;
  assert.notEqual(real.line, guess.line);
  const found = (await readHits({ built: { inputLog: guess.inputLog } }, slots, real.turns, 0,
    { turn: end, index: real.turns[end].length })).hits.find(hit => hit.target === slots[1] && !hit.raises && !hit.against);
  const room = found?.exact?.room(real.max), other = found?.exact?.room(guess.max);
  assert(room && real.hit >= room[0] && real.hit <= room[1], `${found?.key} ${room} without ${real.hit} of ${real.max}`);
  assert(other && !(found.top >= other[0] && found.top <= other[1]), `${found?.key} ${other} still allows ${found?.top} of ${guess.max}`);
  console.log('PASS: a hit of a fixed amount is read by the whole numbers of HP that print the line.');
}
// What Leech Seed gives goes by the HP of whoever it takes it from, a move heals to the nearest
// whole number, 11 of 178 is a sixteenth cut down, and Toxic takes that a number of times:
// under another maximum on either side the real HP stays possible.
for (const [formatid, name, teams, wrong, choices, seed] of [
  ['gen9ou', 'Leech Seed', [[{ species: 'Venusaur', ability: 'Overgrow', evs: { hp: 156, def: 252 }, moves: ['Leech Seed', 'Growth'] }],
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: { hp: 252 }, moves: ['Bulldoze'] }]], [{ hp: 4, def: 252 }, { spd: 252 }], [[1, 1], [2, 1], [2, 1], [2, 1]], '2,2,3,4'],
  ...[[100, 4], [252, 28], [204, 60]].map(([hp, wrong]) => ['gen9ou', 'Life Dew', [[{ species: 'Milotic', level: 50, ability: 'Marvel Scale', evs: { hp, def: 252, spe: 1 }, moves: ['Life Dew', 'Haze'] }],
    [{ species: 'Garchomp', level: 50, ability: 'Rough Skin', evs: { hp: 252, spe: 1 }, moves: ['Earthquake', 'Sandstorm', 'Protect'] }]], [{ hp: wrong, def: 252, spe: 1 }, { hp: 252, spe: 1 }], [[2, 1], [2, 1], [1, 2], [1, 3], [2, 1]], '1,2,3,4']),
  ...[[100, 4], [252, 28], [204, 60]].map(([hp, wrong]) => ['gen9ou', 'Toxic', [[{ species: 'Milotic', level: 50, ability: 'Marvel Scale', evs: { hp, def: 252, spe: 1 }, moves: ['Haze'] }],
    [{ species: 'Gliscor', level: 50, ability: 'Hyper Cutter', evs: { hp: 252, spe: 1 }, moves: ['Bulldoze', 'Toxic', 'Protect'] }]], [{ hp: wrong, def: 252, spe: 1 }, { hp: 252, spe: 1 }],
  [[1, 2], [1, 1], [1, 3], [1, 1], [1, 3], [1, 1]], '1,2,3,4']),
]) {
  const play = evs => {
    const packed = teams.map((team, s) => Teams.pack(checkedTeam(formatid, team.map(set => ({ nature: 'Serious', item: '', ...set, evs: evs?.[s] || set.evs })), sides[s])));
    const game = new Battle({ formatid, seed, p1: { name: 'A', team: packed[0] }, p2: { name: 'B', team: packed[1] } });
    game.makeChoices('team 1', 'team 1');
    const took = [];
    for (const moves of choices) game.makeChoices(...moves.map(move => `move ${move}`));
    const inputLog = game.inputLog.slice(), [secret, open] = [1, 0].map(channel => battleLines(extractChannelMessages(game.log.join('\n'), [channel])[channel]));
    let had = game.p1.pokemon[0].maxhp;
    for (const line of secret.filter(line => /^\|-(damage|heal)\|p1a/.test(line))) {
      const hp = parseInt(line.split('|')[3]);
      if (line.startsWith('|-damage|') && !line.includes('[from]')) took.push(had - hp);
      had = hp;
    }
    const max = game.p1.pokemon[0].maxhp;
    game.destroy();
    return { inputLog, turns: splitTurns(open), max, took };
  };
  const slots = teams.map(([{ species }], s) => ({ s, i: 0, side: sides[s], name: species, max: null }));
  const real = play(), guess = play(wrong), end = real.turns.length - 1;
  const { hits, chains } = await readHits({ built: { inputLog: guess.inputLog } }, slots, real.turns, 0, { turn: end, index: real.turns[end].length });
  const exact = hits.filter(hit => hit.exact && !hit.gained);
  assert(exact.length === real.took.length && exact.length >= 2, `${name} ${exact.length} ${real.took}`);
  for (const [i, hit] of exact.entries()) {
    const room = hit.exact.room(real.max);
    assert(room && real.took[i] >= room[0] && real.took[i] <= room[1], `${name} ${hit.key}: ${room} without ${real.took[i]} of ${real.max}`);
  }
  // Nor does any line of theirs come off when the HP is followed from hit to hit.
  const model = new Battle({ formatid }), sets = teams.map((team, s) => checkedTeam(formatid, team.map(set => ({ nature: 'Serious', item: '', ...set })), sides[s]));
  const { unfit } = fitHits(model, hits, sets, { training: trainingFor(formatid), fixed: () => false, health: true, chains, steps: 0 });
  model.destroy();
  assert(chains.length >= 1 && unfit === 0, `${name} ${unfit} of ${chains.length}`);
}
// Two hits can each fit by themselves where no HP goes through both: 20 of 138 leave 118, from
// which no 104 leaves the 15 shown. Off the 119 that 19 leave, it does.
if (mine()) {
  const formatid = 'gen9ou', model = new Battle({ formatid }), slots = ['Garchomp', 'Toxapex'].map((name, s) => ({ s, i: 0, side: sides[s], name, max: null, pinned: s === 1 }));
  const sets = slots.map(({ name: species }) => [{ species, level: 100, nature: 'Serious', evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 } }]);
  const hit = (key, took, room) => ({ key, target: slots[1], max: 157, raises: { slot: slots[0], stat: 'atk', species: null, value: 296 }, against: null, top: took, low: 1,
    takes: [(took - 2) / 157, (took + 2) / 157], exact: { room: () => room, amounts: () => Array(16).fill(took) } });
  const at = (from, to = from + 1) => [from / 157, (to - 0.01) / 157];
  const chains = [{ slot: slots[1], max: 157, body: 'Toxapex', items: [{ shown: at(138) }, { key: '1|1', shown: at(118, 120) }, { key: '2|1', shown: at(15) }] }];
  const unfit = (first, chains) => fitHits(model, [hit('1|1', first, [18, 20]), hit('2|1', 104, [103, 105])], sets, { training: trainingFor(formatid), fixed: () => true, chains, steps: 0 }).unfit;
  assert.deepEqual([unfit(20), unfit(20, chains), unfit(19, chains)], [0, 1, 0]);
  model.destroy();
}
// A Terapagos takes a forme with more HP as it enters. Under any investment the solver asks
// for the windows of that one's maximum, never for one of the forme it was brought in.
if (mine()) {
  const formatid = 'gen9championsnationaldex', training = trainingFor(formatid);
  const teams = [[{ species: 'Terapagos', ability: 'Tera Shift', evs: { hp: 5, def: 20 }, moves: ['Calm Mind'] }], [{ species: 'Garchomp', ability: 'Rough Skin', evs: { atk: 20 }, moves: ['Dragon Claw'] }]]
    .map((team, s) => checkedTeam(formatid, team.map(set => ({ nature: 'Serious', item: '', ...set })), sides[s]));
  const [p1, p2] = teams.map((team, s) => ({ name: 'AB'[s], team: Teams.pack(team) })), game = new Battle({ formatid, seed: '1,2,3,4', p1, p2 });
  game.makeChoices('team 1', 'team 1');
  for (let n = 0; n < 3; n++) game.makeChoices('move 1', 'move 1');
  const { maxhp, set, species } = game.p1.pokemon[0], brought = game.dex.species.get(set.species), least = hpAt(game, species, set, 0);
  const slots = teams.map(([{ species: name }], s) => ({ s, i: 0, side: sides[s], name, max: null }));
  const turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0])), end = turns.length - 1;
  const { hits } = await readHits({ built: { inputLog: game.inputLog } }, slots, turns, 0, { turn: end, index: turns[end].length }), asked = new Set();
  assert(hits.length === 3 && hits.every(hit => hit.max === maxhp) && hpAt(game, brought, set, set.evs.hp) < maxhp, `${hits.length} ${maxhp}`);
  for (const hit of hits) { const { room } = hit.exact; hit.exact.room = max => { asked.add(max); return room(max); }; }
  fitHits(game, hits, teams, { training, fixed: () => false, health: true });
  assert(asked.has(maxhp) && asked.size > 5 && Math.min(...asked) === least, `${[...asked]} ${least}`);
  game.destroy();
}
// A drain and a recoil come from the same roll as the hit before them: only rolls that explain
// both lines count, whatever the spreads they were read from.
for (const [user, move] of [
  [{ species: 'Venusaur', ability: 'Overgrow', evs: { spa: 252, hp: 4 } }, 'Giga Drain'],
  [{ species: 'Staraptor', ability: 'Intimidate', evs: { atk: 252, hp: 4 } }, 'Brave Bird'],
]) {
  const formatid = 'gen9ou', training = trainingFor(formatid), play = (evs) => {
    const teams = [[{ ...user, ...evs && { evs }, moves: [move] }], [{ species: 'Garchomp', ability: 'Rough Skin', evs: { hp: 252, spd: 4 }, moves: ['Bulldoze'] }]]
      .map((team, s) => Teams.pack(checkedTeam(formatid, team.map(set => ({ nature: 'Serious', item: '', ...set })), sides[s])));
    const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    game.makeChoices('team 1', 'team 1');
    game.makeChoices('move 1', 'move 1');
    game.makeChoices('move 1', 'move 1');
    const inputLog = game.inputLog.slice(), [secret, open] = [1, 0].map(channel => battleLines(extractChannelMessages(game.log.join('\n'), [channel])[channel]));
    const { maxhp } = game.p1.pokemon[0];
    game.destroy();
    let had = maxhp;
    const moved = secret.filter(line => /^\|-(damage|heal)\|p1a/.test(line)).flatMap(line => {
      const by = parseInt(line.split('|')[3]) - had;
      had += by;
      return /\[from\] (drain|Recoil)/.test(line) ? [Math.abs(by)] : [];
    });
    return { inputLog, turns: splitTurns(open), moved, maxhp };
  };
  const slots = [user.species, 'Garchomp'].map((name, s) => ({ s, i: 0, side: sides[s], name, max: null, pinned: s === 1 }));
  const stat = Object.keys(user.evs)[0], wrong = { hp: 252, [stat]: 100 }, real = play(), end = real.turns.length - 1;
  const { hits } = await readHits({ built: { inputLog: play(wrong).inputLog } }, slots, real.turns, 0, { turn: end, index: real.turns[end].length });
  const drains = hits.filter(hit => hit.exact?.of);
  assert(drains.length && drains.length === real.moved.length, `${move} ${drains.length} ${real.moved}\n${real.turns.slice(1).flat().join('\n')}`);
  const bare = evs => ({ hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0, ...evs });
  const setOf = evs => ({ species: user.species, level: 100, nature: 'Serious', evs: bare(evs) });
  const model = new Battle({ formatid }), statOf = evs => model.statModify(model.dex.species.get(user.species).baseStats, { ...setOf(evs), ivs: { [stat]: 31 } }, stat);
  for (const [i, hit] of drains.entries()) {
    const room = hit.exact.room(real.maxhp), all = hit.exact.amounts(statOf(user.evs) / statOf(wrong)).flat();
    assert(room && real.moved[i] >= room[0] && real.moved[i] <= room[1] && all.includes(real.moved[i]), `${move} ${room} ${all} without ${real.moved[i]}`);
    assert(hits.some(({ key, exact }) => key === hit.exact.of && exact), `${move} ${hit.exact.of}`);
  }
  // The real spread explains every line, and no other roll of the hit has to.
  const pay = fitHits(model, hits, [[setOf(user.evs)], [{ species: 'Garchomp', level: 100, nature: 'Serious', evs: bare({ hp: 252, spd: 4 }) }]], { training, fixed: () => true, health: true, near: true, steps: 0 });
  model.destroy();
  assert.equal(pay.unfit, 0, JSON.stringify(real.turns.slice(1)));
}
// What changes a hit at its end (Life Orb) is asked after the log says how effective it is.
for (const [species, ability, effective] of [['Heatran', 'Flash Fire', true], ['Snorlax', 'Thick Fat', false]]) {
  const formatid = 'gen9ou', teams = [
    [{ species, ability, moves: ['Rest'] }],
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Bulldoze'] }],
  ].map((team, s) => Teams.pack(checkedTeam(formatid, team.map(set => ({ nature: 'Serious', evs: { hp: 252 }, item: '', ...set })), sides[s])));
  const game = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
  game.makeChoices('team 1', 'team 1');
  game.makeChoices('move 1', 'move 1');
  const inputLog = game.inputLog.slice(), turns = splitTurns(battleLines(extractChannelMessages(game.log.join('\n'), [0])[0]));
  game.destroy();
  const index = turns[1].findIndex(line => line.startsWith('|-damage|')), line = turns[1][index];
  assert.equal(turns[1][index - 1].startsWith('|-supereffective|'), effective, turns[1].join('\n'));
  const slots = [species, 'Garchomp'].map((name, s) => ({ s, i: 0, side: sides[s], name, max: null }));
  const { readings, equipment } = await statHints({ built: { inputLog }, score: [1, index, -1] }, slots, 0, { turn: 1, index, expected: line, actual: line }, false);
  const read = readings(slots[0]).find(x => x.by === slots[1]);
  assert(equipment.get('p2:0').get(read.at).has('ModifyDamage'), `${species} ${[...equipment.get('p2:0').keys()]} ${read.at}`);
}
if (mine()) {
  // 45 of 200 leaves a point too many for the heal after it: only 46 prints both.
  const die = { i: 7, mark: '|turn|1', from: 16, to: -1, value: 10, at: 3 };
  const hit = { rolledAt: 3, base: 50, rolled: 45, roll: 0.9, amount: 45, hp: 200 };
  const start = { who: 'p1 A', now: 200, max: 200, room: [1, 1] };
  const taken = { who: 'p1 A', now: 155, max: 200, room: [0.76, 0.78], last: start, hit };
  const healed = { who: 'p1 A', now: 167, max: 200, room: [0.8275, 0.83], last: taken };
  const one = fittingRolls([start, taken, healed], [die]);
  assert.deepEqual([Math.floor(50 * (100 - one.subs[7]) / 100), one.turns], [46, { 7: '|turn|1' }]);
  // The same where what Showdown did to the hit on its way cannot be followed.
  const lost = { ...hit, raw: 50, steps: [{ value: 1e6, made: 1e6, apply: x => x }], reads: [] };
  assert.equal(fittingRolls([start, { ...taken, hit: lost }, healed], [die]).subs[7], one.subs[7]);
  // A third of the hit back as recoil: 15 leaves 85, and 86 needs at most 44 cut down
  // or 43 rounded. A play that refuses the first, or an amount cut down, tells which.
  const other = { who: 'p2 B', now: 100, max: 100, room: [1, 1] };
  const recoil = { who: 'p2 B', now: 85, max: 100, room: [0.86, 0.87], last: other, shared: { hit, part: 1 / 3, sign: -1 } };
  const back = [start, other, { ...taken, room: [0.76, 0.8] }, recoil], rolled = refused => fittingRolls(back, [die], new Set(refused)).subs[7];
  assert.deepEqual([rolled([]), rolled(['7 11', '7 12'])], [11, 13]);
  assert.equal(fittingRolls([start, taken], [die]), null);
  // Half of a hit given to the one that dealt it. The one it hit needs 43 or less, and
  // the other then needs a weaker hit of its own before that, whichever comes first.
  const drained = { ...taken, room: [0.785, 0.8] }, early = { i: 3, mark: '|turn|1', from: 16, to: -1, value: 0, at: 1 };
  const dealt = { rolledAt: 1, base: 30, rolled: 30, roll: 1, amount: 30, hp: 100 };
  const hurt = { who: 'p2 B', now: 70, max: 100, room: [0.7, 0.75], last: other, hit: dealt };
  const fed = { who: 'p2 B', now: 92, max: 100, room: [0.92, 0.93], last: hurt, shared: { hit, part: 22 / 45, sign: 1 } };
  const both = fittingRolls([start, other, hurt, drained, fed], [early, die]);
  assert(both.subs[7] > 12 && both.subs[3] > 0, JSON.stringify(both));
  // It gives nothing where no roll suits both, or where a play refused them all.
  assert.equal(fittingRolls([start, other, { ...hurt, room: [0.7, 0.7] }, drained, fed], [early, die]), null);
  assert.deepEqual([['7 7'], ['7 7', '7 8']].map(refused => fittingRolls([start, taken, healed], [die], new Set(refused))?.subs[7]), [8, undefined]);
}
// The spreads and the rolls behind a battle, solved from one played with others.
if (mine()) {
  const training = trainingFor('gen9ou'), bare = evs => ({ hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0, ...evs });
  // Two Pokemon that make these choices, and what readHits makes of them against the lines of another battle.
  const duel = (pair, choices, { formatid = 'gen9ou', seed = '1,2,3,4', bench = [] } = {}) => {
    const teams = pair.map((set, s) => Teams.pack(checkedTeam(formatid, [set, ...bench].map(set => ({ nature: 'Serious', item: '', ...set, evs: bare(set.evs) })), sides[s])));
    const game = new Battle({ formatid, seed, p1: { name: 'A', team: teams[0] }, p2: { name: 'B', team: teams[1] } });
    if (game.requestState === 'teampreview') game.makeChoices('team 1', 'team 1');
    for (const both of choices) if (!game.ended) game.makeChoices(...both);
    const observed = extractChannelMessages(game.log.join('\n'), [0])[0], inputLog = game.inputLog.slice(), maxima = game.sides.map(side => side.pokemon[0].maxhp);
    game.destroy();
    const turns = splitTurns(battleLines(observed)), sets = teams.map(team => Teams.unpack(team).map(set => ({ ...set, species: set.species || set.name, name: set.name || set.species, nature: set.nature || 'Serious', level: set.level || 100 })));
    const slots = sets.map(([{ name }], s) => ({ s, i: 0, side: sides[s], name, max: null })), end = turns.length - 1;
    const read = (against = turns, diff = { turn: against.length - 1, index: against.at(-1).length }) => readHits({ built: { inputLog } }, slots, against, 0, diff);
    return { formatid, observed, inputLog, maxima, turns, sets, slots, end, read };
  };
  const again = (move, n) => Array.from({ length: n }, () => move);
  // A Choice Band under Intimidate, against a Defense that goes up: at other stats each roll
  // takes what Showdown deals there, down to the point.
  {
    const play = (atk, def) => duel([
      { species: 'Weavile', ability: 'Pressure', item: 'Choice Band', evs: { atk, spe: 4 }, moves: ['Brick Break'] },
      { species: 'Incineroar', ability: 'Intimidate', evs: { hp: 252, def }, moves: ['Bulk Up', 'Will-O-Wisp'] },
    ], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 1']]);
    const { hits } = await play(0, 0).read();
    assert(hits.length > 1, JSON.stringify(hits.map(hit => hit.key)));
    for (const [atk, def] of [[4, 0], [36, 4], [68, 100], [132, 28], [252, 252], [244, 156]]) {
      const real = await play(atk, def).read();
      for (const hit of hits) {
        const is = real.hits.find(({ key }) => key === hit.key), stats = is && [is.raises.value, is.against.value];
        if (is) assert.deepEqual(hit.exact.amounts(stats[0] / stats[1] * hit.against.value / hit.raises.value, stats), is.exact.amounts(1), `${atk} ${def} ${hit.key}`);
      }
    }
  }
  // Rolls for other sets: weak hits, half of the HP left and heals, under another maximum. The
  // first play with them keeps them all and gets past the line that was wrong.
  for (const [seed, choices] of [['1,2,3,4', [1, 1, 2, 1, 1, 2, 1]], ['1,2,3,7', [1, 2, 1, 1, 2, 1, 1]]]) {
    const play = (atk, hp, def) => duel([
      { species: 'Pachirisu', ability: 'Volt Absorb', evs: { atk, spe: 252 }, moves: ['Quick Attack', 'Super Fang'] },
      { species: 'Snorlax', ability: 'Thick Fat', item: 'Leftovers', evs: { hp, def }, moves: ['Curse', 'Rest'] },
    ], choices.map(n => [`move ${n}`, 'move 1']), { seed });
    const real = play(252, 252, 4), guess = play(248, 120, 100), { formatid, observed, turns, slots, sets } = real, model = new Battle({ formatid });
    const rebuild = (sets, pins, maxProbes = 96) => reconstruct({ formatid, observed, channel: 0, packedTeams: sets.map(team => Teams.pack(team)), playerNames: ['A', 'B'],
      sampleSeed: 1, threads: 1, maxProbes, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 4, stopAtMismatch: true, fixedReadings: true, pins });
    const built = await rebuild(guess.sets), diff = built.report.diffs[0] || { turn: real.end, index: turns.at(-1).length };
    const read = await readHits({ built }, slots, turns, 0, diff), rolls = rollsFor(model, read, built.dice, sets, guess.sets, training);
    model.destroy();
    const { pins } = built, other = await rebuild(sets, { ...pins, turns: { ...pins.turns, ...rolls?.turns }, subs: { ...pins.subs, ...rolls?.subs } }), [at] = other.report.diffs;
    assert(rolls && Object.entries(rolls.subs).every(([i, face]) => other.pins.subs[i] === face), JSON.stringify([rolls, other.pins.subs]));
    assert(!at || at.turn > diff.turn || at.turn === diff.turn && at.index > diff.index, JSON.stringify([diff, at]));
  }
  const fit = ({ formatid, sets }, { hits, paces, ranks, chains, splits }, options) => {
    const model = new Battle({ formatid });
    try { return fitHits(model, hits, sets, { training, fixed: () => true, ranks, paces, chains, splits, ...options }); } finally { model.destroy(); }
  };
  // A Pain Split leaves both with half of what they had together. What each shows after it says more
  // of the rolls before it, and of the two maxima, than either says alone.
  {
    const play = (seed) => duel([
      { species: 'Weezing', ability: 'Levitate', evs: { hp: 4, def: 252 }, moves: ['Pain Split', 'Will-O-Wisp', 'Smokescreen'] },
      { species: 'Snorlax', ability: 'Thick Fat', evs: { hp: 100, atk: 4 }, moves: ['Body Slam'] },
    ], [2, 3, 1, 3, 1, 3, 3].map(n => [`move ${n}`, 'move 1']), { seed: `1,2,3,${seed}`, formatid: 'gen9nationaldex' });
    // The second line of one, its first one, and the burn after it are the first that the first rolls miss.
    for (const seed of [1, 14, 15]) {
      const { formatid, observed, turns, slots, sets } = play(seed);
      const rebuild = pins => reconstruct({ formatid, observed, channel: 0, packedTeams: sets.map(team => Teams.pack(team)), playerNames: ['A', 'B'],
        sampleSeed: 1, threads: 1, maxProbes: 96, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 4, stopAtMismatch: true, fixedReadings: true, pins });
      const built = await rebuild(), [diff] = built.report.diffs, { pins } = built;
      const rolls = diff && fittingRolls((await readHits({ built }, slots, turns, 0, diff)).lines, built.dice);
      assert(rolls, `${seed} ${JSON.stringify(diff)}`);
      const other = await rebuild({ ...pins, turns: { ...pins.turns, ...rolls.turns }, subs: { ...pins.subs, ...rolls.subs } });
      assert(other.report.complete, `${seed} ${JSON.stringify(other.report.diffs)}`);
    }
    const real = play(4), read = await real.read(), counts = [0, 0];
    const apart = read.chains.map(({ items, ...chain }) => ({ ...chain, items: items.map(({ meets, ...item }) => item) }));
    for (let a = 4; a <= 252; a += 16) for (let b = 4; b <= 252; b += 16) {
      const sets = real.sets.map((team, s) => team.map(set => ({ ...set, evs: { ...set.evs, hp: s ? b : a } })));
      const [one, other] = [read.chains, apart].map(chains => !fit({ ...real, sets }, { ...read, chains }, { health: true, steps: 0 }).unfit);
      assert(other || !one);
      if (a === 4 && b === 100) assert(one);
      counts[0] += one;
      counts[1] += other;
    }
    assert(counts[0] * 4 < counts[1], counts.join());
  }
  // A drain off a knockout goes by all that the other one had left, and that follows from every hit before it.
  {
    const counts = [0, 0];
    for (const [hp, other] of [[100, 60], [4, 140], [180, 252]]) {
      const real = duel([
        { species: 'Poliwrath', ability: 'Water Absorb', evs: { hp, atk: 252 }, moves: ['Seismic Toss', 'Drain Punch'] },
        { species: 'Blissey', ability: 'Natural Cure', evs: { hp: other }, moves: ['Seismic Toss', 'Safeguard'] },
      ], [[1, 1], [1, 1], [1, 2], [1, 2], [1, 2], [2, 2]].map(both => both.map(n => `move ${n}`)), { formatid: 'gen9nationaldex' });
      const read = await real.read(), apart = read.chains.map(({ items, ...chain }) => ({ ...chain, items: items.map(({ ofRest, ...item }) => item) }));
      for (let a = 4; a <= 252; a += 8) for (let b = 4; b <= 252; b += 8) {
        const sets = real.sets.map((team, s) => team.map(set => ({ ...set, evs: { ...set.evs, hp: s ? b : a } })));
        const [one, two] = [read.chains, apart].map(chains => !fit({ ...real, sets }, { ...read, chains }, { health: true, steps: 0 }).unfit);
        assert(two || !one);
        if (a === hp && b === other) assert(one, `${a} ${b}`);
        counts[0] += one;
        counts[1] += two;
      }
    }
    assert(counts[0] < counts[1] * 0.7, counts.join());
  }
  // Every hit of a war with Double-Edge says something of the HP of both. Together they leave rolls that print it all.
  for (const seed of [2, 4, 6]) {
    const { formatid, observed, turns, slots, sets } = duel([
      { species: 'Skarmory', ability: 'Sturdy', item: 'Leftovers', evs: { hp: 252, def: 252 }, moves: ['Double-Edge'] },
      { species: 'Steelix', ability: 'Sturdy', item: 'Leftovers', evs: { hp: 252, def: 100 }, moves: ['Double-Edge'] },
    ], again(['move 1', 'move 1'], 24), { seed: `1,2,3,${seed}`, formatid: 'gen3ou' });
    const rebuild = pins => reconstruct({ formatid, observed, channel: 0, packedTeams: sets.map(team => Teams.pack(team)), playerNames: ['A', 'B'],
      sampleSeed: 1, threads: 1, maxProbes: 96, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 4, stopAtMismatch: true, fixedReadings: true, pins });
    let built = await rebuild();
    for (let left = 8; !built.report.complete && left; left--) {
      const { pins } = built, rolls = fittingRolls((await readHits({ built }, slots, turns, 0, built.report.diffs[0])).lines, built.dice);
      assert(rolls, `${seed} ${JSON.stringify(built.report.diffs[0])}`);
      built = await rebuild({ ...pins, turns: { ...pins.turns, ...rolls.turns }, subs: { ...pins.subs, ...rolls.subs } });
    }
    assert(built.report.complete, `${seed} ${JSON.stringify(built.report.diffs[0])}`);
  }
  // Two Pain Splits of one Pokemon tie three maxima. They move together, so that a few steps nearly always reach them.
  {
    let found = 0;
    for (const [seed, a, b, c] of [[1, 252, 0, 252], [5, 60, 180, 180], [6, 0, 0, 0]]) {
      const real = duel([
        { species: 'Rotom-Heat', ability: 'Levitate', nature: 'Bold', evs: { hp: a, def: 252, spe: 4 }, moves: ['Pain Split', 'Will-O-Wisp'] },
        { species: 'Volcarona', ability: 'Flame Body', nature: 'Timid', evs: { hp: b, spa: 100, spe: 156 }, moves: ['Bug Buzz', 'Quiver Dance'] },
      ], [[2, 'move 1'], [2, 'move 1'], [1, 'move 2'], [2, 'switch 2'], [2, 'move 1'], [1, 'move 3'], [2, 'move 2'], [2, 'move 2']].map(([n, other]) => [`move ${n}`, other]),
      { seed: `${seed},2,3,4`, formatid: 'gen9nationaldex', bench: [{ species: 'Venusaur', ability: 'Chlorophyll', nature: 'Bold', evs: { hp: c, def: 252, spe: 4 }, moves: ['Sludge Bomb', 'Seed Bomb', 'Growth'] }] });
      const slots = real.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: sides[s], name, max: null })));
      const read = await readHits({ built: { inputLog: real.inputLog } }, slots, real.turns, 0, { turn: real.end, index: real.turns.at(-1).length });
      for (const hp of [0, 100, 252]) {
        const sets = real.sets.map(team => team.map(set => ({ ...set, evs: { ...set.evs, hp } })));
        for (let seed = 1; seed <= 6; seed++) found += !fit({ ...real, sets }, read, { health: true, steps: 300, seed }).unfit;
      }
    }
    assert(found >= 50, String(found));
  }
  // An item for the one that hit is found along with the spreads, past one that does nothing.
  {
    const play = (item, def) => duel([
      { species: 'Weavile', ability: 'Pressure', item, evs: { atk: 252, spe: 4 }, moves: ['Brick Break'] },
      { species: 'Porygon2', ability: 'Trace', evs: { hp: 252, def }, moves: ['Recover'] },
    ], again(['move 1', 'move 1'], 4));
    const real = play('Choice Band', 0), guess = play('', 0), [slot, other] = guess.slots;
    other.pinned = true;
    const read = await guess.read(real.turns);
    const by = times => new Map(read.hits.map(({ key }) => [key, times])), gear = new Map([[slot, [{ item: 'Leek', by: by(1) }, { item: 'Choice Band', by: by(1.5) }]]]);
    const [bare, worn] = [fit(guess, read), fit(guess, read, { gear })];
    assert(bare.unfit > 0 && worn.unfit === 0 && worn.find(x => x.slot === slot).patch.item === 'Choice Band', JSON.stringify([bare.unfit, worn.unfit, worn]));
  }
  // Without the Expert Belt it was given it takes amounts that no hit with one comes to.
  {
    const play = (item, def) => duel([
      { species: 'Weavile', ability: 'Pressure', item, level: 24, evs: { spe: 4 }, moves: ['Brick Break'] },
      { species: 'Porygon2', ability: 'Trace', level: 24, evs: { hp: 252, def }, moves: ['Recover'] },
    ], again(['move 1', 'move 1'], 4));
    const real = play('', 0), guess = play('Expert Belt', 252), [slot] = guess.slots, read = await guess.read(real.turns);
    const gear = new Map([[slot, [{ item: '', by: new Map(read.hits.map(({ key }) => [key, 1 / 1.2])) }]]]);
    const [bare, worn] = [fit(guess, read), fit(guess, read, { gear })];
    assert(bare.unfit > 0 && worn.unfit === 0 && worn.find(x => x.slot === slot).patch.item === '', JSON.stringify([bare.unfit, worn.unfit, worn]));
  }
  // One that only ever lost and got back shares of its own maximum, which few maxima print all of.
  for (const hp of [52, 116, 188]) {
    const play = hp => duel([
      { species: 'Skarmory', ability: 'Sturdy', evs: { hp: 252 }, moves: ['Spikes', 'Iron Defense'] },
      { species: 'Snorlax', ability: 'Thick Fat', item: 'Leftovers', evs: { hp, atk: 4 }, moves: ['Curse'] },
    ], [[1, 1], [1, 1], [2, 0], [2, 0], [2, 1], [1, 0], [2, 0], [2, 1]].map(([n, other]) => [`move ${n}`, other ? 'move 1' : 'switch 2']),
    { bench: [{ species: 'Blissey', ability: 'Natural Cure', evs: { hp: 4 }, moves: ['Protect'] }] });
    const shown = ({ observed }) => observed.filter(line => /^\|(?:switch|-damage|-heal)\|p2a: Snorlax/.test(line)), real = play(hp), guess = play(252);
    const [found] = fit(guess, await guess.read(real.turns), { health: true });
    assert.deepEqual(shown(play(found?.patch.evs.hp ?? 252)), shown(real), `${hp} ${JSON.stringify(found)}`);
  }
  // What a Shell Bell gives goes by what the hit before it dealt: at the real spreads every line comes
  // out, however much less the guess dealt. Off a hit that was endured it, or a drain, goes by the HP before it.
  const [ringer, drainer] = [{ species: 'Infernape', ability: 'Blaze', item: 'Shell Bell', moves: ['Mach Punch', 'Close Combat', 'Bulk Up'] },
    { species: 'Conkeldurr', ability: 'Sheer Force', nature: 'Adamant', moves: ['Mach Punch', 'Drain Punch', 'Bulk Up'] }];
  for (const [user, choices, one, other] of [[ringer, [[1, 1], [1, 2], [1, 1], [1, 2]], { atk: 0, spe: 252 }, {}], [ringer, [[3, 1], [2, 3]], {}, { hp: 4 }],
    [drainer, [[3, 1], [3, 1], [2, 3]], {}, { hp: 4 }]]) {
    const play = (one, other) => duel([
      { ...user, evs: { atk: 252, ...one } },
      { species: 'Blissey', ability: 'Natural Cure', evs: { hp: 252, def: 252, ...other }, moves: ['Seismic Toss', 'Soft-Boiled', 'Endure'] },
    ], choices.map(both => both.map(n => `move ${n}`)));
    const real = play({}, {}), guess = play(one, other), read = await guess.read(real.turns);
    const left = fit({ ...guess, sets: real.sets }, read, { health: true, steps: 0 }).unfit;
    assert(!left && real.observed.some(line => /^\|-heal\|p1a: /.test(line)), `${user.species} ${left}`);
  }
  // Where few steps leave a hit wrong, it is put right by what costs the others the least.
  {
    let found = 0;
    for (const seed of [1, 2, 3]) {
      const real = duel([
        { species: 'Garchomp', ability: 'Rough Skin', nature: 'Adamant', evs: { hp: 60, atk: 196, spd: 252 }, moves: ['Brick Break', 'Swift', 'Dragon Claw'] },
        { species: 'Volcanion', ability: 'Water Absorb', nature: 'Quiet', evs: { hp: 252, spa: 180, def: 76 }, moves: ['Body Slam', 'Flame Charge', 'Hidden Power'] },
      ], [[2, 1], [1, 2], [0, 3], [2, 2], [0, 0], [2, 1], [1, 1], [3, 0]].map(both => both.map(n => (n ? `move ${n}` : 'switch 2'))),
      { seed: `${seed},2,3,4`, formatid: 'gen9nationaldex', bench: [{ species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 40, def: 252, spd: 216 }, moves: ['Seismic Toss', 'Soft-Boiled'] }] });
      const slots = real.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: sides[s], name, max: null })));
      const read = await readHits({ built: { inputLog: real.inputLog } }, slots, real.turns, 0, { turn: real.end, index: real.turns.at(-1).length });
      const sets = real.sets.map(team => team.map(set => ({ ...set, nature: 'Serious', evs: bare({}) })));
      for (let seed = 1; seed <= 6; seed++) found += !fit({ ...real, sets }, read, { health: true, near: true, steps: 60, seed }).unfit;
    }
    assert(found >= 16, String(found));
  }
  // Two that acted in the wrong order ask for other Speeds, along with what the hits need. So do two
  // that fainted together, where those that take their places come in the wrong order.
  for (const play of [
    (atk, spe) => duel([
      { species: 'Garchomp', ability: 'Rough Skin', evs: { atk, spe, hp: 4 }, moves: ['Breaking Swipe'] },
      { species: 'Zapdos', ability: 'Static', evs: { hp: 252, spe: 112 }, moves: ['Light Screen'] },
    ], [['move 1', 'move 1'], ['move 1', 'move 1']]),
    (_, spe) => duel([
      { species: 'Weezing', ability: 'Levitate', evs: { atk: 252, spe, hp: 4 }, moves: ['Explosion'] },
      { species: 'Gardevoir', ability: 'Synchronize', evs: { spa: 252 }, moves: ['Helping Hand'] },
    ], [['move 1', 'move 1'], ['switch 2', 'switch 2']], { bench: [{ species: 'Snorlax', ability: 'Thick Fat', evs: { hp: 252 }, moves: ['Protect'] }] }),
  ]) {
    const real = play(252, 252), guess = play(0, 0), index = real.turns[1].findIndex((line, i) => line !== guess.turns[1][i]), [expected, actual] = [real, guess].map(({ turns }) => turns[1][index]);
    const [slot, other] = guess.slots;
    other.pinned = true;
    const read = await guess.read(real.turns, { turn: 1, index, expected, actual });
    assert(read.overtaken && read.paces.length === 1, JSON.stringify([expected, actual, read.paces]));
    const [was, found] = [fit(guess, read, { steps: 0 }), fit(guess, read)];
    assert(was.unpaced === 1 && found.unpaced === 0 && play(0, found.find(x => x.slot === slot).patch.evs.spe).turns[1][index] === expected, JSON.stringify([was, found]));
  }
  // A stat below what no investment gives is a lower IV.
  {
    const full = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, play = def => duel([
      { species: 'Weavile', ability: 'Pressure', evs: { spe: 4 }, moves: ['Aerial Ace'] },
      { species: 'Blissey', ability: 'Natural Cure', evs: { hp: 252 }, ivs: { ...full, def }, moves: ['Soft-Boiled'] },
    ], [['move 1', 'move 1']]);
    const real = play(0), guess = play(31), read = await guess.read(real.turns);
    const found = fit(guess, read), patch = found.find(x => x.slot === guess.slots[1])?.patch;
    assert(found.unfit === 0 && patch?.evs.def === 0 && patch.ivs.def < 20, JSON.stringify([found.unfit, patch]));
  }
  // Damage that no roll and no stat changes leaves few maxima that print two lines in a row, and so does a share of the HP left.
  for (const [species, ability, move] of [['Blissey', 'Natural Cure', 'Seismic Toss'], ['Pachirisu', 'Volt Absorb', 'Super Fang']]) {
    const play = hp => duel([
      { species, ability, evs: { spe: 4 }, moves: [move] },
      { species: 'Snorlax', ability: 'Thick Fat', item: 'Leftovers', evs: { hp }, moves: ['Curse'] },
    ], again(['move 1', 'move 1'], 4));
    const real = play(252), guess = play(96), read = await guess.read(real.turns);
    const found = fit(guess, read, { health: true }), hp = found.find(x => x.slot === guess.slots[1])?.patch.evs.hp;
    const shown = ({ turns }) => turns.flat().filter(line => /^\|-(?:damage|heal)\|/.test(line));
    assert.notDeepEqual(shown(guess), shown(real));
    assert.deepEqual([found.unfit, shown(play(hp ?? 96))], [0, shown(real)], `${move} ${hp}`);
  }
  // Two maxima that one takes from the other (Leech Seed): several print each one's own lines,
  // but few pairs print what went between them. They move together, also from a maximum the caller set.
  {
    const play = hp => duel([
      { species: 'Whimsicott', ability: 'Prankster', evs: { hp: hp[0], spe: 4 }, moves: ['Leech Seed', 'Protect'] },
      { species: 'Blissey', ability: 'Natural Cure', evs: { hp: hp[1], spa: 4 }, moves: ['Seismic Toss'] },
    ], [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 1', 'move 1'], ['move 2', 'move 1']]);
    const real = play([252, 252]), guess = play([4, 40]), read = await guess.read(real.turns), { slots } = guess;
    // Each has only the real maximum and the one asked for as likely ones.
    const maxima = new Map([[slots[0], 100], [slots[1], 40]]), other = play([100, 40]).maxima;
    const unshown = slot => max => Number(![real.maxima[slot.s], other[slot.s]].includes(max));
    const at = [0, 1].map(steps => fit(guess, read, { health: true, maxima, unshown, ...(steps ? {} : { steps: 0 }) }));
    const hp = slots.map(slot => at[1].find(x => x.slot === slot)?.patch.evs.hp);
    assert(at[0].unfit > 0 && at[1].unfit === 0 && hp.every(x => x === 252), JSON.stringify([at.map(x => x.unfit), hp]));
  }
  // So do two that both start wrong, where none of the maxima of one goes with the first of the other.
  {
    const play = (...hp) => duel([
      { species: 'Whimsicott', ability: 'Prankster', evs: { hp: hp[0], spe: 4 }, moves: ['Leech Seed', 'Protect', 'Moonblast'] },
      { species: 'Blissey', ability: 'Natural Cure', evs: { hp: hp[1], spa: 4 }, moves: ['Seismic Toss'] },
    ], [1, 3, 3, 2, 3, 2].map(n => [`move ${n}`, 'move 1']));
    const guess = play(100, 200), read = await guess.read(play(60, 252).turns);
    for (const seed of [1, 2, 3]) assert.equal(fit(guess, read, { health: true, near: true, seed }).unfit, 0, `${seed}`);
  }
  // Half of what is left, taken once off all of it, is printed as 50% of an even maximum only.
  {
    const play = hp => duel([{ species: 'Pachirisu', ability: 'Volt Absorb', evs: { spe: 252 }, moves: ['Super Fang'] },
      { species: 'Snorlax', ability: 'Thick Fat', evs: { hp }, moves: ['Curse'] }], [['move 1', 'move 1']]);
    const guess = play(8), real = play(4), read = await guess.read(real.turns);
    assert.deepEqual([real, guess].map(x => x.maxima[1] % 2), [0, 1], JSON.stringify([real.maxima, guess.maxima]));
    const at = [0, 1].map(steps => fit(guess, read, { health: true, ...(steps ? {} : { steps: 0 }) }).unfit);
    assert(at[0] > 0 && at[1] === 0, JSON.stringify(at));
  }
  // A drain comes from the roll of its hit. At the guess one roll leads the Blissey from 90% to 79% and
  // others the Venusaur to 80%, but none does both. How Showdown cuts a half shows in any odd drain
  // before, so that each roll drains one amount.
  {
    const play = (hp, spa, hp2, spd, n) => duel([{ species: 'Venusaur', ability: 'Overgrow', evs: { hp, spa, spe: 4 }, moves: ['Giga Drain'] },
      { species: 'Blissey', ability: 'Natural Cure', evs: { hp: hp2, spd, spe: 4 }, moves: ['Seismic Toss'] }], again(['move 1', 'move 1'], n));
    const real = play(84, 172, 116, 196, 2), guess = play(84, 132, 116, 224, 2), read = await guess.read(real.turns);
    const at = [fit(real, await real.read(), { health: true, steps: 0 }), fit(guess, read, { health: true, steps: 0 }), fit(guess, read, { health: true })].map(x => x.unfit);
    assert(at[0] === 0 && at[1] > 0 && at[2] === 0, JSON.stringify(at));
    const drains = (await play(84, 172, 116, 196, 5).read()).hits.filter(hit => hit.exact?.of).map(hit => hit.exact.amounts(1).map(x => new Set([x].flat()).size));
    assert(drains.length > 2 && drains.flat().every(n => n === 1), JSON.stringify(drains));
  }
  // Off a knockout a drain is a share of the HP that was left. Each maximum of the guess fits its own
  // lines, but no whole number of HP the Raichu can have had there leads the Venusaur to 81%.
  {
    const play = (hp, hp2) => duel([{ species: 'Venusaur', ability: 'Overgrow', item: 'Leftovers', level: 40, evs: { hp, spa: 252 }, moves: ['Giga Drain'] },
      { species: 'Raichu', ability: 'Lightning Rod', level: 40, evs: { hp: hp2, spa: 252 }, moves: ['Thunderbolt'] }], again(['move 1', 'move 1'], 3), { seed: '1,2,3,1' });
    const real = play(4, 4), guess = play(24, 48), read = await guess.read(real.turns);
    assert(real.turns.flat().includes('|-heal|p1a: Venusaur|81/100|[from] drain|[of] p2a: Raichu'));
    const at = [fit(real, await real.read(), { health: true, steps: 0 }), fit(guess, read, { health: true, steps: 0 }), fit(guess, read, { health: true })].map(x => x.unfit);
    assert(at[0] === 0 && at[1] > 0 && at[2] === 0, JSON.stringify(at));
  }
  // What a drain or a recoil takes off a Substitute that breaks is a share of the maximum HP of its
  // user. Those of the guess leave the attacker with some HP that its lines do not show.
  for (const [species, ability, move] of [['Venusaur', 'Overgrow', 'Giga Drain'], ['Talonflame', 'Flame Body', 'Brave Bird']]) {
    const play = hp => duel([{ species, ability, evs: { hp: 252, atk: 4, spa: 252 }, moves: ['Swords Dance', move] },
      { species: 'Palossand', ability: 'Water Compaction', evs: { hp, spe: 4 }, moves: ['Night Shade', 'Substitute'] }],
    [[1, 1], [1, 1], [1, 2], [2, 2], [2, 2], [2, 1]].map(both => both.map(n => `move ${n}`)));
    const real = play(252), guess = play(132), read = await guess.read(real.turns);
    const at = [fit(real, await real.read(), { health: true, steps: 0 }), fit(guess, read, { health: true, steps: 0 }), fit(guess, read, { health: true })].map(x => x.unfit);
    assert(at[0] === 0 && at[1] > 0 && at[2] === 0, `${move} ${JSON.stringify(at)}`);
  }
  // One passed on is a quarter of the one that made it (Shed Tail), whatever hit was shown before.
  for (const behind of [{ species: 'Palossand', ability: 'Water Compaction', moves: ['Iron Defense'] }, { species: 'Scizor', ability: 'Light Metal', moves: ['Bullet Punch'] }]) {
    const play = hp => duel([{ species: 'Talonflame', ability: 'Flame Body', evs: { hp: 252, atk: 4 }, moves: ['Swords Dance', 'Brave Bird'] },
      { species: 'Cyclizar', ability: 'Regenerator', evs: { hp, spe: 4 }, moves: ['Protect', 'Shed Tail'] }],
    [['move 1', 'move 1'], ['move 1', 'move 2'], ['', 'switch 2'], ['move 2', 'move 1']], { formatid: 'gen9anythinggoes', bench: [{ ...behind, evs: { hp: 252 } }] });
    const real = play(252), guess = play(4), read = await guess.read(real.turns);
    const at = [fit(real, await real.read(), { health: true, steps: 0 }), fit(guess, read, { health: true, steps: 0 }), fit(guess, read, { health: true })].map(x => x.unfit);
    assert(at[0] === 0 && at[1] > 0 && at[2] === 0, `${behind.species} ${JSON.stringify(at)}`);
  }
  // An Alomomola whose Defense a Download found to be the lower one takes these hits from Choice Specs
  // only: without them its Special Defense has to be lower, and that is no answer either.
  {
    const play = (item, nature, spd) => duel([{ species: 'Genesect', ability: 'Download', item, nature: 'Modest', evs: { spa: 32, spe: 32 }, moves: ['Ice Beam'] },
      { species: 'Alomomola', ability: 'Regenerator', nature, evs: { hp: 32, spd }, moves: ['Safeguard', 'Rest'] }],
    [1, 1, 2, 1, 1, 2, 1].map(n => ['move 1', `move ${n}`]), { formatid: 'gen9championsnationaldex' });
    const guess = play('', 'Calm', 32), read = await guess.read(play('Choice Specs', 'Calm', 32).turns);
    const options = { training: trainingFor(guess.formatid), fixed: () => false }, worn = { item: 'Choice Specs', by: new Map(read.hits.map(hit => [hit.key, hit.raises?.stat === 'spa' ? 1.5 : 1])) };
    assert(read.hits.length > 5 && read.ranks.length === 1, JSON.stringify([read.hits.length, read.ranks.length]));
    const at = [null, new Map([[guess.slots[0], [worn]]])].map(gear => fit(guess, read, { ...options, ...(gear && { gear }) }));
    assert(at[0].unfit > 0 && at[1].unfit === 0 && at[1].some(({ patch }) => patch.item === 'Choice Specs'), JSON.stringify(at.map(x => x.unfit)));
  }
  console.log('PASS: spreads for every hit at once, the share behind every HP printed, the rolls that leave each HP shown, at these spreads or at others, and an item, a Speed, an IV or two maxima that the hits ask for.');
}

const advTeams = [
  [{ species: 'Zapdos', ability: 'Pressure', moves: ['Hidden Power Ice'] }],
  [{ species: 'Swampert', ability: 'Torrent', moves: ['Earthquake'], gender: 'M' },
    { species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'], gender: 'F' }],
].map((team, i) => Teams.pack(checkedTeam(adv, team.map(set => ({
  ...set, nature: 'Serious', evs: { hp: 252 }, item: 'Leftovers',
})), sides[i])));
const oldBattle = new Battle({ formatid: adv, seed: '1,2,3,4',
  p1: { name: 'A', team: advTeams[0] }, p2: { name: 'B', team: advTeams[1] } });
assert.equal(oldBattle.turn, 1);
oldBattle.makeChoices('move 1', 'move 1');
const publicAdv = extractChannelMessages(oldBattle.log.join('\n'), [0])[0];
oldBattle.destroy();
assert.equal(formatFromTier(publicAdv), adv);
const custom = new Battle({ formatid: adv + '@@@+Sand Veil', seed: '1,2,3,4',
  p1: { name: 'A', team: advTeams[0] }, p2: { name: 'B', team: advTeams[1] } });
assert.throws(() => formatFromTier(custom.log), /without custom rules/);
custom.destroy();
assert(publicAdv.some(line => line.includes('|Hidden Power|')));
assert.deepEqual(crossCheckLog(publicAdv, 'p1', adv, advTeams[0]), []);
assert.deepEqual(teamsForSides(publicAdv, [...advTeams].reverse()), advTeams);
const advSeen = teamEvidence({ lines: publicAdv, formatid: adv }, advTeams, [false, false], 0);
assert.deepEqual(advSeen[0][0].moves, ['Hidden Power']);
if (mine()) {
  const real = { species: 'Zapdos', moves: ['Hidden Power Ice'] };
  const dex = TeamValidator.get(adv).dex;
  const other = { moves: ['Hidden Power Grass'] };
  assert.deepEqual(chosenMovesMissing(publicAdv, 'p1', real, other, dex), []);
  assert.deepEqual(chosenMovesMissing(publicAdv, 'p1', real, { moves: [] }, dex), ['Hidden Power']);
  const explicit = publicAdv.map(line => line.replace('|Hidden Power|', '|Hidden Power Ice|'));
  assert.deepEqual(chosenMovesMissing(explicit, 'p1', real, other, dex), ['Hidden Power Ice']);
}
assert.equal(advSeen[1][1].species, null);
assert.equal(advSeen[1][1].ability, null);
const realNickname = publicAdv.map(line => line.replaceAll('p2a: Swampert', 'p2a: Unseen 2'));
const roster = setsFromLog(realNickname, 'p2', adv, { standIn: true }).sets;
assert.equal(roster[0].name, 'Unseen 2');
assert.equal(roster[0].species, 'Swampert');
assert.notEqual(toID(roster[1].name), toID(roster[0].name));
assert.equal(roster[1].boxes.species, 'assumed');
const advBuilt = await reconstruct({
  formatid: adv, packedTeams: advTeams, playerNames: ['A', 'B'], observed: publicAdv, channel: 0, threads: 1,
});
assert(advBuilt.report.complete, JSON.stringify(advBuilt.report.diffs));
assert(!advBuilt.inputLog.some(line => /^>p[12] team /.test(line)));
// The log permits trying another typed move. A full-set pin does not.
const changedType = checkedTeam(adv, [{ ...Teams.unpack(advTeams[0])[0], ivs: undefined, hpType: undefined,
  moves: ['Hidden Power Grass'] }], 'p1');
const fixedType = await searchReplay({
  formatid: adv, playerNames: ['A', 'B'], observed: publicAdv, channel: 0, known: [false, true],
  sets: [changedType, Teams.unpack(advTeams[1])], pin: { id: 'p1:0', evs: changedType[0].evs },
  maxTrials: 8, maxProbes: 4,
});
assert(!fixedType.built.report.complete);
assert.deepEqual(fixedType.sets[0][0].moves, changedType[0].moves);
console.log('PASS: Gen 3 immediate leads, unrevealed bench and typed moves matched to imports.');

// Turn one hides the duration. Turn two disagrees on the end of the
// effect. Give the search just one retry before changing the first team.
if (mine()) {
  const teams = sides.map((side, i) => checkedTeam(adv, [{
    species: 'Smeargle', ability: 'Own Tempo', gender: 'M', nature: 'Serious',
    moves: i ? ['Splash'] : ['Spore', 'Splash'], evs: i ? { hp: 252 } : { spe: 252 },
  }], side));
  const battle = new Battle({ formatid: adv, seed: '1,2,3,4',
    p1: { name: 'A', team: Teams.pack(teams[0]) }, p2: { name: 'B', team: Teams.pack(teams[1]) } });
  battle.makeChoices('move 1', 'move 1');
  battle.makeChoices('move 2', 'move 1');
  const observed = extractChannelMessages(battle.log.join('\n'), [0])[0];
  battle.destroy();
  const replay = await searchReplay({
    formatid: adv, known: [false, true], observed, channel: 0, sets: teams, playerNames: ['A', 'B'],
    sampleSeed: 1, maxTrials: 2, maxProbes: 32,
  });
  assert(replay.built.report.complete, JSON.stringify(replay.built.report.diffs));
  assert.equal(replay.work.dieBacktracks, 1);
}

// Rated metadata is absent from the simulator. The guarded candidates
// still have to reproduce everything the real leads printed, even in a
// format whose second player command immediately starts the battle.
if (mine()) {
  for (const formatid of [adv, sv]) {
    const openingTeams = [
      { species: 'Arcanine', ability: 'Flash Fire', moves: ['Leer'], item: 'Leftovers' },
      { species: 'Swampert', ability: 'Torrent', moves: ['Protect'], item: 'Leftovers' },
    ].map((set, i) => checkedTeam(formatid, [{ ...set, nature: 'Serious', evs: { hp: 252 }, gender: 'M' }], sides[i]));
    const lead = new Battle({ formatid, seed: '1,2,3,4',
      p1: { name: 'A', team: Teams.pack(openingTeams[0]) }, p2: { name: 'B', team: Teams.pack(openingTeams[1]) } });
    if (!lead.turn) lead.makeChoices('team 1', 'team 1');
    lead.makeChoices('move 1', 'move 1');
    const log = extractChannelMessages(lead.log.join('\n'), [2])[2];
    lead.destroy();
    log.splice(log.findIndex(l => l.startsWith('|tier|')) + 1, 0, '|rated|');
    const hiding = { ...openingTeams[0][0], nature: '', evs: {} };
    Object.defineProperty(hiding, 'boxes', { value: { ability: 'assumed', item: 'read' } });
    const result = await inferSpreads({ formatid, playerNames: ['A', 'B'], channel: 2, observed: log,
      sets: [[hiding], openingTeams[1]], known: [false, true], threads: 1, maxTrials: 12 });
    assert(result.complete);
    const kept = result.equipment.get('p1:0').abilities;
    assert(kept.includes('Flash Fire'));
    assert(!kept.includes('Intimidate'));
    if (formatid === sv) assert(kept.includes('Justified'));
  }
  console.log('PASS: rated metadata preserves guarded equipment reads with and without preview.');
}

// A callback executes during a chosen switch. The next turn an attacker
// is knocked out after announcing its move but before executing it.
const interruptTeams = [
  [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Rock Slide', 'Pursuit', 'Focus Punch'] }],
  [{ species: 'Swampert', ability: 'Torrent', moves: ['Earthquake'] },
    { species: 'Machamp', ability: 'Guts', moves: ['Brick Break'] }],
].map((team, i) => Teams.pack(checkedTeam(adv, team.map(set => ({
  ...set, nature: 'Adamant', evs: { atk: 252 }, gender: 'M',
})), sides[i])));
const interrupted = new Battle({ formatid: adv, seed: '1,2,3,4',
  p1: { name: 'A', team: interruptTeams[0] }, p2: { name: 'B', team: interruptTeams[1] } });
interrupted.makeChoices('move 2', 'switch 2');
interrupted.makeChoices('move 3', 'move 1');
const interruptedLog = extractChannelMessages(interrupted.log.join('\n'), [0])[0];
interrupted.destroy();
const announced = setsFromLog(interruptedLog, 'p1', adv, { standIn: true }).sets[0];
assert(announced.moves.includes('Focus Punch') && announced.moves.includes('Pursuit'));
// Both are its own: the Pursuit went after one that left, and only who chose a Focus Punch charges.
assert.deepEqual(announced.boxes.shownMoves, ['Pursuit', 'Focus Punch']);
const charging = ['|poke|p1|Sneasler, L50, M|', '|poke|p2|Kingambit, L50, F|', '|teampreview', '|start', '|switch|p1a: Sneasler|Sneasler, L50, M|100/100', '|switch|p2a: Kingambit|Kingambit, L50, F|100/100',
  '|turn|1', '|-singleturn|p1a: Sneasler|move: Focus Punch', '|move|p2a: Kingambit|Iron Head|p1a: Sneasler', '|-damage|p1a: Sneasler|0 fnt', '|faint|p1a: Sneasler', '|upkeep'];
for (const formatid of ['gen9championsvgc2026regmd', 'gen9championsdoublesou']) {
  const { moves, boxes } = setsFromLog(charging, 'p1', formatid, { standIn: true }).sets[0];
  assert.deepEqual([moves[0], (boxes.standIns || []).includes('Focus Punch')], ['Focus Punch', false], formatid);
}
const cutShort = await reconstruct({
  formatid: adv, packedTeams: interruptTeams, playerNames: ['A', 'B'], observed: interruptedLog, channel: 0, threads: 1,
});
assert(cutShort.report.complete, JSON.stringify(cutShort.report.diffs));
assert(cutShort.inputLog.includes('>p1 move pursuit') && cutShort.inputLog.includes('>p1 move focuspunch'));
console.log('PASS: an interrupted switch and a queued move announced before a knockout.');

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
  const hidden = example.inference ? await inferSpreads(options) : await searchReplay(options);
  const { built } = hidden;
  assert.deepEqual(battleLines(['|badge|p2|bronze|gen9doublesou|100-11', '|start']), ['|start']);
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
    // On the second player's screen a forme change updates a known maximum
    // mid-turn. Testing a later hit against the old HP table used to empty
    // the attacker's entire domain. Exercise that view even on a quick run.
    const viewsToCheck = process.argv.includes('--players') ? [1, 2] : example.playerChecks || [];
    for (const channel of viewsToCheck) {
      const observed = views[channel];
      const sets = read(observed, channel);
      const known = [channel === 1, channel === 2];
      sets[channel - 1] = truth[channel - 1];
      const inputs = { ...options, observed, sets, known, channel };
      const result = await inferSpreads(inputs);
      assert(result.complete, `${id} as p${channel}: ${JSON.stringify(result.built.report.diffs)}`);
      const saved = inferenceRecord(result, [sides[2 - channel]], null, inputs);
      for (const p of result.pokemon) {
        if (p.known) continue;
        const i = Number(p.id.split(':')[1]);
        const planted = truth[2 - channel][i];
        const stored = saved.pokemon.find(o => o.id === p.id);
        if (sets[2 - channel][i].boxes?.species === 'assumed') {
          assert.equal(stored.species, null);
          assert.equal(stored.abilities, undefined);
          assert.equal(stored.items, undefined);
        }
        assert(p.contains(planted.evs, planted.nature, planted.ivs), `${id} p${channel} lost ${p.id}'s spread`);
        for (const [field, values] of [['item', stored.items], ['ability', stored.abilities]]) {
          if (values) assert(values.map(toID).includes(toID(planted[field])), `${id} p${channel} lost ${p.id}'s ${field}`);
        }
      }
      assert(!result.warnings?.some(w => String(w).includes('witness')), JSON.stringify(result.warnings));
      console.log(`PASS: ${id} as p${channel}, full replay and planted sets retained.`);
    }
  } finally { replay.destroy(); await drain; }
}
const selection = process.argv.find(a => a.startsWith('--format='))?.split('=')[1];
assert.deepEqual(new Set(examples.map(({ id }) => replayFormatId(id))), new Set(Object.keys(REPLAY_FORMATS)));
const chosen = examples.filter(e => !selection || replayFormatId(e.id) === selection);
assert(chosen.length, 'no example matched the selected format');
if (process.argv.includes('--players') && (!selection || selection === bss.formatid)) {
  // An earlier duration draw first shows itself between two actions.
  await checkReplay({ id: 'gen9championsbssregmd-2729937469', turn: 4, active: 1, brought: 3, inference: true });
  // A proposal matching four more turns can commit to the wrong
  // investments. Refitting from the earlier hit must remain possible.
  await checkReplay({ id: 'gen9championsbssregmd-2725283986', turn: 10, active: 1, brought: 3, inference: true });
  // One hit needs an item and a different investment together. In
  // the other battle reversing the order can undo two earlier hits.
  // The spectator has to explain the earlier order and a later
  // refused choice together without either player's equipment.
  // A later pair of HP figures can require changing an item from an
  // earlier hit and refitting several spreads under that item.
  // A guessed knockout can need an ability change and a new spread
  // on the opponent that took an earlier hit.
  // A full legal item list for each of two opponents used to leave
  // both at the initial spread count when the class budget ran out.
  for (const [n, channel, cap = 12, minimum = 1, kind = 'fuzz'] of [
    [28, 1], [67, 1], [67, 0], [69, 0], [22, 0], [44, 0], [55, 2, 60, 2],
    // The last holder's hit needs the remaining items split again.
    [60, 1, 60, 3, 'planted'],
  ]) {
    const row = await gradeReplay({
      id: `${kind}:${bss.formatid}:dev:${n}`, kind, fold: 'dev', format: bss.formatid,
      channel, cap, audit: 2,
    });
    assert.equal(row.result, 'PASS', JSON.stringify(row));
    assert(row.stats.narrower >= minimum);
    console.log(`PASS: ${row.id} from ${channel ? 'p' + channel : 'the spectator'}, hidden sets retained and alternatives audited.`);
  }
}
for (const example of chosen) if (mine()) await checkReplay(example);
// Rare requests and team shapes from the public ladder. Keep these out
// of the regular UI pass, which opens one pair of rooms per format.
for (const example of [
  // Repeated damage and healing, then a later draw with several
  // outcomes. Changing the first locally successful team can undo
  // the earlier displays. The final commands must still play to turn 26.
  { id: 'gen9championsbssregmd-2728381158', turn: 22, active: 1, brought: 3 },
  // Unequal rosters, two Mega Evolutions and a critical hit in a five-hit move.
  { id: 'gen9championsnationaldex-2731521587', turn: 2, active: 1, brought: [1, 6] },
  { id: 'gen9ou-2731514616', turn: 3, active: 1, brought: [1, 6] },
  // A signature Z-Move.
  { id: 'gen9nationaldex-2731579924', turn: 8, active: 1, brought: 6 },
  // Mixed levels and an incomplete roster, then both second slots Terastallizing.
  { id: 'gen9doublesou-2731575009', turn: 2, active: 2, brought: [6, 5] },
  { id: 'gen9doublesou-2731585444', turn: 3, active: 2, brought: 6 },
  // No preview and a move whose typed variant is hidden.
  { id: 'gen3ou-2731539688', turn: 2, active: 1, brought: 6 },
  { id: 'gen3ou-2731543135', turn: 4, active: 1, brought: 6 },
]) {
  if ((!selection || selection === replayFormatId(example.id)) && mine()) await checkReplay(example);
}
// Generated battles whose own teams the search has to keep. Each used to stop
// at one line that takes two changes at once.
for (const [id, channel] of [
  // The item that makes a hit large enough does nothing under the holder's
  // guessed ability, Klutz.
  ['planted:gen9nationaldex:dev:104', 1],
  // Hits over several turns that each undo the last one's repair.
  ['planted:gen9nationaldex:dev:103', 2],
  // A guessed knockout says nothing of the HP it should have left, only how far
  // it went past zero.
  ['fuzz:gen9nationaldex:dev:102', 2],
]) {
  const plant = plantOf(id);
  if (selection && selection !== plant.format || !mine()) continue;
  const row = await gradeReplay({ ...plant, channel });
  assert.equal(row.result, 'PASS', JSON.stringify(row));
  console.log(`PASS: ${id} from p${channel}, with the hidden teams it was played with.`);
}
// Short generated battles seen by a spectator. Each has one line the search
// used to give up at, thousands of trials later.
for (const [formatid, n, shown, why] of [
  // A Zoroark that posed as Machamp and left before anything unmasked it.
  ['gen9championsbssregmd', 171, '|move|p2a: Machamp|Focus Blast|p1a: Rotom', 'an entrance read as an Illusion user nobody unmasked'],
  // An Outrage of two turns. Nothing shows its end but that its user could switch.
  ['gen9championsbssregmd', 201, '|move|p1a: Garchomp|Outrage|p2a: Torterra|[from] lockedmove', 'a lock redrawn to end where nothing showed it'],
  // The queue is sorted again by the Speed of the Mega Evolution.
  ['gen9championsdoublesou', 200, '|-mega|p2a: Raichu|Raichu|Raichunite Y', 'two moves ordered by the Speed after a Mega Evolution'],
  // Its recoil, where the guess took a Rocky Helmet's damage at the same HP.
  ['gen9doublesou', 212, '|-damage|p2a: Arcanine|83/100|[from] Recoil', 'an amount compared only with one of the same cause'],
]) {
  if (selection && selection !== formatid || !mine()) continue;
  const id = `short:${formatid}:dev:${n}`;
  const { inputLog } = await playFuzz(plantRecipe({ formatid, n: id, varied: n % 2 === 0, cap: 8 }));
  const { channels: { 0: observed }, players } = await playInput(inputLog);
  assert(observed.includes(shown), `${id} no longer shows ${shown}`);
  const { built, work } = await searchReadings({
    formatid, observed, channel: 0, known: [false, false], playerNames: players.map(p => p.name),
    sets: sides.map(side => setsFromLog(observed, side, formatid, { standIn: true }).sets),
    battleDate: PLANT_DATE, sampleSeed: 1, threads: 1,
  });
  assert(built.report.complete, `${id}: ${JSON.stringify(built.report.diffs)}`);
  assert(work.rebuilds < 1000, `${id} took ${work.rebuilds} trials`);
  const fresh = await playInput(built.inputLog);
  assert(!fresh.errors.length && verifiedReplay(observed, fresh.channels[0]).match);
  console.log(`PASS: ${id}, ${why}.`);
}
// Small battles by topic, a file each.
if (!selection) await runCases([], mine);
