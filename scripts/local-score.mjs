/**
 * The grade of the inference: every battle in `scripts/fixtures/benchmark.js`,
 * each from every viewpoint, inferred and checked against the answers it was
 * played with.
 *
 *   npm run score                            the quick slice, compared with the baseline
 *   npm run score -- --tier full             every battle
 *   npm run score -- --only fuzz:204         one battle, every view
 *   npm run score -- --views p2@p1           only some views
 *   npm run score -- --tier full --hosts a,b,c --remote 'ssh {host} ...'   cases handed out over machines as their threads free up
 *                                           (--hosts @<file>: the list read again as the run goes, machines joining and leaving)
 *   npm run score -- --tier full --queue <dir>   the cases handed to the shared queue's dispatcher: runs of any commit wait
 *                                           in one line, each case going out as a thread frees up, and the records come back here
 *                                           disconnecting stops the wait; create cancel in the printed run directory to cancel
 *   --submit-only                            publish a queued score or audit and print its runs/<id> or background/<id>
 *   --queue-status runs/<id>,background/<id> report progress for existing runs in one request
 *   --collect runs/<id>                      grade a completed submit-only score in its original checkout
 *   node scripts/local-score.mjs --queue <dir> --reattach runs/<id>   stream an existing run's JSONL through done
 *                                           use background/<id> for an audit
 *   npm run score -- --dispatch <dir> --hosts @<file> --remote 'ssh {host} ... {commit}' --prepare '... {commit}'
 *                                           the shared queue's dispatcher, serving score runs before background runs
 *   npm run score -- --queue <dir> --background <units-file> --commit <sha>
 *                                           one Bash command per nonblank line, run in that commit on idle machines
 *                                           or, with --in-line, in the one line with the score runs, first come first served
 *                                           each command writes JSON lines to "$ENCOREABLE_OUT"
 *                                           background/<id>/records.jsonl has one {unit, records, host} per successful unit
 *   npm run score -- --merge <file>...       saved runs put together, graded and compared
 *   npm run score -- --tier full --accept    write this run as the new baseline
 *   npm run score -- --tier full --budget 10  every search limit ten times as wide: what the limits cost
 *   npm run score -- --only fuzz:220 --views p2@p1 --trace   every step of the search, on stderr: why a case gave up
 *   npm run score -- --mimic-dir <dir>      every game in <dir> as a mimic battle, not the benchmark (a corpus sweep)
 *   npm run score -- --mimic-dir <open.jsonl[.gz]>  the same sweep directly from a frozen bundle of open replays
 *   npm run score -- --tier fast --certify 20   one case in 20 also rebuilt one Stat Point outside every range it kept
 *   npm run score -- --merge <run.json> --census   a run's census: its work counted by kind, and the biggest hits
 *   npm run score -- --tier fast --verify hidden   with no sheet, each hit's rows under every single hidden item and
 *                                           ability checked to lie within what the reading under all of them kept
 *   npm run score -- --tier full --verify probes   replay each reused turn probe and compare its answer
 *   npm run score -- --tier fast --verify trace,rows,targets   compare the three simulator shortcuts in fleet jobs too
 *   npm run score -- --mimic-dir a,b,c --log <file>   one queue over several folders, in that order, each record
 *                                           added to <file> as it ends: run again to go on from where it stopped
 *
 * Flags: --tier quick|fast|full --test <test>[,<test>...] --timings <run.json> --only <id>[,<id>...] --views <v>[,<v>...] --threads <n> --budget <n> --certify <n>
 *        --trace --mimic-dir <dir>[,<dir>...] --log <file> --hosts <a,b,...>|@<file> --remote <command> --queue <dir> --dispatch <dir> --prepare <command> --background <units-file> --commit <sha> --in-line --out <file> --merge <file>...
 *        --baseline <file> --accept --replace <test>[,<test>...] --census --verify hidden,probes,trace,rows,targets,natures
 *
 * A view is who is inferred and from whose screen:
 *   p2@p1           player 2's Stat Points, from player 1's channel (p1 known)
 *   p1@p2           player 1's, from player 2's
 *   both@spectator  both sides', from a spectator's channel - a public replay
 *   p2@p1/closed    player 2's sets, from player 1's channel, with no sheet
 *   p1@p2/closed    player 1's, from player 2's
 * In an open view the inferred side has its open team sheet: species, items,
 * abilities, moves and natures are known, Stat Points are not. In a closed view
 * its sets are what its log shows (`setsFromLog`), the rest assumed, and what
 * it keeps holds under every item and ability the log never ruled out. The
 * closed views grade the battles `benchmark.js` marks `closed`, and any other
 * battle when `--only` and `--views` both name them, or a sweep's when
 * `--views` does. The formats outside VGC have no team sheets.
 *
 * The benchmark is five tests, each with its own verdict (`--test` runs some):
 *   open-one       VGC, open sheets, one side known      quick, fast, full
 *   open-both      VGC, open sheets, neither side known  quick, full
 *   closed-one     VGC, closed sheets, one side known    one case in quick, fast, full
 *   closed-both    VGC, closed sheets, neither known     one case in quick, full
 *   other-formats  generated battles of the other eight  seven cases in quick, full
 *
 * Each case is one battle from one view, and gets one result, the first that
 * applies:
 *   CRASH     the inference threw, the battle's input log does not replay it, or
 *             a Pokemon's count of spreads left disagrees with its membership
 *             test (`miscount`): the count is what precision is measured with
 *   REMOVED   a real spread is not among what the inference kept, for any
 *             Pokemon of an inferred side, seen or not - never allowed. With
 *             no sheet, the real set must be kept whole: the real spread
 *             under the real nature, an ability or item read off the log the
 *             real one, and every real move the log showed the Pokemon choose
 *             itself on its set (`closedMissed`). A spread lost with an
 *             unshown item or ability below the usage cut is counted separately.
 *   PASS      the rebuild reproduces the whole log
 *   GAVE UP   it does not, and a search limit left something untried
 *   NO MATCH  it does not, and no such limit was hit
 * Then for every Pokemon of an inferred side: how many spreads it kept, and
 * which stats are down to one value, and, when its real spread is one people
 * run (`usage-spreads.json`, which also gives the search its first guess),
 * where it ranks among those that survive. And what the case cost: rounds,
 * rebuilds, probes, passes and the simulator's events (`work.events`, every
 * event it dispatched for the inference), which are the same on every machine,
 * and CPU and wall seconds, which are not and decide nothing. The events are
 * the cost: a probe or a pass can grow a hundredfold inside and count one.
 * `inferenceMs` times only inferSpreads, excluding battle generation, loading
 * the usage snapshot, checking the answer and any range certification.
 *
 * The baseline, `scripts/fixtures/score-baseline.json`, holds each case's
 * result, spreads and events as of the last accepted run. A run fails when any
 * case is REMOVED, when a case's result gets worse, when a Pokemon keeps more
 * spreads than it did, when a case breaks more proofs it was handed than it did
 * (a turn the evidence called exact that the simulator plays otherwise), when a
 * case costs more than twice its events and three million more, or when one
 * test or one format costs a tenth more in all; a case the baseline has and the
 * run does not is a CRASH. A change that makes something worse on purpose - a
 * soundness fix that keeps more spreads, a search that buys results with time -
 * accepts a new baseline in the same commit, so the diff shows what got worse,
 * and names each test it makes worse or takes cases from with `--replace`. With
 * `--timings`, the CPU seconds are set beside that run's, the cases slowed most
 * listed: time the events do not count shows there.
 */

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { StringDecoder } from 'string_decoder';
import { execFileSync, spawn } from 'child_process';
import { once } from 'node:events';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { Worker, isMainThread, parentPort, workerData } from 'worker_threads';

import { battleLines } from './lib/protocol.mjs';
import { benchmarkCases, TESTS, testOf, VIEWS } from './lib/score-views.mjs';
import { battleDateOf, chosenMovesMissing, setsFromLog } from './lib/replay-source.mjs';
import { certifyRanges, inferSpreads } from './lib/inference/infer.mjs';
import { FUZZ_TURNS, fuzzRecipe, fuzzTeams, playFuzz } from './lib/fuzz.mjs';
import { mimicNames, mimicRecipe, mimicSource, playMimic, usageSpreads } from './lib/mimic.mjs';
import { expandedFormat } from './lib/formats.mjs';
import { plantOf, plantRecipe } from './lib/replay-plants.mjs';
import { gradeReplay } from './lib/replay-grade.mjs';
import { closedUsageFor, closedUsageShares, likelySpreads, outsideUsageFields, usualSpreads } from './lib/inference/usage.mjs';
import { candidateNatures, containsSpread, fullEvs } from './lib/inference/knowledge.mjs';
import { indexJoints, linksAllow } from './lib/inference/joints.mjs';
import { spareThreads } from './lib/speculate.mjs';

const require = createRequire(import.meta.url);
const { BattleStream, Dex, Teams, toID } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const { BATTLES, gradeBattleDate } = require('./fixtures/benchmark.js');

const ROOT = process.cwd();
const WORKER_ROLE = 'score-worker';
const BASELINE = 'scripts/fixtures/score-baseline.json';
const OUT_DIR = '.cache/score';
const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
// A search limit that left a candidate untried. The rounds' own endings -
// `searches`, `stalled`, `rounds` - end every inference that does not rebuild,
// so they tell a give-up from a dead end no better than the result does.
const SEARCH_LIMITS = new Set(['probes', 'redrawProbes', 'variants', 'choiceRounds', 'backtracks', 'dieBacktracks',
  'fallbackRebuilds', 'fallbackTotal', 'guessTries', 'deadline']);
const RANK = { PASS: 0, 'GAVE UP': 1, 'NO MATCH': 1, CRASH: 2, REMOVED: 3 };

// ------------------------------------------------------------------ one case

/** Play an input log in-process: the whole log, and each channel's view of it. */
async function replayInputLog(inputLog) {
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
  try {
    for (const line of inputLog.map(l => l.trimEnd()).filter(l => l.startsWith('>'))) await stream.write(line);
    const raw = stream.battle.log.join('\n');
    const channels = extractChannelMessages(raw, [-1, 0, 1, 2]);
    return { omniscient: channels[-1], channels };
  } finally {
    stream.destroy?.();
    await Promise.race([drain, Promise.resolve()]);
  }
}

let fuzzPool = null;

/**
 * The fuzz battles' team pool, as a hash: a fuzz battle's number picks from this
 * pool, which is read off the sheets in the repo, so a sheet added there
 * changes what every number plays.
 */
function poolPrint() {
  fuzzPool ||= fuzzTeams().teams;
  return crypto.createHash('sha256').update(JSON.stringify(fuzzPool.map(t => [t.label, Teams.pack(t.sets)]))).digest('hex').slice(0, 16);
}

/**
 * The spreads mimic battles draw from, as a hash: a new month of usage stats
 * plants other spreads in every mimic battle.
 */
function usagePrint() {
  const usage = usageSpreads();
  return usage && crypto.createHash('sha256').update(JSON.stringify(usage)).digest('hex').slice(0, 16);
}

/**
 * A battle as an input log, and the battle it plays here. A fuzz or mimic
 * battle's input log must play the battle as it was played (`same`). A
 * recording is graded on the battle its input log plays under the pinned
 * simulator, which a few no longer play the way they were saved (`asSaved`):
 * either way it is a battle the real teams played, which is all a grade needs.
 */
async function battleOf(id, mimicDir = null) {
  const fixtureDate = gradeBattleDate(id);
  const plant = plantOf(id);
  if (plant || id.startsWith('fuzz:')) {
    fuzzPool ||= fuzzTeams().teams;
    const played = await playFuzz(plant ? plantRecipe({ formatid: plant.format, n: id, varied: plant.kind === 'fuzz', cap: plant.cap })
      : fuzzRecipe(Number(id.slice(5)), fuzzPool, FUZZ_TURNS));
    const replayed = await replayInputLog(played.inputLog);
    const same = battleLines(replayed.channels[1]).join('\n') === battleLines(played.ch1).join('\n');
    return { inputLog: played.inputLog, replayed, same, asSaved: null, battleDate: fixtureDate };
  }
  if (id.startsWith('mimic:')) {
    const source = mimicDir ? mimicSource(mimicDirsOf(mimicDir), id.slice('mimic:'.length)) : undefined;
    const refused = [];
    const recipe = mimicRecipe(id, source, refused);
    if (!recipe) throw new Error(`${id}: ${refused[0] || 'no open sheet for a side'}`);
    const played = await playMimic(recipe);
    const replayed = await replayInputLog(played.inputLog);
    const same = battleLines(replayed.channels[1]).join('\n') === battleLines(played.ch1).join('\n');
    return { inputLog: played.inputLog, replayed, same, asSaved: null, battleDate: fixtureDate, usageFormat: id.slice(6).replace(/-\d+$/, '') };
  }
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, id), 'utf8'));
  const inputLog = Array.isArray(data.inputLog) ? data.inputLog : String(data.inputLog || '').split('\n');
  const replayed = await replayInputLog(inputLog);
  const saved = Array.isArray(data.log) ? data.log : String(data.log || '').split('\n');
  const lines = l => battleLines(l).join('\n');
  const asSaved = !data.log || lines(replayed.omniscient) === lines(saved);
  const battleDate = fixtureDate || (id.includes('/scripted/') ? null : battleDateOf(saved, data.timestamp));
  return { inputLog, replayed, same: true, asSaved, battleDate };
}

// Every spread there is: at most 32 in a stat, at most 66 in all.
const ALL_SPREADS = 136663185;
const COUNT_SAMPLES = 2000;

/**
 * Whether a Pokemon's count of spreads left agrees with its own membership
 * test, which is separate code: of `COUNT_SAMPLES` spreads drawn evenly from
 * every spread there is, about count / ALL_SPREADS of them must be possible. The
 * count is what the grade calls precision, so a count that goes wrong would
 * pass for a precision gain; this catches one wrong by far more than chance
 * allows. Null when they agree, else what disagrees. The draws are fixed by
 * `key`, so a case grades the same every time.
 */
function miscount(p, key, natures = null) {
  let x = Number.parseInt(crypto.createHash('sha256').update(key).digest('hex').slice(0, 8), 16) >>> 0;
  const next = () => { x = (x + 0x6D2B79F5) >>> 0; let t = x; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  let hits = 0;
  for (let n = 0; n < COUNT_SAMPLES;) {
    const v = STATS.map(() => Math.floor(next() * 33));
    if (v.reduce((a, b) => a + b, 0) > 66) continue;
    n++;
    // Where the nature is unknown too, a spread is counted once per nature it
    // stays possible with, so a nature is drawn with it.
    const nature = natures ? natures[Math.floor(next() * natures.length)] : null;
    if (p.contains(Object.fromEntries(STATS.map((s, i) => [s, v[i]])), nature)) hits++;
  }
  const share = p.spreads / (ALL_SPREADS * (natures ? natures.length : 1));
  const expected = COUNT_SAMPLES * share;
  const spread = Math.sqrt(expected * (1 - share));
  if (Math.abs(hits - expected) <= 6 * spread + 3) return null;
  return `counts ${p.spreads.toLocaleString('en')} spreads left, but ${hits} of ${COUNT_SAMPLES} spreads drawn at random are possible (about ${Math.round(expected)} expected)`;
}

/**
 * What a closed sheet read off the log and got wrong for one Pokemon: an
 * ability or item it read that is not the real one, and a real move the log
 * showed it choose (with no `[from]`, or a lock) that the set does not carry.
 * A move called through another (Sleep Talk, Metronome) or copied (Dancer) is
 * not shown as its own; neither is one used while transformed. A `|replace|`
 * says every move shown in its position since the last switch-in, under
 * whatever name, was the Pokemon it names; an Ally Switch moves who stands in
 * each position, and the moves shown there move with them.
 */
function closedMissed(lines, side, team, i, read, dex, asRead = read) {
  const real = team[i];
  const out = [];
  // Only the log's own read is fact: a forced disguise can leave the witness
  // claiming an item or ability no line ever printed.
  if (asRead.boxes?.ability === 'read' && toID(asRead.ability) !== toID(real.ability)) out.push(`ability ${real.ability}`);
  if (asRead.boxes?.item === 'read' && toID(asRead.item) !== toID(real.item)) out.push(`item ${real.item || 'none'}`);
  return out.concat(chosenMovesMissing(lines, side, real, read, dex, asRead).map(move => `move ${move}`));
}

/** One battle from one view, graded. */
// The shortcuts `--verify` can check the slow way in a fleet run, by the name
// of their switch (`ENCOREABLE_VERIFY_<NAME>`): those read when they are asked.
const VERIFIABLE = ['hidden', 'probes', 'trace', 'rows', 'targets', 'natures'];

// A closed view infers one side. When any of its real sets is outside the
// usage cut, its real team is outside the world the cut searches, so a spread
// lost through a link to that set (a Speed order against an Iron Ball) is
// outside the cut as well; it is counted apart (`teammateOutsideCut`).
const realRemoved = p => !!p.misread?.length || (!p.kept && !p.outsideUsageCut?.length && !p.teammateOutsideCut);

/**
 * A generated battle of a format outside VGC, graded as the held-out audits
 * grade it (`replay-grade.mjs`): the hidden sets read off the log, the rebuild
 * replayed from fresh commands. A search that found no legal start proves
 * nothing, like one that ended early.
 */
async function runFormatCase(plant, view, { trace = false, budget = 1 } = {}) {
  const started = performance.now();
  let kept = null;
  const row = await gradeReplay({ ...plant, channel: VIEWS[view].channel }, trace, (detail) => { kept = detail; }, budget);
  const { inf, pokemon = [] } = kept || {};
  const work = Object.fromEntries(['rounds', 'rebuilds', 'probes', 'passes', 'events'].map(k => [k, inf?.work?.[k] ?? null]));
  const result = { REMOVED: 'REMOVED', CRASH: 'CRASH', INCOMPATIBLE: 'CRASH', NO_START: 'NO MATCH' }[row.result]
    || (row.complete ? 'PASS' : inf.limits?.length ? 'GAVE UP' : 'NO MATCH');
  return {
    id: plant.id, view, format: plant.format, ...(row.battle ? { battle: row.battle } : {}),
    result, sound: row.result !== 'REMOVED', complete: row.complete, stop: row.stop ?? null, limits: inf?.limits || [],
    pokemon: pokemon.map(p => (row.outside?.length ? { ...p, teammateOutsideCut: true } : p)),
    ...(row.result === 'REMOVED' ? { error: [...row.removed, ...row.misread.map(m => `misread ${m}`), ...row.invalid.map(p => `${p}: the rebuild's own set removed`)].join('; ') } : {}),
    ...(row.error ? { error: row.error } : {}),
    work, cpu: row.cpu ?? null, census: inf?.census ?? null,
    broken: row.broken || 0,
    ...(row.warnings ? { brokenAt: row.warnings.map(w => `turn ${w.turn}: ${w.expected} / ${w.actual}`) } : {}),
    ...(row.diff ? { stoppedOn: { turn: row.diff.turn, expected: row.diff.expected, actual: row.diff.actual ?? null } } : {}),
    seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
  };
}

async function runCase(id, view, { budget = 1, trace = false, mimicDir = null, parallel = null, certify = 0, verify = [] } = {}) {
  const started = Date.now();
  // A shortcut checked the slow way as the case runs (`--verify`): read where
  // it is asked, so a worker that serves many cases takes each job's own.
  for (const name of VERIFIABLE) {
    if (verify.includes(name)) process.env[`ENCOREABLE_VERIFY_${name.toUpperCase()}`] = '1';
    else delete process.env[`ENCOREABLE_VERIFY_${name.toUpperCase()}`];
  }
  const base = { id, view };
  const plant = plantOf(id);
  if (expandedFormat(plant?.format)) return runFormatCase(plant, view, { trace, budget });
  try {
    const { infer, channel, closed } = VIEWS[view];
    const { inputLog, replayed, same, asSaved, battleDate, usageFormat } = await battleOf(id, mimicDir);
    if (!same) return { ...base, result: 'CRASH', error: 'the input log does not replay the battle', seconds: 0 };
    // The battle the case plays, as a hash: a change to the fuzz generator, the
    // mimic replay, a recording or the pin can play another battle under the
    // same name, and its baseline is then not this battle's. Keep the player
    // metadata in the hash so existing baseline identities stay comparable.
    const fingerprintLines = battleLines(replayed.omniscient, { keepPlayerMetadata: true });
    base.battle = crypto.createHash('sha256').update(fingerprintLines.join('\n')).digest('hex').slice(0, 16);
    const start = inputLog.find(l => l.startsWith('>start '));
    const formatid = JSON.parse(start.slice(start.indexOf('{'))).formatid;
    const snapshot = closed ? closedUsageFor(formatid, battleDate, usageFormat) : null;
    if (closed) Object.assign(base, {
      usageMonth: snapshot?.month ?? null,
      usageFormat: snapshot?.format ?? null,
      usageFormatFallback: snapshot?.formatFallback ?? false,
    });
    const players = [];
    for (const line of inputLog) {
      const m = /^>player (p[12]) /.exec(line);
      if (m && !players[Number(m[1][1]) - 1]) players[Number(m[1][1]) - 1] = JSON.parse(line.slice(line.indexOf('{')));
    }
    const truth = players.map(p => Teams.unpack(p.team));
    const known = [0, 1].map(s => !infer.includes(`p${s + 1}`));
    const zero = Object.fromEntries(STATS.map(s => [s, 0]));
    // With closed sheets the inferred side is what its log shows, in team
    // preview order, which is the team's: everything else is assumed.
    const sets = truth.map((team, s) => (known[s] ? team
      : closed ? setsFromLog(replayed.channels[channel], `p${s + 1}`, formatid, { standIn: true, channel }).sets
        : team.map(set => ({ ...set, evs: { ...zero } }))));
    if (closed) {
      const base = species => Dex.forFormat(formatid).species.get(species).baseSpecies;
      for (const [s, team] of sets.entries()) {
        if (known[s]) continue;
        const off = team.findIndex((set, i) => base(set.species) !== base(truth[s][i]?.species));
        if (team.length !== truth[s].length || off >= 0) throw new Error(`p${s + 1}'s sets read off the log are not its team in order${off >= 0 ? ` (slot ${off + 1})` : ''}`);
      }
    }
    const usage = usageSpreads()?.spreads || null;
    const dex = Dex.forFormat(formatid);
    const natures = closed ? candidateNatures(dex) : null;
    const inferenceStart = performance.now();
    const inf = await inferSpreads({
      formatid, sets, known, playerNames: players.map(p => p.name), observed: replayed.channels[channel], channel,
      sampleSeed: 1, threads: 1, budgetScale: budget, usage, parallel, battleDate, usageFormat,
      truth: Object.fromEntries(truth.flatMap((team, s) => (known[s] ? [] : team.map((set, i) => [`p${s + 1}:${i}`, set.evs || {}])))),
      ...(trace ? { onProgress: m => fs.writeSync(2, `[${id} ${view}] ${m}\n`) } : {}),
    });
    base.inferenceMs = Math.round(performance.now() - inferenceStart);
    // A cause with this battle's names taken out, so that cases with one cause
    // count together: every Pokemon is X, and every move, item and ability
    // either sheet has is named by its kind.
    const all = truth.flat();
    const esc = x => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const names = (list, as) => [...new Set(list.filter(Boolean))].sort((a, b) => b.length - a.length).map(n => [new RegExp(`(?<![A-Za-z])${esc(n)}(?![A-Za-z])`, 'g'), as]);
    const swaps = [
      ...names(all.flatMap(set => [set.name, set.species, dex.species.get(set.species).baseSpecies]), 'X'),
      ...names(all.flatMap(set => set.moves.map(m => dex.moves.get(m).name)), 'a move'),
      ...names(all.map(set => dex.items.get(set.item).name), 'an item'),
      ...names(all.map(set => dex.abilities.get(set.ability).name), 'an ability'),
    ];
    const plain = text => swaps.reduce((t, [re, as]) => t.replace(re, as), String(text)).replace(/\bp[1-4][a-d]?: /g, '');
    const lineKind = (l) => {
      const parts = String(l || '').split('|');
      const from = /\[from\] ([^|]+)/.exec(String(l || ''))?.[1];
      return `${parts[1] || 'nothing'}${from ? ` from ${plain(from)}` : ''}`;
    };
    // A broken proof by the line it broke on: the same line on another HP,
    // the same kind of line for another Pokemon, or another line altogether.
    const brokenKind = (w) => {
      const [e, a] = [String(w.expected || '').split('|'), String(w.actual || '').split('|')];
      if (lineKind(w.expected) !== lineKind(w.actual)) return `${lineKind(w.expected)} where the rebuild has ${lineKind(w.actual)}`;
      if (e[2] !== a[2]) return `${lineKind(w.expected)}: another Pokemon first`;
      return `${lineKind(w.expected)}: ${HP_AT[e[1]] ? 'another amount' : `another ${e.findIndex((x, n) => x !== a[n]) === 4 && e[1] === 'move' ? 'target' : 'outcome'}`}`;
    };
    const pokemon = [];
    for (const p of inf.pokemon) {
      if (p.known) continue;
      const [s, i] = [Number(p.side[1]) - 1, Number(p.id.split(':')[1])];
      const real = Object.fromEntries(STATS.map(x => [x, truth[s][i].evs?.[x] || 0]));
      // Where the real spread ranks among the spreads people run that survive:
      // only for a Pokemon whose real spread is one people run.
      const isReal = e => STATS.every(x => e[x] === real[x]);
      const usual = usualSpreads(usage, dex, truth[s][i]);
      const { likely } = likelySpreads(usual, p.contains);
      const rank = usual.some(u => isReal(u.evs)) ? likely.findIndex(l => isReal(l.evs)) + 1 || null : undefined;
      // With a closed sheet the nature is unknown as well: the real spread must
      // survive under the real nature, and what the log was read to show must
      // be real - its own read for items and abilities, either reading for
      // moves, one of which a forced disguise can rewrite.
      const misread = closed ? closedMissed(replayed.channels[channel], `p${s + 1}`, truth[s], i, (inf.sets || sets)[s][i], dex, sets[s][i]) : [];
      const fields = ['item', 'ability'];
      const outsideUsageCut = closed ? outsideUsageFields(snapshot, dex, sets[s][i], truth[s][i]) : [];
      const eq = closed ? inf.equipment?.get(p.id) : null;
      let eqKept = true;
      if (eq && !outsideUsageCut.length) {
        const realItemId = toID(truth[s][i].item);
        const realAbilId = toID(truth[s][i].ability);
        const checkItem = sets[s][i].boxes?.item === 'assumed';
        const checkAbil = sets[s][i].boxes?.ability === 'assumed';
        const hasItem = !checkItem || eq.items.some(x => toID(x) === realItemId);
        const hasAbil = !checkAbil || eq.abilities.some(x => toID(x) === realAbilId);
        const cls = eq.classes?.find(c => (!checkItem || c.items.some(x => toID(x) === realItemId))
          && (!checkAbil || c.abilities.some(x => toID(x) === realAbilId)));
        eqKept = hasItem && hasAbil && (!eq.classes?.length || (!!cls && containsSpread(cls.knowledge, real, truth[s][i].nature)));
      }
      pokemon.push({
        id: p.id, species: p.species, seen: p.seen, kept: (closed ? (p.contains(real, truth[s][i].nature) && eqKept) : p.contains(real)) && !misread.length, spreads: p.spreads,
        ...(closed ? {
          usageData: fields.filter(field => closedUsageShares(snapshot, dex, sets[s][i], field)),
          outsideUsageCut,
          ...(eq ? { itemsLeft: eq.items.length, abilitiesLeft: eq.abilities.length, equipClasses: eq.classes?.length || 1 } : {}),
        } : {}),
        ...(misread.length ? { misread } : {}),
        // The spread the rebuild used: when the rebuild reproduces the log, it is
        // a spread the log allows, so it must have survived too.
        witness: p.contains(p.used),
        exact: STATS.filter(x => p.stats[x]?.count === 1),
        ...(rank === undefined ? {} : { rank, likely: likely.length }),
        miscounted: miscount(p, `${id} ${view} ${p.id}`, natures),
      });
    }
    const teamOutsideCut = pokemon.some(p => p.outsideUsageCut?.length);
    if (teamOutsideCut) for (const p of pokemon) if (!p.outsideUsageCut?.length) p.teammateOutsideCut = true;
    // Every Pokemon of an inferred side is graded, once: one the inference left
    // out, or called known, would hide what it removed.
    const expected = truth.flatMap((team, s) => (known[s] ? [] : team.map((_, i) => `p${s + 1}:${i}`)));
    const graded = pokemon.map(p => p.id);
    const missing = expected.filter(x => graded.filter(y => y === x).length !== 1);
    const stray = graded.filter(x => !expected.includes(x));
    if (missing.length || stray.length) {
      return { ...base, result: 'CRASH', error: `the inference graded ${graded.join(', ') || 'no Pokemon'}, expected ${expected.join(', ')}`, seconds: Number(((Date.now() - started) / 1000).toFixed(1)) };
    }
    // The planted spread is one spread: a removal that misses it shows only
    // when another spread it removed is tried. On a sample of the cases that
    // rebuilt (`--certify <n>`, one in n by the case's name), each stat of
    // each seen Pokemon is rebuilt one Stat Point outside its range, as
    // `npm run reconstruct -- --certify --outside` does: one that reproduces
    // the log is a spread the replay allows and the inference removed.
    let certified = null;
    const drawn = certify > 0 && Number.parseInt(crypto.createHash('sha256').update(`certify ${id} ${view}`).digest('hex').slice(0, 8), 16) % certify === 0;
    if (drawn && inf.complete) {
      const proof = await certifyRanges(inf, {
        formatid, sets, known, battleDate, usageFormat, playerNames: players.map(p => p.name),
        observed: replayed.channels[channel], channel, sampleSeed: 1, threads: 1, outside: true,
      });
      const ends = Object.values(proof).flatMap(stats => Object.values(stats).flatMap(c => [c.min, c.max]));
      certified = {
        ends: ends.length,
        proved: ends.filter(Boolean).length,
        outside: Object.entries(proof).flatMap(([pid, stats]) => Object.entries(stats).flatMap(([stat, c]) => (c.outside || []).map(value => `${pid} ${stat} ${value}`))),
      };
    }
    // Each check on its own, so one failing does not hide another; `result`
    // sums them up.
    const limits = inf.limits || [];
    let rejectedTeam = null;
    if (inf.joints?.length) {
      // Individual ranges can keep every real spread while a link rules out
      // their combination. Grade the teams together, too.
      const linked = indexJoints(inf.joints);
      const team = (spreadOf) => new Map(truth.flatMap((sets, s) => sets.map((set, i) => [
        `p${s + 1}:${i}`, fullEvs(spreadOf(set, s, i)),
      ])));
      if (!linksAllow(linked, team(set => set.evs)) && !teamOutsideCut) rejectedTeam = 'real';
      else if (inf.complete && !linksAllow(linked, team((set, s, i) => known[s] ? set.evs : inf.picks[s][i]))) rejectedTeam = 'rebuilt';
    }
    const sound = !rejectedTeam && !pokemon.some(realRemoved)
      && (!inf.complete || pokemon.every(p => p.witness)) && !certified?.outside.length;
    // The closed search's own 'searches' marks readings left untried, so it
    // tells a give-up there even though the open search's does not.
    const limitHit = limits.some(l => SEARCH_LIMITS.has(l)) || !!(closed && limits.includes('searches'));
    const wrongCount = pokemon.find(p => p.miscounted);
    const result = !sound ? 'REMOVED' : wrongCount ? 'CRASH' : inf.complete ? 'PASS' : limitHit ? 'GAVE UP' : 'NO MATCH';
    return {
      ...base, result, sound, complete: inf.complete, limitHit, asSaved, stop: inf.stop, limits, pokemon,
      ...(wrongCount ? { error: `${wrongCount.id} ${wrongCount.species}: ${wrongCount.miscounted}` } : {}),
      ...(rejectedTeam ? { error: `a cross-Pokémon link ruled out the ${rejectedTeam} team` } : {}),
      ...(certified ? { certified } : {}),
      ...(certified?.outside.length ? { error: `a spread outside what was kept rebuilds the log: ${certified.outside.join(', ')}` } : {}),
      work: { rounds: inf.work.rounds, rebuilds: inf.work.rebuilds, probes: inf.work.probes, passes: inf.work.passes ?? null, events: inf.work.events ?? null },
      cpu: inf.cpu ?? null,
      // What the inference did, counted by kind (`census.mjs`): never graded.
      census: inf.census ?? null,
      // Each proof a rebuild was handed that broke under its own dice and
      // choices: the evidence called a turn exact that the simulator plays
      // otherwise. It removes nothing, but it is a bug in what is handed on,
      // whatever the result.
      // Each real spread a step removed on the way, whatever the result kept:
      // the step, and the events that did it - the first time, of every start.
      ...(inf.lost?.length ? { lost: inf.lost.filter((l, n, list) => list.findIndex(o => o.id === l.id) === n).map(l => ({ ...l, cause: l.by.length ? plain(l.by[0].what) : l.step })) } : {}),
      broken: (inf.warnings || []).length,
      ...(inf.warnings?.length ? { brokenAt: inf.warnings.slice(0, 3).map(w => `turn ${w.turn}: ${w.expected} / ${w.actual}`), brokenKind: brokenKind(inf.warnings[0]) } : {}),
      // The line the rebuild kept stopped on, where it did not reproduce the log.
      ...(!inf.complete && inf.built?.report?.diffs?.[0] ? { stoppedOn: (d => ({ turn: d.turn, expected: d.expected, actual: d.actual ?? null, kind: brokenKind(d) }))(inf.built.report.diffs[0]) } : {}),
      seconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    };
  } catch (err) {
    return { ...base, result: 'CRASH', error: String(err?.stack || err).split('\n').slice(0, 3).join(' | '), seconds: Number(((Date.now() - started) / 1000).toFixed(1)) };
  }
}

// ------------------------------------------------------------- the run

/** The folders or replay bundles of `--mimic-dir`, comma-separated. */
const mimicDirsOf = mimicDir => mimicDir.split(',');

/**
 * The census of a run (`census.mjs`): every count summed over its cases, the
 * simulator events of each kind of work as a share of all its events, and the
 * hits whose row classes span the most slots. Counted work, not time: what to
 * look at is work that produced nothing, a shortcut declined for one reason
 * over and over, and a hit far bigger than the rest.
 */
function printCensus(records) {
  const sum = new Map();
  const hits = [];
  let events = 0;
  let counted = 0;
  for (const r of records) {
    if (!r.census) continue;
    counted++;
    events += r.work?.events || 0;
    for (const [k, n] of Object.entries(r.census.counts)) sum.set(k, (sum.get(k) || 0) + n);
    for (const h of r.census.hits) hits.push({ ...h, at: keyOf(r) });
  }
  console.log(`\ncensus of ${counted} case(s), ${millions(events)} events in all`);
  for (const [k, n] of [...sum].sort((a, b) => a[0].localeCompare(b[0]))) {
    const share = k.endsWith(' events') && events ? `  ${(100 * n / events).toFixed(1).padStart(5)}% of all events` : '';
    console.log(`  ${k.padEnd(72)} ${n.toLocaleString('en').padStart(16)}${share}`);
  }
  console.log('\nthe biggest hits by row slots (target HP x source HP x attack x defence classes)');
  for (const h of hits.sort((a, b) => b.slots - a.slots).slice(0, 10)) {
    console.log(`  ${h.slots.toLocaleString('en').padStart(12)}  ${h.dims.join(' x ').padEnd(18)} ${h.at}: ${h.what}`);
  }
}

/** Every case of the tier, in list order, then view order. */
function casesOf({ tier, only, views, tests, mimicDir = null }) {
  // A closed view grades the battles marked `closed` (in the quick slice,
  // only the cases `closedQuick` names), another battle only when `--only`
  // and `--views` both name it, and a sweep's games only when `--views` does.
  const picked = views.length < Object.keys(VIEWS).length;
  // Games outside the benchmark - a sample of the crawled corpus - are graded
  // from their own directory, all of them unless `only` names some. None has a
  // baseline: a sweep looks for what was removed, crashed or gave up.
  if (mimicDir) {
    const ids = only || mimicDirsOf(mimicDir).flatMap(d => mimicNames(d).map(name => `mimic:${name}`));
    for (const id of ids) if (!id.startsWith('mimic:')) throw new Error(`--mimic-dir grades mimic battles only, not ${id}`);
    const once = new Set();
    for (const id of ids) {
      if (once.has(id)) throw new Error(`--mimic-dir: ${id} is in two inputs`);
      once.add(id);
    }
    return ids.flatMap(id => views.filter(view => picked || !VIEWS[view].closed).map(view => ({ id, view })));
  }
  return benchmarkCases({ tier, only, views, tests });
}

/**
 * The cases longest first, by the seconds each took in an earlier run (one it
 * lacks counts as that run's median): the longest start first, so they end
 * nearest the rest.
 */
function longestFirst(cases, cost) {
  return cases.map((c, k) => ({ c, k, t: cost(c) })).sort((a, b) => b.t - a.t || a.k - b.k).map(x => x.c);
}

/** The seconds each case took in an earlier run; one it lacks, that run's median. */
function costOf(timings) {
  const seconds = new Map((timings?.records || []).map(r => [keyOf(r), r.seconds || 0]));
  const known = [...seconds.values()].sort((a, b) => a - b);
  const typical = known.length ? known[Math.floor(known.length / 2)] : 0;
  return c => seconds.get(keyOf(c)) ?? typical;
}

// A machine out of memory stops answering, to the person at it too. Below
// MEM_ROOM free, a machine begins no case and no start run ahead; below
// MEM_FLOOR, the case it began last is stopped and handed back. Both are
// capped by a share of the machine's memory, for a small one.
const GB = 2 ** 30;
const MEM_ROOM = Math.min(8 * GB, 0.25 * os.totalmem());
const MEM_FLOOR = Math.min(3 * GB, 0.1 * os.totalmem());
// How often the pool's own thread, which runs no case, reads the machine's memory.
const MEM_MS = 1000;

/** Bytes the machine can still hand out without swapping: MemAvailable. */
function memAvailable() {
  try {
    const kb = /^MemAvailable:\s+(\d+) kB/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))?.[1];
    if (kb) return Number(kb) * 1024;
  } catch { /* not Linux */ }
  return os.freemem();
}

/**
 * Another person's session on this machine, at its screen or logged in from
 * elsewhere: a machine someone uses is theirs, and gets none of our work. A
 * system account's (the login screen's) and our own do not count, nor one
 * that is only closing.
 */
function occupied() {
  try {
    const me = os.userInfo().username;
    const out = execFileSync('loginctl', ['list-sessions', '--no-legend'], { encoding: 'utf8', timeout: 5000 });
    return out.split('\n').some((line) => {
      const [, uid, user] = line.trim().split(/\s+/);
      return Number(uid) >= 1000 && user !== me && /\s(active|online)\s/.test(` ${line} `);
    });
  } catch {
    return false;
  }
}

/**
 * Cases on a pool of worker threads, each asking `take` for its next - `{ at,
 * id, view, ... }`, or null when none is left - and handing its record to
 * `put`. A thread with no case left is a thread to spare: the cases still
 * running begin the starts their search would run next on it
 * (`speculate.mjs`), which changes how soon they end, never what they find.
 * This thread watches the machine's memory (`MEM_ROOM`). With `handBack`, a
 * case stopped here goes to it: the case begun last when memory runs low, and
 * every case when `leave()` says why the machine must be left now. A thread
 * whose case was stopped starts afresh and asks `take` again.
 */
async function runPool(threads, most, take, put, { handBack = null, leave = null } = {}) {
  const size = Math.max(1, Math.min(threads, most));
  const spare = new Int32Array(new SharedArrayBuffer(4));
  spare[0] = Math.max(0, threads - size);
  const gate = new Int32Array(new SharedArrayBuffer(8));
  gate[0] = 1;
  const busy = new Map();
  const stopped = new Set();
  let calm = 0;
  const stop = (worker, job, why, memory) => {
    busy.delete(worker);
    stopped.add(worker);
    console.error(`${job.id} ${job.view} handed back: ${why}`);
    worker.terminate();
    handBack(job.at, memory ? 'memory' : 'leave');
  };
  const watch = setInterval(() => {
    const free = memAvailable();
    Atomics.store(gate, 0, free >= MEM_ROOM ? 1 : 0);
    if (!handBack || !busy.size) return;
    const why = leave?.();
    if (why) {
      for (const [worker, job] of [...busy]) stop(worker, job, why, false);
      return;
    }
    if (free >= MEM_FLOOR || Date.now() < calm) return;
    // The case begun last: the least work lost.
    const [worker, job] = [...busy].reduce((a, b) => (b[1].since > a[1].since ? b : a));
    stop(worker, job, `${(free / GB).toFixed(1)} GB of memory left`, true);
    calm = Date.now() + 10 * MEM_MS;
  }, MEM_MS);
  watch.unref();
  const slot = () => new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { role: WORKER_ROLE, spare, gate } });
    const feed = async () => {
      const job = await take();
      if (job) busy.set(worker, { at: job.at, id: job.id, view: job.view, since: Date.now() });
      worker.postMessage(job);
    };
    worker.on('message', ({ at, record }) => {
      if (stopped.has(worker)) return;
      busy.delete(worker);
      put(at, record);
      feed();
    });
    worker.on('error', (err) => { if (!stopped.has(worker)) reject(err); });
    worker.on('exit', () => {
      if (stopped.delete(worker)) { slot().then(resolve, reject); return; }
      Atomics.add(spare, 0, 1);
      resolve();
    });
    feed();
  });
  await Promise.all(Array.from({ length: size }, slot));
  clearInterval(watch);
}

const progress = (done, total, record, started, host = '') => `[${done}/${total}] ${record.id} ${record.view}: ${record.result} ${record.seconds}s (${((Date.now() - started) / 1000).toFixed(0)}s)${host && ` ${host}`}`;

/** The cases on this machine's threads; results in case order. */
async function runCases(cases, threads, job, onRecord = null) {
  const out = new Array(cases.length);
  const started = Date.now();
  let next = 0;
  let done = 0;
  await runPool(threads, cases.length, async () => {
    if (next >= cases.length) return null;
    const at = next++;
    return { at, ...job, ...cases[at] };
  }, (at, record) => {
    out[at] = record;
    onRecord?.(record);
    console.error(progress(++done, cases.length, record, started));
  });
  return out;
}

// What a machine serving a run (`--serve`) says on stdout starts with this:
// anything else there - the shell's, npm's - is not for the run.
const TAG = '@score ';
// How long, after the first machine says it is there, each machine gets one
// case only, until every machine's threads have asked: the longest cases go
// one to a machine, not all to the first ones up.
const GATHER_MS = 120_000;
// A machine that does not start, or stops while cases are left, is asked again
// after RETRY_MS, twice as long each time it fails again, up to RETRY_MOST_MS.
const RETRY_MS = 30_000;
const RETRY_MOST_MS = 600_000;
// How often the supervisor looks: machines to start, a host file to read again,
// cases that ran too long.
const TICK_MS = 5_000;
// Once no case waits, a free thread on a machine with nothing of its own to
// run takes another copy of a case whose newest copy has run twice as long as
// it took before, and at least STRAGGLE_MS (STRAGGLE_UNTIMED_MS when no earlier
// run timed it): its machine may have slowed down or hung. Three copies at
// most; the first record back counts, and every copy finds the same.
const STRAGGLE_MS = 60_000;
const STRAGGLE_UNTIMED_MS = 600_000;
// A case handed back this many times for memory is CRASH.
const MOST_BACK = 4;
// With no machine up this long, the cases left are CRASH.
const NONE_UP_MS = 900_000;
// How often a serving machine measures what others use of its cores.
const LOAD_MS = 10_000;
// A serving machine that leaves because another person uses it ends with this.
const TAKEN_EXIT = 3;
const cpuBusy = () => os.cpus().reduce((sum, c) => sum + c.times.user + c.times.nice + c.times.sys + c.times.irq, 0);

/**
 * This machine's threads, for a run handed out from elsewhere (`--hosts`): a
 * line on stdout for each thread that wants a case, and one back on stdin, the
 * case or null; a line on stdout for each record. It ends when its threads
 * have no case left, or at once when its stdin closes. A thread asks only while
 * the cores others' work leaves free outnumber the cases running here, and
 * while the machine has `MEM_ROOM` free, so a machine its user takes back hands
 * the queue to the others; a case stopped because memory ran low goes back
 * (`{ at, back }`).
 */
async function serve(threads) {
  const say = msg => process.stdout.write(`${TAG}${JSON.stringify(msg)}\n`);
  // A machine someone uses is left at once, not held idle: an idle session
  // keeps one of its host's slots and its memory. The one that started it
  // asks again later (`RETRY_MS`).
  if (occupied()) {
    console.error('another person uses this machine: not serving');
    process.exit(TAKEN_EXIT);
  }
  // How long one thread takes over a fixed loop: crude, but it tells a
  // machine slowed down - throttled, or busy with another's work - from one
  // that is not.
  const t = process.hrtime.bigint();
  let x = 0;
  for (let i = 0; i < 1e8; i++) x = (x * 31 + i) | 0;
  const pace = Number(process.hrtime.bigint() - t) / 1e6 + (x & 0);
  const waiting = [];
  readline.createInterface({ input: process.stdin }).on('line', line => waiting.shift()?.(JSON.parse(line)));
  process.stdin.on('close', () => process.exit(1));
  // Others' cores: every core's busy time less this process's, over the last LOAD_MS.
  const cores = os.availableParallelism();
  let others = 0;
  let last = { at: Date.now(), busy: cpuBusy(), mine: process.cpuUsage() };
  const gated = [];
  let running = 0;
  let shown = Math.max(1, cores - 1);
  let taken = occupied();
  const room = () => !taken && running < Math.max(1, cores - 1 - Math.round(others)) && memAvailable() >= MEM_ROOM;
  const open = () => { while (gated.length && room()) { running++; gated.shift()(); } };
  setInterval(() => {
    const now = { at: Date.now(), busy: cpuBusy(), mine: process.cpuUsage() };
    const ms = now.at - last.at;
    const mine = (now.mine.user + now.mine.system - last.mine.user - last.mine.system) / 1000;
    // The limit moves only when others' use moves by a whole core: a load
    // that hovers near a half does not flip it back and forth.
    if (ms > 0) {
      const use = Math.max(0, (now.busy - last.busy - mine) / ms);
      if (Math.abs(use - others) >= 1) others = use;
    }
    last = now;
    const cases = Math.max(1, cores - 1 - Math.round(others));
    if (cases !== shown) console.error(`others use ${others.toFixed(1)} of ${cores} cores: up to ${Math.min(cases, threads)} case(s) here`);
    shown = cases;
    const someone = occupied();
    if (someone !== taken) console.error(someone ? 'another person uses this machine: no case here' : 'this machine is free again');
    taken = someone;
    // Every case here handed back and no thread waiting for one: nothing is lost by leaving.
    if (taken && !running) {
      console.error('another person uses this machine: leaving it');
      process.exit(TAKEN_EXIT);
    }
    open();
  }, LOAD_MS).unref();
  say({ hello: { host: os.hostname(), threads, pace, commit: commitOf(), dirty: dirtyOf(), pool: poolPrint(), usage: usagePrint() } });
  await runPool(threads, threads, () => new Promise((resolve) => {
    new Promise(go => { gated.push(go); open(); }).then(() => {
      waiting.push((c) => { if (!c) running--; resolve(c); });
      say({ want: true });
    });
  }), (at, record) => { running--; say({ at, record }); }, {
    handBack: (at, why) => { running--; say({ at, back: why }); open(); },
    leave: () => (taken ? 'another person uses this machine' : null),
  });
  process.exit(0);
}

/**
 * The cases handed out over machines, each started by `remote` (`{host}` the
 * machine's name) with `node scripts/local-score.mjs --serve` after it, in
 * this checkout's commit. `hosts` is a list, or `@<file>` with one name per
 * line or space, read again as the run goes: a name added starts, a name taken
 * out gets no more cases. A thread that is free takes the longest case left,
 * so a faster or larger machine takes more and none waits on a deal made in
 * advance; while several want one, the machine running fewest goes first. A
 * machine more than twice as slow as the fastest (`pace`) takes the shortest
 * case left instead: a long one there would end the run late. A machine that
 * does not start or stops - rebooted, taken back by its user, its connection
 * gone - is asked again, later each time it fails again, as long as cases are
 * left. The cases it held go back to the queue. A case counts as lost when the
 * process running it died: twice, and it is a CRASH. A connection gone
 * (`ssh`'s 255) is the machine's doing, and only six of those make a CRASH.
 * Once the queue is empty, cases that run far longer than they took before get
 * another copy elsewhere (`STRAGGLE_MS`). `cost(case)` is the seconds a case
 * took before. Results in case order; `onRecord` gets each one as it comes.
 */
async function runHosts(cases, hosts, remote, job, onRecord = null, cost = () => 0) {
  const out = new Array(cases.length);
  const queue = cases.map((_, at) => at);
  const lost = new Map();
  const running = new Map();
  const me = { commit: commitOf(), dirty: dirtyOf(), pool: poolPrint(), usage: usagePrint() };
  const started = Date.now();
  const sessions = [];
  const wants = [];
  const machines = new Map();
  let done = 0;
  let open = false;
  let gather = null;
  let upAt = Date.now();
  let tick = null;
  const hostFile = hosts.length === 1 && hosts[0].startsWith('@') ? hosts[0].slice(1) : null;
  let named = hosts;
  const readHosts = () => {
    if (!hostFile) return;
    try { named = fs.readFileSync(hostFile, 'utf8').split(/[\s,]+/).filter(Boolean); } catch { /* the last list stands */ }
  };
  readHosts();
  // Stopping the run stops the machines' share of it: each ends when its stdin closes.
  const children = new Set();
  process.on('exit', () => { for (const c of children) c.kill(); });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(1));
  const live = () => sessions.filter(s => !s.ended);
  // A record a machine sent is logged; a case lost too often is not, and runs again on a run started again.
  const finish = (at, record, host, sent = true) => {
    if (out[at]) return;
    out[at] = record;
    for (const s of running.get(at)?.on || []) s.held.delete(at);
    running.delete(at);
    if (sent) onRecord?.(record);
    console.error(progress(++done, cases.length, record, started, host));
    if (done === cases.length) tick?.();
  };
  // The case whose newest copy has run longest past twice its earlier time,
  // with fewer than three copies, none on `s`'s machine: a copy can land on a
  // machine that hangs too.
  const straggler = (s) => {
    let best = -1;
    let most = 0;
    for (const [at, r] of running) {
      if (r.on.size >= 3 || [...r.on].some(o => o.host === s.host)) continue;
      const before = cost(cases[at]);
      const over = Date.now() - r.latest - (before > 0 ? Math.max(STRAGGLE_MS, 2000 * before) : STRAGGLE_UNTIMED_MS);
      if (over > most) { most = over; best = at; }
    }
    return best;
  };
  const give = (s, at) => {
    s.held.add(at);
    const r = running.get(at) || { since: Date.now(), latest: 0, on: new Set() };
    if (r.on.size) console.error(`[${s.host}] copy ${r.on.size + 1} of ${cases[at].id} ${cases[at].view}, ${((Date.now() - r.since) / 1000).toFixed(0)}s on ${[...r.on].map(o => o.host).join(', ')}`);
    r.latest = Date.now();
    r.on.add(s);
    running.set(at, r);
    s.send({ at, ...job, ...cases[at] });
  };
  const dispatch = () => {
    if (!open && sessions.every(s => s.ended || s.asked >= s.hello?.threads)) open = true;
    const fastest = Math.min(...sessions.filter(s => s.hello && !s.ended).map(s => s.hello.pace));
    for (let j = wants.length; j--;) if (wants[j].ended) wants.splice(j, 1);
    const parked = [];
    for (;;) {
      let k = -1;
      for (let j = 0; j < wants.length; j++) {
        const s = wants[j];
        if ((open || !s.held.size) && (k < 0 || s.held.size < wants[k].held.size)) k = j;
      }
      if (k < 0) break;
      const [s] = wants.splice(k, 1);
      if (s.retired || done === cases.length) { s.send(null); continue; }
      // Not a case this machine handed back for memory, while another machine is up to take it.
      const up = live().filter(x => x.hello).length;
      const fits = (at) => { const on = lost.get(at)?.backOn; return !on?.has(s.host) || on.size >= up; };
      const q = s.hello.pace > 2 * fastest ? queue.findLastIndex(fits) : queue.findIndex(fits);
      if (q >= 0) { give(s, queue.splice(q, 1)[0]); continue; }
      const at = s.hello.pace > 2 * fastest ? -1 : straggler(s);
      if (at >= 0) { give(s, at); continue; }
      // Nothing to copy yet: a thread whose machine runs cases of its own
      // helps them (`speculate.mjs`); one on an idle machine waits for a copy.
      if (s.held.size) s.send(null);
      else parked.push(s);
    }
    wants.push(...parked);
  };
  const start = (host) => {
    const m = machines.get(host);
    m.next = Infinity;
    const child = spawn('sh', ['-c', `exec ${remote.replaceAll('{host}', host)} node scripts/local-score.mjs --serve`], { stdio: ['pipe', 'pipe', 'pipe'] });
    children.add(child);
    const s = { host, hello: null, asked: 0, ended: false, retired: false, held: new Set(), send: m => child.stdin.write(`${JSON.stringify(m)}\n`), child };
    sessions.push(s);
    m.session = s;
    child.stdin.on('error', () => {});
    readline.createInterface({ input: child.stderr }).on('line', line => console.error(`[${host}] ${line}`));
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.startsWith(TAG)) return;
      const msg = JSON.parse(line.slice(TAG.length));
      if (msg.hello) {
        const off = Object.keys(me).filter(k => msg.hello[k] !== me[k]);
        if (off.length) {
          console.error(`[${host}] left out: another checkout (${off.join(', ')})`);
          m.wrong = true;
          child.kill();
          return;
        }
        s.hello = msg.hello;
        m.delay = RETRY_MS;
        console.error(`[${host}] ${s.hello.threads} thread(s), pace ${s.hello.pace.toFixed(0)} ms`);
        gather ??= setTimeout(() => { open = true; dispatch(); }, GATHER_MS);
      } else if (msg.want) {
        s.asked++;
        wants.push(s);
      } else if (msg.back) {
        // Its machine ran low on memory, or its user came back: the case goes
        // first in the queue. A case four machines could not hold for memory
        // ends as a CRASH, not a loop, and goes to none of them again while
        // another machine is up.
        if (s.held.delete(msg.at)) {
          const r = running.get(msg.at);
          r?.on.delete(s);
          if (!r?.on.size && !out[msg.at]) {
            running.delete(msg.at);
            const l = lost.get(msg.at) || { died: 0, gone: 0 };
            if (msg.back === 'memory') {
              l.back = (l.back || 0) + 1;
              (l.backOn ||= new Set()).add(host);
            }
            lost.set(msg.at, l);
            console.error(`[${host}] handed back ${cases[msg.at].id} ${cases[msg.at].view}: ${msg.back === 'memory' ? `memory low (${l.back} time(s))` : 'machine in use'}`);
            if ((l.back || 0) < MOST_BACK) queue.unshift(msg.at);
            else finish(msg.at, { ...cases[msg.at], result: 'CRASH', error: `handed back ${l.back} times for memory, last on ${host}`, seconds: 0 }, host, false);
          }
        }
      } else if (s.held.has(msg.at) || !out[msg.at]) {
        s.held.delete(msg.at);
        finish(msg.at, msg.record, host);
      }
      dispatch();
    });
    child.on('close', (code) => {
      children.delete(child);
      s.ended = true;
      if (!s.hello || code !== 0) {
        m.next = Date.now() + (m.wrong ? RETRY_MOST_MS : m.delay);
        m.delay = Math.min(RETRY_MOST_MS, m.delay * 2);
      } else {
        m.next = Date.now();
      }
      for (const at of s.held) {
        const r = running.get(at);
        r?.on.delete(s);
        if (r?.on.size) continue;
        running.delete(at);
        const l = lost.get(at) || { died: 0, gone: 0 };
        if (code === 255) l.gone++; else l.died++;
        lost.set(at, l);
        if (l.died < 2 && l.gone < 6) queue.push(at);
        else finish(at, { ...cases[at], result: 'CRASH', error: `lost ${l.died + l.gone} times, last on ${host}`, seconds: 0 }, host, false);
      }
      queue.sort((a, b) => a - b);
      if (s.held.size) console.error(`[${host}] stopped (${code}) holding ${s.held.size} case(s)`);
      s.held.clear();
      dispatch();
    });
  };
  let lastRead = Date.now();
  while (done < cases.length) {
    if (hostFile && Date.now() - lastRead >= 60_000) { readHosts(); lastRead = Date.now(); }
    const wanted = new Set(named);
    for (const host of wanted) if (!machines.has(host)) machines.set(host, { next: 0, delay: RETRY_MS, session: null });
    for (const [host, m] of machines) {
      const s = m.session && !m.session.ended ? m.session : null;
      if (!wanted.has(host)) { if (s && !s.retired) { s.retired = true; console.error(`[${host}] taken out of the host list`); } continue; }
      if (s) s.retired = false;
      // A machine that ended well starts again only for cases left to run.
      if (!s && Date.now() >= m.next && (queue.length || running.size)) start(host);
    }
    if (live().some(s => s.hello)) upAt = Date.now();
    else if (Date.now() - upAt > NONE_UP_MS) break;
    dispatch();
    await new Promise((resolve) => { tick = resolve; setTimeout(resolve, TICK_MS); });
  }
  clearTimeout(gather);
  // Done: the machines still running copies, or waiting, stop now - a hung
  // one too, whose pipes would otherwise keep this process from ending.
  for (const s of live()) {
    s.child.stdin.end();
    s.child.kill();
    s.child.stdout.destroy();
    s.child.stderr.destroy();
  }
  return out.map((r, at) => r || { ...cases[at], result: 'CRASH', error: 'no machine ran this case' });
}

// --------------------------------------------------------- the shared queue

// A run handed to the shared queue (`--queue <dir>`) is a folder under
// `<dir>/runs/`: its `spec.json` (the commit, the job, the cases longest
// first with the seconds each took before), and as it goes `records.jsonl`,
// a record a line, `notes.log`, and `done` at its end; `cancel` there drops
// what it has not begun. One dispatcher (`--dispatch <dir>`) serves every run
// in the order they came, whatever their commit, and touches `<dir>/alive`
// while it runs.
const QUEUE_POLL_MS = 2_000;
// Reserve a case while a new worker connects and asks for its first one.
// A worker that never asks must not prevent more machines from starting.
const WORKER_START_MS = 15_000;
// A severed SSH connection may not deliver EOF promptly.
const BACKGROUND_LEASE_MS = 4 * QUEUE_POLL_MS;
const WORKER_DRAIN_MS = BACKGROUND_LEASE_MS + 2 * QUEUE_POLL_MS;
// A dispatcher with no run and no machine left this long ends.
const QUEUE_IDLE_MS = 600_000;
// Machines serving at once per host: one winding down, one starting.
const SESSIONS_PER_HOST = 2;

// Every queue worker locks the same machine-local file. Background takes it
// exclusively and passes the descriptor to unit supervisors. Score workers
// share it so two foreground commits can overlap during a handoff.
function lockQueueHost(background) {
  const uid = process.getuid();
  const file = `/tmp/encoreable-score-${uid}.lock`;
  const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
  const stat = fs.fstatSync(fd);
  if (stat.uid !== uid || !stat.isFile()) throw new Error(`unowned queue host lock: ${file}`);
  try {
    execFileSync('flock', ['-n', background ? '-x' : '-s', '3'], { stdio: ['ignore', 'ignore', 'inherit', fd] });
  } catch (error) {
    if (error.status !== 1) throw error;
    console.error('another queue lane still owns this machine');
    process.exit(TAKEN_EXIT);
  }
  return fd;
}

function serveQueuedScore() {
  const fd = lockQueueHost(false);
  const child = spawn(process.execPath, ['scripts/local-score.mjs', '--serve'], { stdio: ['inherit', 'inherit', 'inherit', fd] });
  return new Promise((resolve, reject) => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => child.kill(signal));
    child.once('error', reject);
    child.once('close', code => {
      fs.closeSync(fd);
      process.exitCode = code ?? 1;
      resolve();
    });
  });
}

/** CPU time of this SSH session, including its commands and their children. */
function sessionCpu() {
  try {
    const group = /^0::(\/.+)$/m.exec(fs.readFileSync('/proc/self/cgroup', 'utf8'))?.[1];
    if (group?.endsWith('.scope')) {
      const stat = `/sys/fs/cgroup${group}/cpu.stat`;
      return () => Number(/^usage_usec (\d+)$/m.exec(fs.readFileSync(stat, 'utf8'))[1]) / 1000;
    }
  } catch { /* use total host CPU time on hosts without session accounting */ }
  return () => 0;
}

/** One command per idle slot, under the nice level inherited from run-branch.sh. */
function serveBackground(threads) {
  if (occupied()) process.exit(TAKEN_EXIT);
  const fd = lockQueueHost(true);
  const say = msg => process.stdout.write(`${TAG}${JSON.stringify(msg)}\n`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'encoreable-background-'));
  const supervisor = fileURLToPath(new URL('./lib/background-unit.mjs', import.meta.url));
  const jobs = new Map();
  const halted = new Map();
  let exiting = null;
  const exitWhenDrained = () => {
    if (exiting !== null && !jobs.size) process.stdout.write('', () => process.exit(exiting));
  };
  const stop = (at, back) => {
    if (halted.has(at)) return;
    halted.set(at, back);
    jobs.get(at).stdin.end();
  };
  const shutdown = (code, back) => {
    if (exiting !== null) return;
    exiting = code;
    input.close();
    for (const at of jobs.keys()) stop(at, back);
    exitWhenDrained();
  };
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => shutdown(1));
  process.stdout.on('error', () => process.exit(1));

  const cores = os.availableParallelism();
  const cpu = sessionCpu();
  const snapshot = () => ({ at: Date.now(), busy: cpuBusy(), mine: cpu() });
  let last = snapshot();
  let capacity = 0;
  let waiting = 0;
  let lastCheck = Date.now();
  let lastMessage = Date.now();
  let calm = 0;
  const room = () => jobs.size < capacity && memAvailable() >= MEM_ROOM;
  const ask = () => {
    if (exiting !== null || memAvailable() < MEM_ROOM) return;
    while (jobs.size + waiting < capacity) { waiting++; say({ want: true }); }
  };
  const input = readline.createInterface({ input: process.stdin });
  input.on('close', () => shutdown(0));
  input.on('line', line => {
    if (exiting !== null) return;
    lastMessage = Date.now();
    const job = JSON.parse(line);
    if (job?.beat) return;
    waiting--;
    if (!job) return;
    const { at, command } = job;
    if (!room()) { say({ at, back: 'room' }); return; }
    const output = path.join(dir, `${at}.jsonl`);
    const child = spawn(process.execPath, [supervisor, command], {
      detached: true,
      env: { ...process.env, ENCOREABLE_OUT: output },
      stdio: ['pipe', 'ignore', 'pipe', fd],
    });
    jobs.set(at, child);
    child.stdin.on('error', () => {});
    let stderr = '';
    let error = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    child.on('error', err => { error = err.message; });
    child.on('close', (code, signal) => {
      jobs.delete(at);
      if (halted.has(at)) {
        const back = halted.get(at);
        halted.delete(at);
        fs.rmSync(output, { force: true });
        if (back) say({ at, back });
        ask();
        exitWhenDrained();
        return;
      }
      let record;
      try {
        if (code !== 0) throw new Error(error || `command exited with ${signal || code}${stderr.trim() ? `: ${stderr.trim()}` : ''}`);
        const data = fs.readFileSync(output, 'utf8');
        if (data && !data.endsWith('\n')) throw new Error('incomplete JSON line at the end of the output');
        record = { records: data.split('\n').slice(0, -1).map(line => JSON.parse(line)) };
      } catch (err) {
        record = { result: 'CRASH', error: err.message };
      }
      fs.rmSync(output, { force: true });
      say({ at, record });
      ask();
    });
  });
  setInterval(() => {
    if (exiting !== null) return;
    const now = snapshot();
    if (now.at - lastMessage >= BACKGROUND_LEASE_MS) { shutdown(0); return; }
    if (now.at - lastCheck >= LOAD_MS) {
      lastCheck = now.at;
      if (occupied()) {
        shutdown(TAKEN_EXIT, 'leave');
        return;
      }
    }
    const others = Math.max(0, (now.busy - last.busy - (now.mine - last.mine)) / (now.at - last.at));
    last = now;
    capacity = others >= cores / 2 ? 0 : Math.min(threads, Math.max(1, cores - 1 - Math.round(others)));
    if (jobs.size && memAvailable() < MEM_FLOOR && now.at >= calm) {
      stop([...jobs.keys()].at(-1), 'memory');
      calm = now.at + 10 * MEM_MS;
    }
    ask();
  }, MEM_MS).unref();
  say({ hello: { commit: commitOf(), dirty: dirtyOf() } });
}

/**
 * The cases run by the shared queue's dispatcher (`dispatchQueue`), on the
 * machines it serves, in this checkout's commit: submitted as a run, then
 * read back as their records come. Results in case order; `onRecord` gets each
 * one as it comes. The machines run the commit, so a checkout with changes the
 * commit does not name is refused. The queue owns the run once spec.json
 * is published; the caller can stop reading without cancelling it.
 */
async function runQueue(cases, qdir, job, onRecord = null, cost = () => 0) {
  const me = { commit: commitOf(), dirty: dirtyOf(), pool: poolPrint(), usage: usagePrint() };
  const at = new Map(cases.map((c, i) => [keyOf(c), i]));
  const out = new Array(cases.length);
  let done = 0;
  const started = Date.now();
  const dir = publishScore(qdir, me, job, cases, cost);
  await followQueue(qdir, dir, record => {
    const i = at.get(keyOf(record));
    if (i === undefined || out[i]) return;
    out[i] = record;
    onRecord?.(record);
    console.error(progress(++done, cases.length, record, started, record.host || ''));
  }, () => done === cases.length);
  return Array.from(out, (r, i) => r || { ...cases[i], result: 'CRASH', error: 'the queue ended the run without it' });
}

function publishScore(qdir, me, job, cases, cost, grade, logged) {
  if (me.dirty !== false || !me.commit) throw new Error('--queue: the machines run the commit, and this checkout has changes it does not name');
  return publishQueue(qdir, 'runs', { ...me, job, grade, cases: cases.map(c => ({ id: c.id, view: c.view, cost: cost(c) })) }, logged);
}

function publishQueue(qdir, lane, spec, logged) {
  const id = `${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '')}-${os.hostname()}-${process.pid}`;
  const dir = path.join(qdir, lane, id);
  fs.mkdirSync(dir, { recursive: true });
  if (logged?.size) {
    const fd = fs.openSync(path.join(dir, 'records.jsonl'), 'wx');
    try { for (const row of logged.values()) fs.writeSync(fd, `${JSON.stringify(row)}\n`); }
    finally { fs.closeSync(fd); }
  }
  fs.writeFileSync(path.join(dir, 'spec.tmp'), JSON.stringify({ ...spec, submitted: Date.now() }));
  fs.renameSync(path.join(dir, 'spec.tmp'), path.join(dir, 'spec.json'));
  console.error(`queued as ${dir}`);
  console.error(`to cancel, create ${path.join(dir, 'cancel')}`);
  return dir;
}

function queuedDir(qdir, ref) {
  if (!qdir || !/^(?:runs|background)\/[a-z\d][a-z\d._-]*$/i.test(ref || '')) {
    throw new Error('expected --queue <dir> and a run in runs/<id> or background/<id>');
  }
  const dir = path.join(path.resolve(qdir), ref);
  if (!fs.existsSync(path.join(dir, 'spec.json'))) throw new Error(`no queued run at ${dir}`);
  return dir;
}

function queueDone(dir) {
  const file = path.join(dir, 'done');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

function collectScore(dir) {
  const { grade: meta, cases } = JSON.parse(fs.readFileSync(path.join(dir, 'spec.json'), 'utf8'));
  if (!meta) throw new Error('--collect needs a score submitted with --submit-only');
  if (commitOf() !== meta.commit || dirtyOf() !== false) throw new Error('--collect needs a clean checkout of the submitted commit');
  const done = queueDone(dir);
  if (!done) return null;
  const file = path.join(dir, 'records.jsonl');
  const records = new Map();
  if (fs.existsSync(file)) for (const line of linesOf(file, { complete: true })) {
    const row = JSON.parse(line);
    if (records.has(keyOf(row))) throw new Error(`duplicate queued result for ${keyOf(row)}`);
    records.set(keyOf(row), row);
  }
  if (done.why && !cases.some(c => !records.has(keyOf(c)))) throw new Error(`queued run ended: ${done.why}`);
  return { ...meta, records: cases.map(c => records.get(keyOf(c)) || {
    id: c.id, view: c.view, result: 'CRASH', error: done.why || 'the queue ended the run without it',
  }) };
}

async function followQueue(qdir, dir, onRecord, complete = () => false) {
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(1));
  const offsets = { 'records.jsonl': 0, 'notes.log': 0 };
  const fresh = async (name, each) => {
    const file = path.join(dir, name);
    let size;
    try { size = fs.statSync(file).size; } catch { return; }
    if (size <= offsets[name]) return;
    for (const line of linesOf(file, { complete: true, start: offsets[name], end: size })) {
      offsets[name] += Buffer.byteLength(line) + 1;
      if (!line) continue;
      const drained = each(line);
      if (drained) await drained;
    }
  };
  let warned = 0;
  for (;;) {
    // `done` is written after the last record: seen first, the records are read once more.
    const done = path.join(dir, 'done');
    const ended = fs.existsSync(done);
    await fresh('notes.log', line => console.error(line));
    await fresh('records.jsonl', line => onRecord?.(JSON.parse(line)));
    if (ended) return JSON.parse(fs.readFileSync(done, 'utf8'));
    if (complete()) return null;
    let beat = 0;
    try { beat = fs.statSync(path.join(qdir, 'alive')).mtimeMs; } catch { /* none yet */ }
    if (Date.now() - beat > 120_000 && Date.now() - warned > 300_000) {
      console.error(`no dispatcher has touched ${path.join(qdir, 'alive')} for ${((Date.now() - beat) / 60000).toFixed(0)} min: the run waits for one`);
      warned = Date.now();
    }
    await new Promise(r => setTimeout(r, QUEUE_POLL_MS));
  }
}

/**
 * The shared queue's dispatcher: every run under `<qdir>/runs/` handed out
 * over the machines in `hosts` (`@<file>`, read again as it goes), started by
 * `remote` with `{host}` and `{commit}` (its first 12 characters) and `node
 * scripts/local-score.mjs --serve` after it, in the run's commit; `prepare`,
 * with `{commit}`, makes a commit's checkout ready once, here, before any
 * machine starts in it.
 *
 * Runs go in the order they came. A thread that asks takes a case of the
 * first run with cases left, the longest first (the shortest on a machine
 * more than twice as slow as the fastest), when its machine serves that run's
 * commit; a thread of another commit gets none and its machine winds down,
 * while one for the first run's commit starts there - two at most on a
 * machine, each measuring the other's cores as others' use. With no case left
 * in any run, a free thread takes another copy of a case that runs far longer
 * than it took before, as `runHosts` does. Each machine keeps its own limits
 * (`serve`): its others' cores, its memory, a person using it. A case lost
 * goes back to its run's queue, as in `runHosts`. A background run submitted
 * `inLine` waits in the same line and is served in its turn like a score run;
 * its units and the score's cases never stop each other. Any other background
 * run takes only machines the line leaves idle. Records are appended to the
 * run's folder as they come, so a dispatcher started again goes on from them.
 */
async function dispatchQueue(qdir, hosts, remote, prepare) {
  const runsDir = path.join(qdir, 'runs');
  const backgroundDir = path.join(qdir, 'background');
  fs.mkdirSync(runsDir, { recursive: true });
  const runs = new Map();
  const cases = new Map();
  let nextKey = 0;
  const seen = new Set();
  const hostFile = hosts.length === 1 && hosts[0].startsWith('@') ? hosts[0].slice(1) : null;
  let named = hosts;
  const readHosts = () => {
    if (!hostFile) return;
    try { named = fs.readFileSync(hostFile, 'utf8').split(/[\s,]+/).filter(Boolean); } catch { /* the last list stands */ }
  };
  readHosts();
  const machines = new Map();
  const backgroundMachines = new Map();
  const machine = (host, background) => (background ? backgroundMachines : machines).get(host);
  const sessions = [];
  const wants = [];
  const prepared = new Map();
  const children = new Set();
  process.on('exit', () => { for (const c of children) c.kill(); });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(1));
  const note = (R, text) => {
    console.error(`[${R.id}] ${text}`);
    try { fs.appendFileSync(path.join(R.dir, 'notes.log'), `${text}\n`); } catch { /* gone */ }
  };
  const load = (laneDir, background) => {
    let names;
    try { names = fs.readdirSync(laneDir).sort(); } catch { return; }
    for (const name of names) {
      const dir = path.join(laneDir, name);
      if (seen.has(dir)) continue;
      if (fs.existsSync(path.join(dir, 'done'))) { seen.add(dir); continue; }
      let spec;
      try { spec = JSON.parse(fs.readFileSync(path.join(dir, 'spec.json'), 'utf8')); } catch { continue; }
      seen.add(dir);
      const have = new Map();
      const file = path.join(dir, 'records.jsonl');
      if (fs.existsSync(file)) {
        let bytes = 0;
        for (const line of linesOf(file, { complete: true })) {
          bytes += Buffer.byteLength(line) + 1;
          try {
            const record = JSON.parse(line);
            have.set(background ? record.unit : keyOf(record), record.result === 'CRASH' ? record : true);
          } catch { /* a line cut short */ }
        }
        if (bytes < fs.statSync(file).size) fs.truncateSync(file, bytes);
      }
      const R = {
        id: name, dir, background, inLine: !background || spec.inLine === true, came: spec.submitted || Date.now(), me: background ? { commit: spec.commit, dirty: false } : { commit: spec.commit, dirty: spec.dirty, pool: spec.pool, usage: spec.usage }, commit: spec.commit,
        job: spec.job, cases: spec.cases, out: new Array(spec.cases.length), queue: [], running: new Map(), lost: new Map(),
        done: 0, started: Date.now(), cancelled: false,
      };
      spec.cases.forEach((c, at) => {
        const record = have.get(background ? c.unit : keyOf(c));
        if (record) { R.out[at] = record; R.done++; } else R.queue.push(at);
      });
      runs.set(dir, R);
      note(R, `${R.queue.length} ${background ? 'unit' : 'case'}(s) of ${R.commit} to run${R.done ? `, ${R.done} already recorded` : ''}`);
      if (R.done === R.cases.length) end(R);
    }
  };
  const keyFor = (R, at) => {
    const k = nextKey++;
    cases.set(k, { R, at });
    return k;
  };
  const end = (R, why = null) => {
    if (!runs.delete(R.dir)) return;
    for (const s of sessions) for (const k of [...s.held]) if (cases.get(k)?.R === R) {
      s.held.delete(k);
      cases.delete(k);
    }
    const crashed = R.out.filter(r => r && r !== true && r.result === 'CRASH').length;
    fs.writeFileSync(path.join(R.dir, 'done.tmp'), `${JSON.stringify({ at: new Date().toISOString(), why, crashed, seconds: (Date.now() - R.started) / 1000 })}\n`);
    fs.renameSync(path.join(R.dir, 'done.tmp'), path.join(R.dir, 'done'));
    note(R, why ? `ended: ${why}` : `all ${R.cases.length} ${R.background ? 'unit' : 'case'}(s) recorded`);
  };
  const finish = (R, at, record, host) => {
    if (R.out[at]) return;
    R.out[at] = R.background && record.result !== 'CRASH' ? true : record;
    for (const s of R.running.get(at)?.on || []) for (const k of [...s.held]) if (cases.get(k)?.R === R && cases.get(k).at === at) {
      s.held.delete(k);
      cases.delete(k);
    }
    R.running.delete(at);
    fs.appendFileSync(path.join(R.dir, 'records.jsonl'), `${JSON.stringify({ ...record, ...(R.background ? { unit: R.cases[at].unit } : {}), host })}\n`);
    R.done++;
    if (R.done === R.cases.length) end(R);
  };
  const live = () => sessions.filter(s => !s.ended);
  const ready = R => prepared.get(R.commit) === 'ready';
  // The first run with a case left whose commit is ready: what free threads take.
  const foreground = () => [...runs.values()].some(R => !R.background);
  const lineWaiting = () => [...runs.values()].some(R => R.inLine && R.queue.length);
  const first = (inLine) => [...runs.values()].filter(R => R.inLine === inLine && R.queue.length && ready(R)).sort((a, b) => a.came - b.came)[0] || null;
  // The run whose turn it is, the idle-time audits after the whole line.
  const turn = () => (lineWaiting() ? first(true) : first(false));
  const serves = (s, R) => s.background === R.background && s.commit === R.commit;
  const holdsLine = s => [...s.held].some(k => cases.get(k)?.R.inLine);
  const straggler = (s) => {
    let best = null;
    let most = 0;
    for (const R of runs.values()) {
      if (R.background || R.commit !== s.commit || R.cancelled) continue;
      for (const [at, r] of R.running) {
        if (r.on.size >= 3 || [...r.on].some(o => o.host === s.host)) continue;
        const before = R.cases[at].cost || 0;
        const over = Date.now() - r.latest - (before > 0 ? Math.max(STRAGGLE_MS, 2000 * before) : STRAGGLE_UNTIMED_MS);
        if (over > most) { most = over; best = { R, at }; }
      }
    }
    return best;
  };
  const give = (s, R, at) => {
    const k = keyFor(R, at);
    s.held.add(k);
    const r = R.running.get(at) || { since: Date.now(), latest: 0, on: new Set() };
    if (r.on.size) note(R, `[${s.host}] copy ${r.on.size + 1} of ${R.cases[at].id} ${R.cases[at].view}, ${((Date.now() - r.since) / 1000).toFixed(0)}s on ${[...r.on].map(o => o.host).join(', ')}`);
    r.latest = Date.now();
    r.on.add(s);
    R.running.set(at, r);
    const c = R.cases[at];
    s.send(R.background ? { at: k, command: c.command } : { at: k, ...R.job, id: c.id, view: c.view });
  };
  const dispatch = () => {
    const quickest = live().filter(s => !s.background && s.hello);
    const fastest = Math.min(...quickest.map(s => s.hello.pace));
    for (let j = wants.length; j--;) if (wants[j].ended || wants[j].closing) wants.splice(j, 1);
    const parked = [];
    while (wants.length) {
      let k = 0;
      for (let j = 1; j < wants.length; j++) if (wants[j].held.size < wants[k].held.size) k = j;
      const [s] = wants.splice(k, 1);
      if (s.retired) { s.send(null); continue; }
      const F = turn();
      if (F && serves(s, F)) {
        const fits = (at) => {
          const on = F.lost.get(at)?.backOn;
          return !on?.has(s.host) || !wants.some(other =>
            !other.retired && other.background === s.background && other.commit === s.commit && !on.has(other.host));
        };
        const q = s.hello.pace > 2 * fastest ? F.queue.findLastIndex(fits) : F.queue.findIndex(fits);
        if (q >= 0) { give(s, F, F.queue.splice(q, 1)[0]); continue; }
      }
      if (s.background) { parked.push(s); continue; }
      // Another commit's run is first: this machine's thread lets go, so
      // its machine can serve that commit instead.
      if (F?.inLine) { s.send(null); continue; }
      const copy = straggler(s);
      if (copy) {
        const on = copy.R.running.get(copy.at).on;
        const faster = wants.some(other => !other.background && !other.retired && other.commit === s.commit &&
          other.hello.pace < s.hello.pace && ![...on].some(worker => worker.host === other.host));
        if (faster) parked.push(s);
        else give(s, copy.R, copy.at);
        continue;
      }
      // A thread waits for a copy to take only while its commit has a run going.
      if (s.held.size || ![...runs.values()].some(R => !R.background && R.commit === s.commit)) s.send(null);
      else parked.push(s);
    }
    wants.push(...parked);
  };
  const lose = (R, at, s, why) => {
    const r = R.running.get(at);
    r?.on.delete(s);
    if (r?.on.size || R.out[at]) return;
    R.running.delete(at);
    if (why === 'room' || why === 'preempted') { R.queue.unshift(at); return; }
    const c = R.cases[at];
    const label = R.background ? `unit ${c.unit}` : `${c.id} ${c.view}`;
    const crash = error => finish(R, at, { ...(R.background ? {} : c), result: 'CRASH', error, seconds: 0 }, s.host);
    const l = R.lost.get(at) || { died: 0, gone: 0 };
    R.lost.set(at, l);
    if (why === 'memory' || why === 'leave') {
      if (why === 'memory') { l.back = (l.back || 0) + 1; (l.backOn ||= new Set()).add(s.host); }
      note(R, `[${s.host}] handed back ${label}: ${why === 'memory' ? `memory low (${l.back} time(s))` : 'machine in use'}`);
      if ((l.back || 0) < MOST_BACK) R.queue.unshift(at);
      else crash(`handed back ${l.back} times for memory, last on ${s.host}`);
      return;
    }
    if (why === 255) l.gone++; else l.died++;
    if (l.died < 2 && l.gone < 6) { R.queue.push(at); R.queue.sort((a, b) => a - b); }
    else crash(`lost ${l.died + l.gone} times, last on ${s.host}`);
  };
  const start = (host, { commit, background, me: expect }) => {
    const m = machine(host, background);
    // The audit commit need not know the worker protocol. The controller's
    // script is also on the shared home filesystem, and runs in the audit checkout.
    const script = `'${fileURLToPath(import.meta.url).replaceAll("'", "'\\''")}' ${background ? '--serve-background' : '--serve-queued-score'}`;
    const cmd = `exec ${remote.replaceAll('{host}', host).replaceAll('{commit}', commit.slice(0, 12))} node ${script}`;
    const child = spawn('sh', ['-c', cmd], { stdio: ['pipe', 'pipe', 'pipe'] });
    children.add(child);
    const s = {
      host, commit, background, hello: null, ended: false, retired: false, held: new Set(),
      startingUntil: Date.now() + WORKER_START_MS,
      send: msg => child.stdin.write(`${JSON.stringify(msg)}\n`), child,
    };
    sessions.push(s);
    m.next = Date.now() + RETRY_MS;
    child.stdin.on('error', () => {});
    readline.createInterface({ input: child.stderr }).on('line', line => console.error(`[${host} ${commit}] ${line}`));
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.startsWith(TAG) || s.child.killed || (background && s.closing)) return;
      let msg;
      try { msg = JSON.parse(line.slice(TAG.length)); } catch { return; }
      if (msg.hello) {
        const off = Object.keys(expect).filter(k => msg.hello[k] !== expect[k]);
        if (off.length) {
          console.error(`[${host} ${commit}] left out: another checkout (${off.join(', ')})`);
          m.wrong = true;
          child.kill();
          return;
        }
        s.hello = msg.hello;
        m.next = Date.now();
        console.error(background ? `[${host} ${commit}] serving background units` : `[${host} ${commit}] ${s.hello.threads} thread(s), pace ${s.hello.pace.toFixed(0)} ms`);
      } else if (msg.want) {
        m.delay = RETRY_MS;
        s.startingUntil = 0;
        wants.push(s);
      } else if (msg.back) {
        // A machine leaving (its user is back) is asked for nothing more.
        if (background && msg.back === 'leave') closeSession(s, 'background host in use');
        if (s.held.delete(msg.at)) {
          const c = cases.get(msg.at);
          cases.delete(msg.at);
          if (c && runs.has(c.R.dir)) lose(c.R, c.at, s, msg.back);
        }
      } else if (msg.record) {
        const c = cases.get(msg.at);
        cases.delete(msg.at);
        s.held.delete(msg.at);
        if (c && runs.has(c.R.dir)) finish(c.R, c.at, msg.record, host);
      }
      dispatch();
    });
    child.on('close', (code) => {
      children.delete(child);
      s.ended = true;
      if (s.drainTimedOut) {
        for (const lane of [false, true]) {
          const entry = machine(host, lane);
          entry.next = Math.max(entry.next, Date.now() + RETRY_MS);
        }
      } else if (!s.closing && (!s.hello || code !== 0)) {
        m.next = Date.now() + (m.wrong ? RETRY_MOST_MS : m.delay);
        m.delay = Math.min(RETRY_MOST_MS, m.delay * 2);
      } else m.next = Date.now();
      for (const k of s.held) {
        const c = cases.get(k);
        cases.delete(k);
        if (c && runs.has(c.R.dir)) lose(c.R, c.at, s, background && (s.closing || code === TAKEN_EXIT) ? 'preempted' : code === 255 ? 255 : 'died');
      }
      if (s.held.size) console.error(`[${host} ${commit}] stopped (${code}) holding ${s.held.size} case(s)`);
      s.held.clear();
      sessions.splice(sessions.indexOf(s), 1);
      dispatch();
    });
  };
  // A preparation is never stopped, a background one included: a checkout cut
  // short is a worktree run-branch.sh takes for a ready one.
  const prepareCommit = (commit) => {
    if (prepared.has(commit)) return;
    prepared.set(commit, 'preparing');
    console.error(`preparing ${commit}`);
    const child = spawn('sh', ['-c', prepare.replaceAll('{commit}', commit.slice(0, 12))], { stdio: ['ignore', 'ignore', 'pipe'] });
    readline.createInterface({ input: child.stderr }).on('line', line => console.error(`[prepare ${commit}] ${line}`));
    child.on('close', (code) => {
      if (code === 0) { prepared.set(commit, 'ready'); console.error(`${commit} ready`); return; }
      prepared.set(commit, 'failed');
      for (const R of runs.values()) if (R.commit === commit) end(R, `${commit} could not be made ready (${code})`);
      prepared.delete(commit);
    });
  };
  const closeSession = (s, why) => {
    s.closing = true;
    s.closingUntil = Date.now() + WORKER_DRAIN_MS;
    console.error(`[${s.host} ${s.commit}] ${why}: stopping ${s.background ? `background session with ${s.held.size} unit(s)` : 'it'}`);
    s.child.stdin.end();
  };
  const canStart = (host, R, preempt = false) => {
    const m = machine(host, R.background);
    const onHost = live().filter(s => s.host === host);
    const conflicts = R.background ? onHost.length > 0 : onHost.some(s => s.background && (!preempt || s.drainTimedOut));
    const mine = onHost.filter(s => s.background === R.background);
    return Date.now() >= m.next && !conflicts &&
      mine.length < SESSIONS_PER_HOST && !mine.some(s => s.commit === R.commit);
  };
  const starting = (R) => {
    const now = Date.now();
    return live().filter(s => !s.closing && !s.retired && s.commit === R.commit &&
      s.background === R.background && s.startingUntil > now).length;
  };
  const reclaim = (R, hosts, needed, why) => {
    const workers = live().filter(s => s.background && !holdsLine(s) && hosts.includes(s.host) && canStart(s.host, R, true));
    needed -= workers.filter(s => s.closing).length;
    for (const s of workers) {
      if (needed <= 0) break;
      if (s.closing) continue;
      closeSession(s, why);
      needed--;
    }
  };
  let idleSince = Date.now();
  let upAt = Date.now();
  let lastRead = 0;
  console.error(`dispatching ${runsDir} (pid ${process.pid})`);
  for (;;) {
    try { fs.writeFileSync(path.join(qdir, 'alive'), `${JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date().toISOString(), runs: runs.size, sessions: live().length, background: true })}\n`); } catch { /* next tick */ }
    load(runsDir, false);
    load(backgroundDir, true);
    for (const R of [...runs.values()]) {
      if (!R.cancelled && fs.existsSync(path.join(R.dir, 'cancel'))) {
        R.cancelled = true;
        R.queue.length = 0;
        if (R.background) for (const s of live()) {
          if (!s.closing && [...s.held].some(k => cases.get(k)?.R === R)) closeSession(s, 'background run cancelled');
        }
        end(R, 'cancelled');
      }
    }
    const score = foreground();
    for (const R of runs.values()) if (R.inLine) prepareCommit(R.commit);
    if (!lineWaiting()) {
      const B = [...runs.values()].find(R => R.background && R.queue.length);
      if (B) prepareCommit(B.commit);
    }
    const F = turn();
    // A machine serving a commit no run needs any longer is stopped: its
    // threads may never ask again (a machine its user took back, a case of a
    // cancelled run), and it holds one of its host's slots and keeps this
    // dispatcher from ending.
    for (const s of live()) {
      if (s.closing) {
        if (Date.now() >= s.closingUntil && !s.child.killed) {
          console.error(`[${s.host} ${s.commit}] worker drain timed out`);
          s.drainTimedOut = true;
          // Keep the host reserved through close. The remote host lock,
          // inherited by the jobs, also covers a severed SSH transport.
          s.child.kill('SIGKILL');
        }
        continue;
      }
      if (s.startingUntil && s.startingUntil <= Date.now()) {
        if (!s.child.killed) {
          console.error(`[${s.host} ${s.commit}] worker startup timed out`);
          s.child.kill('SIGKILL');
        }
        continue;
      }
      if (s.background && F && !serves(s, F) && !s.held.size) {
        closeSession(s, 'another run is next');
        continue;
      }
      if ((s.background || s.hello) && ![...runs.values()].some(R => R.commit === s.commit && R.background === s.background)) {
        closeSession(s, 'no run of its commit left');
        continue;
      }
      if (s.background) s.send({ beat: true });
    }
    if (Date.now() - lastRead >= 60_000) { readHosts(); lastRead = Date.now(); }
    const wanted = new Set(named);
    for (const host of wanted) for (const lane of [machines, backgroundMachines]) {
      if (!lane.has(host)) lane.set(host, { next: 0, delay: RETRY_MS });
    }
    for (const s of live()) {
      const off = !wanted.has(s.host);
      if (off && !s.retired) console.error(`[${s.host}] taken out of the host list`);
      s.retired = off;
      if (off && s.background && !s.closing) closeSession(s, 'taken out of the host list');
    }
    // Give existing workers the available cases before opening connections.
    // At most one new machine per still-waiting case, including starts in flight.
    dispatch();
    const next = first(true);
    const hosts = [...wanted];
    let retryWaiting = false;
    if (next) {
      let needed = next.queue.length - starting(next);
      for (const host of wanted) {
        if (needed <= 0) break;
        if (!canStart(host, next)) continue;
        start(host, next);
        needed--;
      }
      if (needed > 0) reclaim(next, hosts, needed, 'foreground work arrived');
    } else if (score) {
      // A small run may have no idle worker for a warranted straggler copy.
      // Open one connection at a time for such copies on each commit.
      for (const R of runs.values()) {
        if (R.background || !R.running.size) continue;
        const eligible = hosts.filter(host => canStart(host, R, true) && straggler({ host, commit: R.commit }));
        if (!eligible.length) continue;
        retryWaiting = true;
        if (starting(R)) continue;
        const free = eligible.find(host => canStart(host, R));
        if (free) {
          start(free, R);
          continue;
        }
        reclaim(R, eligible, 1, 'foreground copy due');
      }
    }
    const audit = lineWaiting() || retryWaiting ? null : first(false);
    if (audit) {
      const parked = hosts.map(host => live().filter(s => s.host === host)).filter(onHost =>
        onHost.length && Date.now() >= machine(onHost[0].host, true).next &&
        onHost.every(s => !s.background && !s.startingUntil && !s.drainTimedOut && !s.held.size));
      let needed = audit.queue.length - starting(audit) - parked.filter(onHost => onHost.every(s => s.closing)).length;
      for (const host of wanted) {
        if (needed <= 0) break;
        if (!canStart(host, audit)) continue;
        start(host, audit);
        needed--;
      }
      // Parked score workers retain their host for possible later copies.
      // Release one only when an audit has demand and the host holds no cases.
      for (const onHost of parked) {
        if (needed <= 0) break;
        const open = onHost.filter(s => !s.closing);
        if (!open.length) continue;
        for (const s of open) closeSession(s, 'idle foreground host available to background');
        needed--;
      }
    }
    if (live().some(s => (!s.background || holdsLine(s)) && s.hello && !s.startingUntil && !s.closing) || !score) upAt = Date.now();
    else if (Date.now() - upAt > NONE_UP_MS) {
      for (const R of [...runs.values()]) {
        if (R.background) continue;
        for (const at of R.queue) finish(R, at, { ...R.cases[at], result: 'CRASH', error: 'no machine ran this case', seconds: 0 }, null);
        R.queue.length = 0;
      }
      upAt = Date.now();
    }
    if (runs.size || live().length) idleSince = Date.now();
    else if (Date.now() - idleSince > QUEUE_IDLE_MS) break;
    await new Promise(r => setTimeout(r, QUEUE_POLL_MS));
  }
  console.error('no run left: the dispatcher ends');
  try { fs.unlinkSync(path.join(qdir, 'alive')); } catch { /* gone */ }
  process.exit(0);
}

const commitOf = () => {
  try { return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { return null; }
};

/** Whether the checkout has changes the commit does not name - then two runs at one commit can differ. */
const dirtyOf = () => {
  try { return execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).trim() !== ''; } catch { return null; }
};

// ------------------------------------------------------------- the grade

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};
const quantile = (xs, q) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
};

/** The headline of a set of cases. */
function grade(records) {
  const count = r => records.filter(x => x.result === r).length;
  const inferred = records.flatMap(x => x.pokemon || []);
  const seen = inferred.filter(p => p.seen);
  const seconds = records.map(x => x.seconds).filter(x => x !== undefined);
  const ranked = seen.filter(p => p.rank !== undefined);
  return {
    cases: records.length,
    removed: inferred.filter(realRemoved).length,
    outsideUsageCutCases: records.filter(r => r.pokemon?.some(p => p.outsideUsageCut?.length)).length,
    outsideUsageCutSets: inferred.filter(p => p.outsideUsageCut?.length).length,
    teammateOutsideCutLosses: inferred.filter(p => p.teammateOutsideCut && !p.kept).length,
    witnessesRemoved: records.filter(x => x.complete).flatMap(x => x.pokemon).filter(p => !p.witness).length,
    results: Object.fromEntries(['PASS', 'NO MATCH', 'GAVE UP', 'CRASH', 'REMOVED'].map(r => [r, count(r)])),
    exactShare: seen.length ? seen.reduce((t, p) => t + p.exact.length, 0) / (seen.length * STATS.length) : null,
    medianLog10Spreads: median(seen.map(p => Math.log10(Math.max(1, p.spreads)))),
    probes: records.reduce((t, x) => t + (x.work?.probes || 0), 0),
    rebuilds: records.reduce((t, x) => t + (x.work?.rebuilds || 0), 0),
    passes: records.reduce((t, x) => t + (x.work?.passes || 0), 0),
    events: records.reduce((t, x) => t + (x.work?.events || 0), 0),
    cpu: records.reduce((t, x) => t + (x.cpu || 0), 0),
    broken: records.reduce((t, x) => t + (x.broken || 0), 0),
    brokenCases: records.filter(x => x.broken).length,
    seconds: { median: median(seconds), p95: quantile(seconds, 0.95), p99: quantile(seconds, 0.99), max: seconds.length ? seconds.reduce((a, b) => Math.max(a, b)) : null },
    // Work per case, the same on every machine: what a change to the search moves.
    perCase: Object.fromEntries(['probes', 'passes', 'rounds', 'events'].map((k) => {
      const xs = records.map(x => x.work?.[k]).filter(x => typeof x === 'number');
      return [k, { median: median(xs), p95: quantile(xs, 0.95), p99: quantile(xs, 0.99), max: xs.length ? xs.reduce((a, b) => Math.max(a, b)) : null }];
    })),
    ranked: ranked.length,
    first: ranked.length ? ranked.filter(p => p.rank === 1).length / ranked.length : null,
    top3: ranked.length ? ranked.filter(p => p.rank && p.rank <= 3).length / ranked.length : null,
  };
}

const HP_AT = { '-damage': 3, '-heal': 3, '-sethp': 3 };
const pct = x => (x === null ? '-' : `${(100 * x).toFixed(1)}%`);

function printGrade(records, tier) {
  // Spreads count another space in each format, so each has its own row.
  const rowOf = r => r.format?.replace(/^gen9champions/, 'champ ') || r.view;
  const views = [...new Set(records.map(rowOf))];
  const rows = [...views.map(v => [v, grade(records.filter(r => rowOf(r) === v))]), ['all', grade(records)]];
  console.log('');
  console.log(`score: ${tier} tier, ${records.length} case(s), ${new Set(records.map(r => r.id)).size} battle(s)`);
  console.log('');
  console.log('view                cases  removed  PASS  NO MATCH  GAVE UP  CRASH  exact stats  median spreads   probes   passes    events  CPU hours   seconds median/p95/max');
  for (const [name, g] of rows) {
    console.log(`${name.padEnd(18)} ${String(g.cases).padStart(6)} ${String(g.removed).padStart(8)} ${String(g.results.PASS).padStart(5)}` +
      ` ${String(g.results['NO MATCH']).padStart(9)} ${String(g.results['GAVE UP']).padStart(8)} ${String(g.results.CRASH).padStart(6)}` +
      ` ${pct(g.exactShare).padStart(12)} ${(g.medianLog10Spreads === null ? '-' : `10^${g.medianLog10Spreads.toFixed(2)}`).padStart(15)}` +
      ` ${String(g.probes).padStart(8)} ${String(g.passes).padStart(8)} ${millions(g.events).padStart(9)} ${(g.cpu / 3600).toFixed(1).padStart(10)}   ${g.seconds.median}/${g.seconds.p95}/${g.seconds.max}`);
  }
  const four = d => (d?.median === null || d === undefined ? '-' : `${d.median}/${d.p95}/${d.p99}/${d.max}`);
  const fourM = d => (d?.median === null || d === undefined ? '-' : [d.median, d.p95, d.p99, d.max].map(millions).join('/'));
  console.log('');
  console.log('per case, median/p95/p99/max      probes                     passes                 rounds                    events           seconds');
  for (const [name, g] of rows) {
    console.log(`${name.padEnd(18)} ${four(g.perCase.probes).padStart(28)} ${four(g.perCase.passes).padStart(22)} ${four(g.perCase.rounds).padStart(18)} ${fourM(g.perCase.events).padStart(25)}   ${four(g.seconds)}`);
  }
  if (records.some(r => Number.isFinite(r.inferenceMs))) {
    console.log('\ninference only    timed   seconds median/p95/p99/max    >60s  >180s  >300s   slowest battle');
    for (const view of views) {
      const timed = records.filter(r => rowOf(r) === view && Number.isFinite(r.inferenceMs));
      if (!timed.length) continue;
      const ms = timed.map(r => r.inferenceMs);
      const slowest = timed.reduce((a, b) => a.inferenceMs >= b.inferenceMs ? a : b);
      const times = [median(ms), quantile(ms, 0.95), quantile(ms, 0.99), slowest.inferenceMs]
        .map(n => (n / 1000).toFixed(2)).join('/');
      const over = [60, 180, 300].map(s => String(ms.filter(n => n > s * 1000).length).padStart(6));
      console.log(`${view.padEnd(18)} ${String(timed.length).padStart(6)} ${times.padStart(29)} ${over.join(' ')}   ${slowest.id}`);
    }
  }
  const wide = views.filter(v => { const g = grade(records.filter(r => rowOf(r) === v)); return !g.removed && !g.results.CRASH; });
  console.log('');
  console.log(`accurate: ${grade(records).removed} real spread(s) removed, ${grade(records).witnessesRemoved} rebuilt spread(s) removed (both must be 0)`);
  console.log(`wide: ${wide.length} of ${views.length} view(s) with nothing removed and nothing crashed`);
  const all = grade(records);
  if (records.some(r => VIEWS[r.view]?.closed)) {
    console.log(`outside usage cut: ${all.outsideUsageCutSets} real set(s) in ${all.outsideUsageCutCases} closed case(s), ${all.teammateOutsideCutLosses} teammate spread(s) lost with them`);
  }
  if (all.ranked) console.log(`likely: of ${all.ranked} seen Pokemon whose real spread is one people run, ${pct(all.first)} have it ranked first, ${pct(all.top3)} in the top 3`);
  console.log(`consistent: ${all.broken} broken proof(s), in ${all.brokenCases} case(s) (each one a bug in what the evidence hands on)`);
  for (const r of records.filter(x => x.broken).sort((a, b) => b.broken - a.broken).slice(0, 20)) {
    console.log(`  BROKEN ${r.id} ${r.view}: ${r.broken}, first ${r.brokenAt?.[0] || '?'}`);
  }
  // What went wrong, by cause: one fix each.
  const tally = (title, pairs) => {
    if (!pairs.length) return;
    const by = new Map();
    for (const [cause, r] of pairs) by.set(cause, [...(by.get(cause) || []), r]);
    console.log(title);
    for (const [cause, rs] of [...by].sort((a, b) => b[1].length - a[1].length).slice(0, 25)) {
      const eg = rs.slice().sort((a, b) => (a.seconds || 0) - (b.seconds || 0))[0];
      console.log(`  ${String(rs.length).padStart(5)}  ${cause}   (fastest: ${eg.id} ${eg.view}, ${eg.seconds}s)`);
    }
  };
  const sampled = records.filter(r => r.certified);
  if (sampled.length) {
    const sum = k => sampled.reduce((t, r) => t + r.certified[k], 0);
    console.log(`certified: ${sampled.length} case(s) rebuilt at every end of every range, ${sum('proved')} of ${sum('ends')} ends reproduce the log; ${sampled.reduce((t, r) => t + r.certified.outside.length, 0)} spread(s) outside a range do (must be 0)`);
  }
  tally('a real spread removed at some step, whatever the result kept - case(s) by the first cause:', records.filter(r => r.lost?.length).map(r => [r.lost[0].cause, r]));
  tally('broken proofs - case(s) by the line the first one broke on:', records.filter(r => r.brokenKind).map(r => [r.brokenKind, r]));
  tally('not rebuilt - case(s) by the line the rebuild stopped on:', records.filter(r => r.stoppedOn).map(r => [r.stoppedOn.kind, r]));
  for (const r of records.filter(x => x.result === 'REMOVED' || x.result === 'CRASH')) {
    const lost = (r.pokemon || []).filter(realRemoved).map(p => `${p.id} ${p.species}${p.misread ? ` (read wrong: ${p.misread.join(', ')})` : ''}`);
    const witness = r.complete ? (r.pokemon || []).filter(p => !p.witness).map(p => `${p.id} ${p.species}`) : [];
    console.log(`  ${r.result} ${r.id} ${r.view}${lost.length ? `: real spread removed for ${lost.join(', ')}` : ''}` +
      `${witness.length ? `: the spread the rebuild used was removed for ${witness.join(', ')}` : ''}${r.error ? `: ${r.error}` : ''}`);
  }
}

// ------------------------------------------------------- the ratchet

const keyOf = r => `${r.id} ${r.view}`;

// The cost ratchet, in simulator events (`work.events`), which every machine
// counts alike: a case costs more when it spends more than `CASE_COST` times
// its baseline's events and at least `COST_FLOOR` more - about half a minute
// of one workstation thread, below which a doubling is no one's wait - and a
// run when the
// cases of any one test it shares with the baseline spend more than `RUN_COST`
// times theirs (and outside VGC, those of any one format). Closed cases do most
// of the work and would hide a slower open sheet in one sum.
// The baseline keeps each case's events to two significant figures, so that a
// change that costs nothing new leaves its lines alone.
const CASE_COST = 2;
const COST_FLOOR = 3e6;
const RUN_COST = 1.1;
const roughly = n => (n > 0 ? Number(n.toPrecision(2)) : n);

/** What the baseline holds of a case: its result, each Pokemon's spreads and what it cost. */
const baselineOf = records => Object.fromEntries(records.map(r => [keyOf(r), {
  result: r.result,
  ...(r.battle ? { battle: r.battle } : {}),
  ...(r.broken ? { broken: r.broken } : {}),
  ...(typeof r.work?.events === 'number' ? { events: roughly(r.work.events) } : {}),
  spreads: Object.fromEntries((r.pokemon || []).map(p => [p.id, p.spreads])),
}]));

/**
 * Every case that got worse than the baseline, and every one that got better.
 * A full run of the benchmark must carry every case the baseline holds: one
 * dropped from the list is dropped only by accepting a new baseline. A case the
 * run has and the baseline does not is compared with nothing. A case that plays
 * another battle than its baseline's is worse until accepted.
 */
function compare(records, baseline, { whole = false } = {}) {
  const worse = [];
  const better = [];
  const groups = new Map();
  const now = new Map(records.map(r => [keyOf(r), r]));
  for (const [key, was] of Object.entries(baseline.cases)) {
    const r = now.get(key);
    if (!r) {
      if (whole) worse.push(`${key}: in the baseline but not in this run`);
      continue;
    }
    if (was.battle && r.battle && was.battle !== r.battle) worse.push(`${key}: plays another battle than its baseline (${was.battle} -> ${r.battle})`);
    if (RANK[r.result] > RANK[was.result]) worse.push(`${key}: ${was.result} -> ${r.result}`);
    else if (RANK[r.result] < RANK[was.result]) better.push(`${key}: ${was.result} -> ${r.result}`);
    // Broken proofs ratchet once the baseline counts them: none counted is
    // none there.
    if (baseline.counts?.broken && r.broken !== undefined) {
      const before = was.broken || 0;
      if (r.broken > before) worse.push(`${key}: ${r.broken} broken proof(s), was ${before}: ${r.brokenAt?.[0] || ''}`);
      else if (r.broken < before) better.push(`${key}: ${r.broken} broken proof(s), was ${before}`);
    }
    for (const p of r.pokemon || []) {
      const before = was.spreads?.[p.id];
      if (before === undefined || before === p.spreads) continue;
      (p.spreads > before ? worse : better).push(`${key}: ${p.id} ${p.species} keeps ${p.spreads.toLocaleString()} spreads, was ${before.toLocaleString()}`);
    }
    // What it cost, once the baseline counts it. A case that crashed or did
    // not say has no cost to compare.
    const events = r.work?.events;
    if (baseline.counts?.events && typeof was.events === 'number' && typeof events === 'number') {
      for (const name of [testOf(r), ...(r.format ? [r.format] : [])]) {
        const group = groups.get(name) || { was: 0, now: 0 };
        groups.set(name, group);
        group.was += was.events;
        group.now += events;
      }
      const line = `${key}: costs ${millions(events)} events, was ${millions(was.events)} (x${(events / Math.max(1, was.events)).toFixed(1)})`;
      if (events > CASE_COST * was.events && events - was.events >= COST_FLOOR) worse.push(line);
      else if (was.events > CASE_COST * events && was.events - events >= COST_FLOOR) better.push(line);
    }
  }
  for (const [name, { was, now }] of groups) {
    const line = `${name}: the cases it shares with the baseline cost ${millions(now)} events, was ${millions(was)} (x${(now / Math.max(1, was)).toFixed(2)})`;
    if (now > RUN_COST * was) worse.push(line);
    else if (was > RUN_COST * now) better.push(line);
  }
  return { worse, better, cost: groups };
}

const caseOf = key => ({ id: key.slice(0, key.lastIndexOf(' ')), view: key.slice(key.lastIndexOf(' ') + 1) });

/** Each test of the benchmark on its own, against its own part of the baseline. */
function gradeTests(records, baseline, whole) {
  return Object.keys(TESTS).map((test) => {
    const mine = records.filter(r => testOf(r) === test);
    const cases = Object.fromEntries(Object.entries(baseline.cases).filter(([key]) => testOf(caseOf(key)) === test));
    const { worse, better, cost } = compare(mine, { ...baseline, cases }, { whole });
    const bad = mine.filter(r => r.result === 'REMOVED' || r.result === 'CRASH').length;
    return { test, cases: mine.length, pass: mine.filter(r => r.result === 'PASS').length, bad, worse, better, cost: cost.get(test) };
  });
}

function printTests(tests) {
  console.log('\ntest           cases   PASS  removed/crash  worse  better    cost  verdict');
  for (const t of tests) {
    const cost = t.cost ? `x${(t.cost.now / Math.max(1, t.cost.was)).toFixed(2)}` : '-';
    const verdict = t.bad || t.worse.length ? 'FAILED' : t.cases ? 'ok' : 'not run';
    console.log(`${t.test.padEnd(14)} ${String(t.cases).padStart(5)} ${String(t.pass).padStart(6)} ${String(t.bad).padStart(14)} ${String(t.worse.length).padStart(6)}` +
      ` ${String(t.better.length).padStart(7)} ${cost.padStart(7)}  ${verdict.padEnd(7)}  ${TESTS[t.test]}`);
  }
}

const millions = n => `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M`;

/**
 * Time against an earlier run (`--timings`): the CPU seconds of the cases both
 * have, and the cases whose time grew most. Machines differ and a machine's
 * load moves its seconds, so this is never a verdict - the events are - but
 * time the events do not see shows here: a slowdown with the events unmoved is
 * work they do not count.
 */
function movers(records, earlier) {
  const then = new Map((earlier.records || []).map(r => [keyOf(r), r]));
  // CPU seconds where both runs have them, wall seconds where one does not.
  const cpu = (earlier.records || []).some(r => typeof r.cpu === 'number') && records.some(r => typeof r.cpu === 'number');
  const timeOf = r => (cpu ? r.cpu : r.seconds);
  const pairs = records.map(r => [r, then.get(keyOf(r))]).filter(([r, e]) => e && timeOf(r) > 0 && timeOf(e) > 0);
  if (!pairs.length) return;
  const sum = f => pairs.reduce((t, p) => t + f(p), 0);
  const kind = cpu ? 'CPU' : 'wall';
  console.log(`\ntime against ${earlier.commit || 'an earlier run'} (${kind} seconds, ${pairs.length} cases both ran; never compared): ${(sum(([r]) => timeOf(r)) / 3600).toFixed(1)} h, was ${(sum(([, e]) => timeOf(e)) / 3600).toFixed(1)} h`);
  const grew = pairs.filter(([r, e]) => Math.max(timeOf(r), timeOf(e)) >= 60).sort((a, b) => timeOf(b[0]) / timeOf(b[1]) - timeOf(a[0]) / timeOf(a[1])).slice(0, 10);
  for (const [r, e] of grew.filter(([x, y]) => timeOf(x) > 1.5 * timeOf(y))) {
    const ev = r.work?.events && e.work?.events ? `, events x${(r.work.events / e.work.events).toFixed(1)}` : '';
    console.log(`  slower ${keyOf(r)}: ${timeOf(r).toFixed(0)} s, was ${timeOf(e).toFixed(0)} s (x${(timeOf(r) / timeOf(e)).toFixed(1)}${ev})`);
  }
}

// ------------------------------------------------------------- main

function opt(name, fallback = null) {
  const at = process.argv.indexOf(name);
  return at >= 0 && process.argv[at + 1] !== undefined ? process.argv[at + 1] : fallback;
}
const flag = name => process.argv.includes(name);

/**
 * The records a run logged so far (`--log`), by case: the file starts with
 * what the run is - commit, pool, usage, budget, tier, views, folders - and a
 * run that is not the same refuses to go on from it. A last line cut short by
 * a stop is dropped, and so its case runs again. Only records a machine sent
 * are logged: a case lost with its machine runs again too.
 */
function readLog(file, head) {
  if (head.dirty !== false) throw new Error('--log: a checkout with uncommitted changes, or one that does not say, cannot be told apart from another at its commit');
  if (!fs.existsSync(file) || !fs.statSync(file).size) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ head })}\n`);
    return new Map();
  }
  const logged = new Map();
  let first = true;
  let last = '';
  // Line by line: a sweep's log is longer than one string V8 holds.
  for (const line of linesOf(file)) {
    last = line;
    if (first) {
      first = false;
      const was = JSON.parse(line).head;
      const off = Object.keys(head).filter(k => JSON.stringify(was?.[k]) !== JSON.stringify(head[k]));
      if (off.length) throw new Error(`--log: ${file} is another run's (${off.join(', ')})`);
      continue;
    }
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    logged.set(keyOf(record), record);
  }
  // A cut line has no newline: the next record must not start on it.
  if (last !== '') fs.appendFileSync(file, '\n');
  return logged;
}

/** A file's lines, read a block at a time; the last is what follows the last newline. */
function* linesOf(file, { complete = false, start = 0, end = Infinity } = {}) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(Math.min(1 << 20, end - start));
  const decoder = new StringDecoder('utf8');
  let rest = '';
  try {
    let position = start;
    while (position < end) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, end - position), position);
      if (!n) break;
      position += n;
      const parts = (rest + decoder.write(buf.subarray(0, n))).split('\n');
      rest = parts.pop();
      yield* parts;
    }
  } finally {
    fs.closeSync(fd);
  }
  if (!complete) yield rest + decoder.end();
}

/** A run as JSON, one record at a time: one string of a sweep of a few hundred thousand cases is longer than V8 holds. */
function writeRun(file, run) {
  const { records, ...rest } = run;
  const head = JSON.stringify(rest);
  const fd = fs.openSync(file, 'w');
  try {
    fs.writeSync(fd, `${head.slice(0, -1)}${head === '{}' ? '' : ','}"records":[`);
    records.forEach((r, k) => fs.writeSync(fd, `${k ? ',' : ''}${JSON.stringify(r)}`));
    fs.writeSync(fd, ']}');
  } finally {
    fs.closeSync(fd);
  }
}

function writeCollectedRun(file, run) {
  const tmp = fs.mkdtempSync(path.join(path.dirname(file), '.score-'));
  const staged = path.join(tmp, 'run.json');
  try {
    writeRun(staged, run);
    fs.renameSync(staged, file);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function main() {
  const threads = Number(opt('--threads', String(Math.max(1, os.availableParallelism() - 1))));
  if (flag('--serve')) return serve(threads);
  if (flag('--serve-queued-score')) return serveQueuedScore();
  if (flag('--serve-background')) return serveBackground(threads);
  if (opt('--dispatch')) {
    if (!opt('--hosts') || !opt('--remote') || !opt('--prepare')) throw new Error('--dispatch <dir> needs --hosts, --remote <command> ({host}, {commit}) and --prepare <command> ({commit})');
    return dispatchQueue(path.resolve(opt('--dispatch')), opt('--hosts').split(/[\s,]+/).filter(Boolean), opt('--remote'), opt('--prepare'));
  }
  const queueRoot = opt('--queue');
  const submitOnly = flag('--submit-only');
  if (submitOnly && (!queueRoot || ['--hosts', '--accept', '--merge', '--reattach', '--collect', '--queue-status'].some(flag))) {
    throw new Error('--submit-only needs a new score or audit with --queue <dir>');
  }
  if (flag('--queue-status')) {
    const refs = (opt('--queue-status') || '').split(',');
    console.log(JSON.stringify(refs.map(ref => {
      const dir = queuedDir(queueRoot, ref);
      const done = queueDone(dir);
      const bytes = fs.statSync(path.join(dir, 'records.jsonl'), { throwIfNoEntry: false })?.size ?? 0;
      return { ref, done, bytes };
    })));
    return;
  }
  if (flag('--reattach')) {
    const dir = queuedDir(queueRoot, opt('--reattach'));
    const done = await followQueue(path.resolve(queueRoot), dir, record => {
      if (!process.stdout.write(JSON.stringify(record) + '\n')) return once(process.stdout, 'drain');
    });
    if (done.why) console.error(`run ended: ${done.why}`);
    if (done.crashed || done.why) process.exitCode = 1;
    return;
  }
  if (flag('--background')) {
    const ref = opt('--commit') || '';
    if (!opt('--queue') || !opt('--background') || !/^[0-9a-f]{12,40}$/.test(ref)) {
      throw new Error('--background <units-file> needs --queue <dir> and --commit <sha> (at least 12 hex digits)');
    }
    const commands = fs.readFileSync(opt('--background'), 'utf8').split(/\r?\n/).filter(line => line.trim());
    if (!commands.length) throw new Error('--background: the units file is empty');
    const ids = commands.map((command, i) => ({ unit: i + 1, command }));
    const qdir = path.resolve(queueRoot);
    const dir = publishQueue(qdir, 'background', { commit: ref.slice(0, 12), ...(flag('--in-line') ? { inLine: true } : {}), cases: ids });
    if (submitOnly) { console.log(path.relative(qdir, dir).split(path.sep).join('/')); return; }
    const done = await followQueue(qdir, dir, record => {
      if (record.result === 'CRASH') console.error(`unit ${record.unit} on ${record.host}: ${record.error}`);
    });
    console.error(`${commands.length} unit(s), ${done.crashed} crashed${done.why ? `: ${done.why}` : ''}`);
    if (done.crashed || done.why) process.exitCode = 1;
    return;
  }
  let merge = null;
  if (flag('--merge')) {
    const after = process.argv.slice(process.argv.indexOf('--merge') + 1);
    const end = after.findIndex(a => a.startsWith('--'));
    merge = end < 0 ? after : after.slice(0, end);
  }
  let run;
  if (flag('--collect')) {
    const dir = queuedDir(queueRoot, opt('--collect'));
    run = collectScore(dir);
    if (!run) { console.error('run still queued or running'); process.exitCode = 75; return; }
  } else if (merge) {
    const parts = merge.map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
    const tiers = new Set(parts.map(p => p.tier));
    if (parts.some(p => p.dirty !== false)) throw new Error('--merge: a share from a checkout with uncommitted changes, or one that does not say, cannot be told apart from another at its commit');
    if (tiers.size !== 1) throw new Error(`--merge: shares of different tiers (${[...tiers].join(', ')})`);
    for (const k of ['commit', 'pool', 'usage', 'only', 'views', 'tests', 'budget', 'mimicDir', 'verify']) {
      if (new Set(parts.map(p => JSON.stringify(p[k]))).size !== 1) throw new Error(`--merge: shares of different ${k}`);
    }
    const records = parts.flatMap(p => p.records);
    const cases = casesOf({ tier: parts[0].tier, only: parts[0].only, views: parts[0].views, tests: parts[0].tests, mimicDir: parts[0].mimicDir });
    const wanted = new Set(cases.map(keyOf));
    const have = new Map();
    for (const r of records) {
      if (!wanted.has(keyOf(r))) throw new Error(`--merge: ${keyOf(r)} is no case of this run`);
      if (have.has(keyOf(r))) throw new Error(`--merge: ${keyOf(r)} is in two shares`);
      have.set(keyOf(r), r);
    }
    // A case no share carries counts against the run: the denominator is the list.
    run = { ...parts[0], shard: null, records: cases.map(c => have.get(keyOf(c)) || { ...c, result: 'CRASH', error: 'no share carried this case' }) };
  } else {
    const tier = opt('--tier', 'quick');
    if (!['quick', 'fast', 'full'].includes(tier)) throw new Error('--tier quick|fast|full');
    const only = opt('--only') ? opt('--only').split(',') : null;
    const views = opt('--views') ? [...new Set(opt('--views').split(','))] : Object.keys(VIEWS);
    for (const v of views) if (!VIEWS[v]) throw new Error(`no view ${v} - have ${Object.keys(VIEWS).join(', ')}`);
    const mimicDir = opt('--mimic-dir') ? opt('--mimic-dir').split(',').map(d => path.resolve(d)).join(',') : null;
    const tests = opt('--test') ? [...new Set(opt('--test').split(','))].sort() : undefined;
    for (const t of tests || []) if (!TESTS[t]) throw new Error(`no test ${t} - have ${Object.keys(TESTS).join(', ')}`);
    if (tests && mimicDir) throw new Error('--test picks benchmark cases, not a sweep\'s: use --views');
    let cases = casesOf({ tier, only, views, tests, mimicDir });
    const timings = opt('--timings') && fs.existsSync(opt('--timings')) ? JSON.parse(fs.readFileSync(opt('--timings'), 'utf8')) : null;
    const cost = costOf(timings);
    cases = longestFirst(cases, cost);
    const budget = Number(opt('--budget', '1'));
    if (!(Number.isInteger(budget) && budget >= 1)) throw new Error('--budget <n>: a whole number, at least 1');
    const certify = Number(opt('--certify', '0'));
    if (!(Number.isInteger(certify) && certify >= 0)) throw new Error('--certify <n>: one case in n, a whole number');
    const verify = opt('--verify') ? opt('--verify').split(',').filter(Boolean) : [];
    for (const name of VERIFIABLE) {
      if (process.env[`ENCOREABLE_VERIFY_${name.toUpperCase()}`] && !verify.includes(name)) verify.push(name);
    }
    const unknown = verify.filter(v => !VERIFIABLE.includes(v));
    if (unknown.length) throw new Error(`--verify ${unknown.join(',')}: only ${VERIFIABLE.join(', ')} can be checked here`);
    const job = { budget, trace: flag('--trace'), mimicDir, certify, verify };
    // What a run checked the slow way is part of what it is: a log or a share
    // that did not check it cannot stand in for one that did.
    const verified = verify.length ? [...new Set(verify)].sort() : undefined;
    const hosts = opt('--hosts') ? opt('--hosts').split(/[\s,]+/).filter(Boolean) : null;
    if (hosts && !opt('--remote')) throw new Error('--hosts needs --remote <command>, {host} the machine');
    const logFile = opt('--log') ? path.resolve(opt('--log')) : null;
    const meta = { commit: commitOf(), dirty: dirtyOf(), pool: poolPrint(), usage: usagePrint(), budget, tier, only, views, tests, mimicDir, verify: verified };
    const logged = logFile ? readLog(logFile, meta) : new Map();
    const todo = cases.filter(c => !logged.has(keyOf(c)));
    const onRecord = logFile ? record => fs.appendFileSync(logFile, `${JSON.stringify(record)}\n`) : null;
    console.error(`score: ${todo.length} case(s)${logged.size ? ` (${cases.length - todo.length} more already in ${logFile})` : ''} on ${hosts ? (hosts[0].startsWith('@') ? `the machines in ${hosts[0].slice(1)}` : `${hosts.length} machine(s)`) : `${threads} thread(s)`}`);
    const queue = opt('--queue') ? path.resolve(opt('--queue')) : null;
    if (queue && hosts) throw new Error('--queue and --hosts: the dispatcher of the queue chooses the machines');
    if (submitOnly) {
      const dir = publishScore(queue, meta, job, cases, cost, { ...meta, host: os.hostname(), queue },
        new Map(cases.filter(c => logged.has(keyOf(c))).map(c => [keyOf(c), logged.get(keyOf(c))])));
      console.log(path.relative(queue, dir).split(path.sep).join('/'));
      return;
    }
    const fresh = !todo.length ? [] : queue ? await runQueue(todo, queue, job, onRecord, cost)
      : hosts ? await runHosts(todo, hosts, opt('--remote'), job, onRecord, cost) : await runCases(todo, threads, job, onRecord);
    const now = new Map(fresh.map(r => [keyOf(r), r]));
    const records = cases.map(c => now.get(keyOf(c)) || logged.get(keyOf(c)));
    run = { commit: commitOf(), dirty: dirtyOf(), pool: poolPrint(), usage: usagePrint(), budget, tier, only, views, tests, mimicDir, verify: verified, host: os.hostname(), ...(hosts ? { hosts } : {}), ...(queue ? { queue } : {}), records };
  }

  const out = opt('--out') || (flag('--collect') ? path.join(path.resolve(queueRoot), opt('--collect'), 'run.json')
    : path.join(OUT_DIR, `${run.tier}-${run.commit || 'local'}${run.budget > 1 ? `-budget${run.budget}` : ''}${run.verify?.length ? `-verify-${run.verify.join('+')}` : ''}.json`));
  const outputFile = path.resolve(ROOT, out);
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  if (flag('--collect')) writeCollectedRun(outputFile, run);
  else writeRun(outputFile, run);
  console.error(`wrote ${out}`);

  printGrade(run.records, run.tier);
  if (flag('--census')) printCensus(run.records);

  // A crash proves nothing either way, and a missing share is one: never a pass.
  let failed = run.records.some(r => r.result === 'REMOVED' || r.result === 'CRASH');
  // A sweep grades games outside the benchmark: compared with nothing.
  if (run.mimicDir) {
    if (flag('--accept')) throw new Error('--accept: a sweep (--mimic-dir) is never a baseline');
    console.log('\na sweep: compared with no baseline');
    if (failed) process.exitCode = 1;
    return;
  }
  const baselineFile = path.resolve(ROOT, opt('--baseline', BASELINE));
  const baseline = fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, 'utf8')) : null;
  // A wider budget is an experiment: it is compared with the baseline but
  // never fails on what it improves or worsens, and is never a baseline.
  const experiment = (run.budget || 1) > 1;
  if (experiment) console.log(`
budget x${run.budget}: every search limit ${run.budget} times as wide`);
  if (baseline && baseline.pool !== run.pool && !flag('--accept')) {
    throw new Error(`the fuzz team pool changed (${baseline.pool} -> ${run.pool}): fuzz numbers play different battles, so a new baseline must be accepted`);
  }
  if (baseline?.usage && baseline.usage !== run.usage && !flag('--accept')) {
    throw new Error(`the usage spreads changed (${baseline.usage} -> ${run.usage}): mimic battles plant other spreads, so a new baseline must be accepted`);
  }
  let tested = [];
  if (baseline) {
    const whole = run.tier === 'full' && !run.only && !run.tests && run.views.length === Object.keys(VIEWS).length;
    tested = gradeTests(run.records, baseline, whole);
    const worse = tested.flatMap(t => t.worse.map(w => `${t.test}: ${w}`));
    const better = tested.flatMap(t => t.better.map(b => `${t.test}: ${b}`));
    printTests(tested);
    console.log('');
    console.log(`against the baseline (${baseline.commit}): ${worse.length} worse, ${better.length} better`);
    for (const w of worse) console.log(`  WORSE  ${w}`);
    for (const b of better.slice(0, 40)) console.log(`  better ${b}`);
    if (better.length > 40) console.log(`  ... and ${better.length - 40} more better`);
    if (worse.length && !experiment) failed = true;
  } else {
    console.log('\nno baseline yet: run with --tier full --accept to write one');
    if (!flag('--accept') && !experiment) failed = true;
  }
  if (!merge && opt('--timings') && fs.existsSync(opt('--timings'))) movers(run.records, JSON.parse(fs.readFileSync(opt('--timings'), 'utf8')));
  if (flag('--accept')) {
    if (experiment) throw new Error('--accept: a run with a wider budget is never a baseline');
    if (run.tier !== 'full' || run.only || run.tests || run.mimicDir || new Set(run.views).size !== Object.keys(VIEWS).length
      || !Object.keys(VIEWS).every(v => run.views.includes(v))) {
      throw new Error('--accept needs a full run of every view');
    }
    if (run.dirty !== false) throw new Error('--accept: a run from a checkout with uncommitted changes is never a baseline');
    if (run.records.some(r => r.result === 'REMOVED')) throw new Error('--accept: a run that removed a possible spread is never a baseline');
    const crashed = run.records.filter(r => r.result === 'CRASH');
    if (crashed.length) throw new Error(`--accept: ${crashed.length} case(s) crashed or were carried by no share, e.g. ${keyOf(crashed[0])}: ${crashed[0].error || ''}`);
    // A test changes on purpose or not at all: each one that lost a case or got
    // worse is named, so work on one never quietly rewrites another.
    const named = (opt('--replace') || '').split(',').filter(Boolean);
    for (const t of named) if (!TESTS[t]) throw new Error(`--replace: no test ${t} - have ${Object.keys(TESTS).join(', ')}`);
    const unnamed = tested.filter(t => t.worse.length && !named.includes(t.test)).map(t => `${t.test} (${t.worse.length})`);
    if (unnamed.length) throw new Error(`--accept: worse than the baseline or without some of its cases: ${unnamed.join(', ')}. If that is on purpose, name the test with --replace`);
    const cases = baselineOf(run.records);
    const sorted = Object.fromEntries(Object.keys(cases).sort().map(k => [k, cases[k]]));
    fs.writeFileSync(baselineFile, `${JSON.stringify({ commit: run.commit, pool: run.pool, usage: run.usage, counts: { ...(run.records.every(r => r.broken !== undefined || r.result === 'CRASH') ? { broken: true } : {}), ...(run.records.every(r => typeof r.work?.events === 'number') ? { events: true } : {}) }, grade: grade(run.records), cases: sorted }, null, 1)}\n`);
    console.log(`wrote the baseline to ${path.relative(ROOT, baselineFile)}`);
    return;
  }
  if (failed) process.exitCode = 1;
}

if (isMainThread) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
} else if (workerData?.role === WORKER_ROLE) {
  const parallel = spareThreads({ shared: workerData.spare, gate: workerData.gate });
  parentPort.on('message', async (job) => {
    if (!job) { process.exit(0); return; }
    const record = await runCase(job.id, job.view, { ...job, parallel });
    parallel.release();
    parentPort.postMessage({ at: job.at, record });
  });
}
