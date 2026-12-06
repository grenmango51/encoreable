/**
 * Pairs the inference still offers that a hit already ruled out.
 *
 * A range is each stat's own ends. A hit between two unknown Pokémon ties one
 * Pokémon's HP to the other's Attack, and that pairing is dropped once each
 * side's list is saved. This reads the links returned by inference and replays
 * the corners of the two ranges with the battle's own dice.
 *
 *   npm run false                         the quick slice, both sides, from a spectator
 *   npm run false -- --only fuzz:101
 *   npm run false -- --tier quick --views both@spectator --shard 0/8 --out <file>
 *   npm run false -- --resume            a file already started, continued
 *   npm run false -- --oracle            bounded RNG enumeration for regression fixtures
 *   npm run false -- --oracle --audit    also sweep wider partner panels and declared audit slices
 *   npm run false -- --oracle --verify-pruning  compare fixture probes without draw pruning
 *   npm run false -- --oracle --fuzz 1-300 --turns 1 --shard 0/8 --out <file>
 *                                        enumerate short Reg M-D games from all three views
 *   Paste emitted entries into module.exports.fuzz in fixtures/false.js and replay with --oracle --only <id>.
 *   npm run false -- --rebuild           also rebuild every team the true dice miss, searching the dice
 *
 * A matching replay outside the returned spreads, links, or speed orders is a soundness failure.
 * A pair the link allows and the battle's own dice do not replay may still
 * exist under other dice, so it is counted apart. This also checks whether
 * reapplying the links could narrow the reported knowledge further.
 *
 * Random samples change one seen Pokémon at a time around the recorded team.
 * With --rebuild, the reconstruction search tries other dice and choices.
 * A match is a witness. Any failed search leaves the candidate unresolved.
 *
 * Flags: --tier quick|recordings --only <id>[,<id>...] --views <v>[,<v>...]
 *        --shard <i>/<n> --out <file> --resume --samples <n> --oracle [--audit | --verify-pruning] --rebuild [--probes <n>]
 *        --oracle --fuzz <first-last> [--turns <n>] (default 1; --views, --shard, --out, --resume supported)
 */

import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

import { fuzzOracleBattle, fuzzOracleFixtures } from './lib/false-oracle.mjs';
import { battleLines, firstDivergence } from './lib/protocol.mjs';
import { inferSpreads } from './lib/inference/infer.mjs';
import { reconstruct, sampler } from './lib/reconstruct.mjs';
import { applyJoints, indexJoints, linksAllow, sampleSpreads } from './lib/inference/joints.mjs';
import { cloneKnowledge, containsSpread, fullEvs, spreadAt, spreadsLeft } from './lib/inference/knowledge.mjs';
import { FUZZ_TURNS, fuzzRecipe, fuzzTeams, playFuzz } from './lib/fuzz.mjs';
import { mimicRecipe, playMimic, usageSpreads } from './lib/mimic.mjs';
import { oracleCases, ordersAllow } from './lib/false-oracle.mjs';

const require = createRequire(import.meta.url);
const { BattleStream, Teams } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const { BATTLES } = require('./fixtures/benchmark.js');

const ROOT = process.cwd();
const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
const VIEWS = {
  'p2@p1': { infer: ['p2'], channel: 1 },
  'p1@p2': { infer: ['p1'], channel: 2 },
  'both@spectator': { infer: ['p1', 'p2'], channel: 0 },
};

const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const flag = name => process.argv.includes(`--${name}`);

async function replayInputLog(inputLog) {
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
  try {
    for (const line of inputLog.map(l => String(l).trimEnd()).filter(l => l.startsWith('>'))) await stream.write(line);
    const raw = stream.battle.log.join('\n');
    const channels = extractChannelMessages(raw, [-1, 0, 1, 2]);
    return { omniscient: channels[-1], channels };
  } finally {
    stream.destroy?.();
    await Promise.race([drain, Promise.resolve()]);
  }
}

let fuzzPool = null;
async function battleOf(id) {
  if (id.startsWith('fuzz:')) {
    fuzzPool ||= fuzzTeams().teams;
    const played = await playFuzz(fuzzRecipe(Number(id.slice(5)), fuzzPool, FUZZ_TURNS));
    const replayed = await replayInputLog(played.inputLog);
    const same = battleLines(replayed.channels[1]).join('\n') === battleLines(played.ch1).join('\n');
    return { inputLog: played.inputLog, replayed, same };
  }
  if (id.startsWith('mimic:')) {
    const recipe = mimicRecipe(id);
    if (!recipe) throw new Error(`${id}: no open sheet for a side, or a team the format refuses`);
    const played = await playMimic(recipe);
    const replayed = await replayInputLog(played.inputLog);
    const same = battleLines(replayed.channels[1]).join('\n') === battleLines(played.ch1).join('\n');
    return { inputLog: played.inputLog, replayed, same };
  }
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, id), 'utf8'));
  const inputLog = Array.isArray(data.inputLog) ? data.inputLog : String(data.inputLog || '').split('\n');
  const replayed = await replayInputLog(inputLog);
  return { inputLog, replayed, same: true };
}

/** The true input log played with `packed` teams instead of its own. */
async function replayPacked(inputLog, packed) {
  const lines = inputLog.map(l => String(l).trimEnd()).filter(l => l.startsWith('>'));
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
  try {
    for (const raw of lines) {
      let line = raw;
      const m = /^>player (p([1-4])) (.*)$/.exec(line);
      if (m && packed[Number(m[2]) - 1]) {
        line = `>player ${m[1]} ${JSON.stringify({ ...JSON.parse(m[3]), team: packed[Number(m[2]) - 1] })}`;
      }
      await stream.write(line);
    }
    const channels = extractChannelMessages(stream.battle.log.join('\n'), [-1, 0, 1, 2]);
    return channels;
  } catch {
    return null;
  } finally {
    stream.destroy?.();
    await Promise.race([drain, Promise.resolve()]);
  }
}

const withNature = (evs, fallback) => ({ ...fullEvs(evs), nature: evs?.nature || fallback || 'Serious' });
const text = lines => battleLines(lines || []).join('\n');

function packTeams(truth, spreads) {
  return truth.map((team, s) => Teams.pack(team.map((set, i) => {
    const evs = spreads.get(`p${s + 1}:${i}`);
    return evs ? { ...set, evs, nature: evs.nature } : set;
  })));
}

async function runCase(id, view, samples, { rebuild = false, probes = 600 } = {}) {
  const started = Date.now();
  const base = { id, view };
  const { infer, channel } = VIEWS[view];
  const { inputLog, replayed, same } = await battleOf(id);
  if (!same) return { ...base, error: 'the input log does not replay the battle' };
  const observed = replayed.channels[channel];
  const start = inputLog.find(l => l.startsWith('>start '));
  const formatid = JSON.parse(start.slice(start.indexOf('{'))).formatid;
  const players = [];
  for (const line of inputLog) {
    const m = /^>player (p[12]) /.exec(line);
    if (m && !players[Number(m[1][1]) - 1]) players[Number(m[1][1]) - 1] = JSON.parse(line.slice(line.indexOf('{')));
  }
  const truth = players.map(p => Teams.unpack(p.team));
  const known = [0, 1].map(s => !infer.includes(`p${s + 1}`));
  const zero = Object.fromEntries(STATS.map(s => [s, 0]));
  const sets = truth.map((team, s) => (known[s] ? team : team.map(set => ({ ...set, evs: { ...zero } }))));
  const usage = usageSpreads()?.spreads || null;
  const inf = await inferSpreads({
    formatid, sets, known, playerNames: players.map(p => p.name), observed, channel,
    sampleSeed: 1, threads: 1, usage,
    truth: Object.fromEntries(truth.flatMap((team, s) => (known[s] ? [] : team.map((set, i) => [`p${s + 1}:${i}`, set.evs || {}])))),
  });
  const inferred = new Set(truth.flatMap((team, s) => (known[s] ? [] : team.map((_, i) => `p${s + 1}:${i}`))));
  const real = new Map();
  const witness = new Map();
  for (const [s, team] of truth.entries()) {
    for (let i = 0; i < team.length; i++) {
      const pid = `p${s + 1}:${i}`;
      const { nature, evs } = team[i];
      const pick = inferred.has(pid) ? inf.picks[s][i] : evs;
      real.set(pid, withNature(evs, nature));
      witness.set(pid, withNature(pick, nature));
    }
  }
  const joints = inf.joints || [];
  const index = indexJoints(joints);
  const played = [];
  const seed = sampler(1 ^ 0x5eed).seed();
  const playerNames = players.map(p => p.name);
  const rebuilt = async (packedTeams) => {
    const built = await reconstruct({
      formatid, packedTeams, playerNames, observed, channel, forced: inf.built?.forced, seed, sampleSeed: 1, maxProbes: probes, maxBacktracks: 2, threads: 1,
    });
    const { complete, limits = [], stop, diffs = [] } = built.report;
    const d = diffs[0];
    return {
      rebuild: complete ? 'matched' : limits.length ? 'limited' : 'unmatched', limits, stop,
      ...(d ? { rebuildAt: { turn: d.turn, index: d.index, expected: d.expected ?? null, actual: d.actual ?? null } } : {}),
    };
  };
  const compare = async (label, spreads) => {
    const packed = packTeams(truth, spreads);
    const got = await replayPacked(inputLog, packed);
    const want = text(observed);
    const have = text(got?.[channel]);
    const diff = got ? firstDivergence(want.split('\n'), have.split('\n')) : { index: 0, expected: want.split('\n')[0], actual: null };
    const replay = !!got && !diff;
    played.push({
      label,
      projected: [...inferred].every(pid => containsSpread(inf.knowledge.get(pid), spreads.get(pid), spreads.get(pid).nature)),
      link: linksAllow(index, spreads),
      order: ordersAllow(inf.orders, spreads, inf.knowledge),
      replay,
      ...(diff ? { at: diff.index, expected: diff.expected ?? null, actual: diff.actual ?? null } : {}),
      ...(rebuild && !replay ? await rebuilt(packed) : {}),
    });
  };
  await compare('real', real);
  if (inf.complete) await compare('witness', witness);

  const byRows = [...joints].sort((a, b) => b.rows.length - a.rows.length).slice(0, 8);
  for (const j of byRows) {
    const B = inf.knowledge.get(j.defender);
    const A = inf.knowledge.get(j.attacker);
    const bMon = inf.pokemon.find(p => p.id === j.defender);
    const aMon = inf.pokemon.find(p => p.id === j.attacker);
    if (!B || !A || B.known || A.known || !bMon?.stats?.hp || !aMon?.stats?.[j.stat]) continue;
    const bEnds = [bMon.stats.hp.min, bMon.stats.hp.max];
    const aEnds = [aMon.stats[j.stat].min, aMon.stats[j.stat].max];
    const bPrev = inf.picks[Number(j.defender[1]) - 1][Number(j.defender.split(':')[1])];
    const aPrev = inf.picks[Number(j.attacker[1]) - 1][Number(j.attacker.split(':')[1])];
    const bSpreads = [...new Set(bEnds)].map(v => spreadAt(B, 'hp', v, bPrev)).filter(Boolean);
    const aSpreads = [...new Set(aEnds)].map(v => spreadAt(A, j.stat, v, aPrev)).filter(Boolean);
    for (const b of bSpreads) for (const a of aSpreads) {
      const spreads = new Map(witness);
      spreads.set(j.defender, withNature(b, real.get(j.defender).nature));
      spreads.set(j.attacker, withNature(a, real.get(j.attacker).nature));
      const tag = `${j.defender} hp ${b.hp} × ${j.attacker} ${j.stat} ${a[j.stat]}`;
      await compare(tag, spreads);
    }
  }
  const ids = inf.pokemon.filter(p => p.seen && inferred.has(p.id) && !p.known && p.spreads > 1).map(p => p.id);
  for (let n = 0; n < samples && ids.length; n++) {
    const pid = ids[n % ids.length];
    const [one] = sampleSpreads(inf.knowledge.get(pid), 1, 1000 + n * 17);
    if (!one) continue;
    const spreads = new Map(real);
    spreads.set(pid, withNature(one, real.get(pid).nature));
    await compare(`sample ${n + 1} ${pid}`, spreads);
  }
  const allowed = p => p.projected && p.link && p.order;
  const counterexamples = played.filter(p => !allowed(p) && (p.replay || p.rebuild === 'matched')).map(p => p.label);
  const sound = allowed(played[0]) && (!inf.complete || allowed(played[1])) && !counterexamples.length;
  const before = new Map([...inferred].map(pid => [pid, spreadsLeft(inf.knowledge.get(pid))]));
  const copy = cloneKnowledge(inf.knowledge);
  const removed = sound ? applyJoints(copy, index, inf.orders) : 0;
  const realKept = allowed(played[0]) && [...inferred].every(pid => containsSpread(copy.get(pid), real.get(pid), real.get(pid).nature));
  const pokemon = [...inferred].map(pid => {
    const p = inf.pokemon.find(x => x.id === pid);
    return {
      id: pid, species: p?.species, seen: !!p?.seen,
      spreads: before.get(pid), after: spreadsLeft(copy.get(pid)),
      ranges: p ? Object.fromEntries(STATS.map(s => [s, p.stats[s] ? `${p.stats[s].min}-${p.stats[s].max}` : null])) : null,
    };
  });
  const corners = played.filter(p => p.label.includes('×'));
  return {
    ...base,
    complete: inf.complete,
    stop: inf.stop,
    events: inf.work.events,
    seconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    sound,
    counterexamples,
    realKept,
    removed,
    joints: joints.map(j => ({ attacker: j.attacker, defender: j.defender, stat: j.stat, keys: j.rows.length })),
    pokemon,
    played,
    corners: corners.length,
    cornersRejected: corners.filter(p => !allowed(p) && !p.replay && p.rebuild !== 'matched').length,
    cornersReplayFail: corners.filter(p => allowed(p) && !p.replay).length,
    samplesRejected: played.filter(p => p.label.startsWith('sample') && !allowed(p) && !p.replay && p.rebuild !== 'matched').length,
    samplesReplayFail: played.filter(p => p.label.startsWith('sample') && allowed(p) && !p.replay).length,
    ...(rebuild ? {
      rebuildProbes: probes,
      rebuilt: Object.fromEntries(['matched', 'unmatched', 'limited'].map(r => [
        r, played.filter(p => allowed(p) && !p.replay && p.rebuild === r).map(p => p.label),
      ])),
    } : {}),
  };
}

function casesOf() {
  const tier = arg('tier', 'quick');
  const only = arg('only');
  let cases = BATTLES.filter(b => (tier === 'recordings' ? b.quick && !b.id.includes(':') : tier === 'quick' ? b.quick : false));
  if (tier !== 'quick' && tier !== 'recordings') throw new Error('--tier quick|recordings');
  if (only) {
    const ids = new Set(only.split(','));
    cases = BATTLES.filter(b => ids.has(b.id));
  }
  const views = (arg('views', 'both@spectator')).split(',');
  for (const v of views) if (!VIEWS[v]) throw new Error(`unknown view ${v}`);
  let jobs = cases.flatMap(b => views.map(view => ({ id: b.id, view })));
  const shard = arg('shard');
  if (shard) {
    const [i, n] = shard.split('/').map(Number);
    if (!Number.isInteger(i) || !Number.isInteger(n) || n < 1 || i < 0 || i >= n) throw new Error('--shard <i>/<n>');
    jobs = jobs.filter((_, idx) => idx % n === i);
  }
  return jobs;
}

function fuzzOutcome(rows) {
  if (rows.some(row => row.counts.soundnessFailure)) return 'soundness failure';
  if (rows.some(row => row.counts.falsePositive)) return 'false positive';
  if (rows.some(row => row.counts.unresolved || row.reasons.length)) return 'unresolved';
  return 'clean';
}

function printFuzzFindings(row) {
  for (const { outcome, mechanism, changes, diff, fixture } of row.findings) {
    const report = outcome === 'soundnessFailure' ? console.error : console.log;
    report(`  ${outcome === 'soundnessFailure' ? 'SOUNDNESS FAILURE' : 'false positive'} ${mechanism} ${JSON.stringify(changes)}`);
    if (diff) report(`  expected ${diff.expected ?? '(end)'}\n  got ${diff.actual ?? '(end)'}`);
    if (fixture) {
      const { teams, turns, candidates, ...fields } = fixture;
      const lines = Object.entries(fields).map(([field, value]) => `  ${field}: ${JSON.stringify(value)},`);
      const sides = teams.map(team => `    [\n${team.map(set => `      ${JSON.stringify(set)},`).join('\n')}\n    ],`);
      report(['{', ...lines, '  teams: [', ...sides, '  ],', `  turns: ${JSON.stringify(turns)},`,
        `  candidates: ${JSON.stringify(candidates)},`, '},'].join('\n'));
    }
  }
}

async function runOracleFuzz(range, outPath, resume) {
  if (!/^\d+-\d+$/.test(range)) throw new Error('--fuzz needs an inclusive first-last range');
  const [first, last] = range.split('-').map(Number);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first > last) throw new Error('--fuzz needs an inclusive first-last range');
  const cap = Number(arg('turns', '1'));
  if (!Number.isInteger(cap) || cap < 1 || cap > FUZZ_TURNS) throw new Error(`--turns needs an integer from 1 to ${FUZZ_TURNS}`);
  const views = [...new Set(arg('views', Object.keys(VIEWS).join(',')).split(','))];
  for (const view of views) if (!Object.hasOwn(VIEWS, view)) throw new Error(`unknown view ${view}`);
  const shard = arg('shard', '0/1');
  if (!/^\d+\/\d+$/.test(shard)) throw new Error('--shard <i>/<n>');
  const [i, n] = shard.split('/').map(Number);
  if (!Number.isSafeInteger(i) || !Number.isSafeInteger(n) || i >= n) throw new Error('--shard <i>/<n>');
  if (resume && !outPath) throw new Error('--resume requires --out');
  const options = { range, cap, views, shard };
  const saved = resume && fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, 'utf8')) : null;
  if (saved && JSON.stringify(saved.oracleFuzz) !== JSON.stringify(options)) throw new Error('--resume requires the original fuzz range, turns, views and shard');
  const done = new Map((saved?.cases || []).filter(row => !row.error).map(row => [row.number, row]));
  const rows = [];
  if (outPath) fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  const selectedViews = Object.fromEntries(views.map(view => [view, VIEWS[view]]));
  let teams;
  for (let number = first + i; number <= last; number += n) {
    const id = `fuzz:${number}`;
    let row = done.get(number);
    if (!row) {
      const started = Date.now();
      teams ||= fuzzTeams().teams;
      try {
        const played = await playFuzz(fuzzRecipe(number, teams, cap));
        const byView = await fuzzOracleBattle(id, played, selectedViews);
        row = { id, number, outcome: fuzzOutcome(Object.values(byView)), byView };
      } catch (error) {
        row = { id, number, outcome: 'unresolved', error: error.message };
        console.error(`${id} ERROR ${error.stack}`);
      }
      row.seconds = (Date.now() - started) / 1000;
      if (outPath) {
        // Include resumed rows yet to be visited if the run is interrupted.
        done.set(row.number, row);
        fs.writeFileSync(`${outPath}.tmp`, JSON.stringify({ oracleFuzz: options, cases: [...done.values()] }, null, 2));
        fs.renameSync(`${outPath}.tmp`, outPath);
      }
    }
    rows.push(row);
    const counts = Object.values(row.byView || {}).map(v => v.counts);
    const sum = key => counts.reduce((total, c) => total + c[key], 0);
    const info = `${id} ${row.outcome} ${row.seconds.toFixed(2)}s, ${sum('matched')} matches kept, ${sum('rejected')} rejected, `
      + `${sum('falsePositive')} false positives, ${sum('soundnessFailure')} soundness failures, ${sum('unresolved')} unresolved probes`;
    console.log(info);
    for (const view of Object.values(row.byView || {})) printFuzzFindings(view);
  }
  const count = outcome => rows.filter(row => row.outcome === outcome).length;
  const average = rows.reduce((total, row) => total + row.seconds, 0) / (rows.length || 1);
  console.log(`Oracle fuzz total: ${rows.length} battles, ${count('clean')} clean, ${count('false positive')} false positive, `
    + `${count('soundness failure')} soundness failure, ${count('unresolved')} unresolved, ${average.toFixed(2)}s/battle`);
  if (count('soundness failure') || rows.some(row => row.error)) process.exitCode = 1;
}

const outPath = arg('out');
const resume = flag('resume');
const samples = Number(arg('samples', '6'));
const oracle = flag('oracle');
const oracleFuzz = flag('fuzz');
if ((oracleFuzz || flag('turns')) && !oracle) throw new Error('--fuzz and --turns require --oracle');
if (flag('turns') && !oracleFuzz) throw new Error('--turns requires --fuzz');
const audit = flag('audit');
const verifyPruning = flag('verify-pruning');
if (!oracle && (audit || verifyPruning)) throw new Error('--audit and --verify-pruning require --oracle');
const rebuild = flag('rebuild');
const probes = Number(arg('probes', '600'));
if (rebuild && (!Number.isSafeInteger(probes) || probes < 1)) throw new Error('--probes needs a positive integer');
const jobs = oracle ? [] : casesOf();
let cases = [];
if (!oracle && resume && outPath && fs.existsSync(outPath)) {
  cases = (JSON.parse(fs.readFileSync(outPath, 'utf8')).cases || []).filter(c => Array.isArray(c.counterexamples)
    && c.played?.every(p => typeof p.projected === 'boolean' && typeof p.order === 'boolean') && c.rebuildProbes === (rebuild ? probes : undefined));
}
const seen = new Set(cases.map(c => `${c.id} ${c.view}`));
const save = () => {
  if (!outPath) return;
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify({ cases }, null, 2));
};

if (oracle) {
  const only = arg('only');
  if (oracleFuzz) {
    if (audit || verifyPruning || flag('only')) throw new Error('--fuzz takes a battle range in place of fixture selection');
    await runOracleFuzz(arg('fuzz', ''), outPath, resume);
  }
  if (only) for await (const row of fuzzOracleFixtures(new Set(only.split(',')))) {
    cases.push(row);
    const outcome = fuzzOutcome([row]);
    console.log(`${row.id} ${outcome}, ${row.runs} simulator runs`);
    printFuzzFindings(row);
    if (outcome === 'soundness failure') process.exitCode = 1;
    save();
  }
  for await (const row of oracleFuzz ? [] : oracleCases({ only: only ? new Set(only.split(',')) : null, audit, verifyPruning })) {
    cases.push(row);
    const count = (oracle, kept) => row.played.filter(p => p.oracle === oracle && p.kept === kept).length;
    const unresolved = row.played.filter(p => p.oracle === 'unresolved').length;
    const missed = count('matched', false);
    console.log(`${row.id}: ${count('matched', true)} matches kept, ${missed} lost, `
      + `${count('excluded', true)} exclusions still kept, ${count('excluded', false)} rejected, `
      + `${unresolved} unresolved, inference CPU ${row.inferenceCpuMs} ms`);
    if (row.projection) console.log(`${row.id}: projected defender checked against ${row.projection.checked} legal Attack and Special Attack allocations`);
    for (const exclusion of row.exclusions) {
      console.log(`${row.id}: marginal ${JSON.stringify(exclusion.changes)} checked against ${exclusion.checked} partner allocations, ${exclusion.oracle}`);
      if (exclusion.witness) console.error(`  matching team ${JSON.stringify(exclusion.witness)}`);
    }
    if (row.parity) {
      const { checked, prunedRuns, unprunedRuns } = row.parity;
      console.log(`${row.id}: ${checked} identical verdicts, ${prunedRuns} pruned runs, ${unprunedRuns} unpruned runs`);
    }
    if (row.audit) {
      const { checked, runs, matched, rejected, soundnessErrors, falsePositives, unresolved: pending } = row.audit;
      const view = Object.keys(VIEWS).find(key => VIEWS[key].channel === row.channel);
      console.log(`${row.id} ${view}: ${checked} teams, ${runs} runs, ${matched} matches kept, ${rejected} rejected, `
        + `${falsePositives.length} false positives, ${soundnessErrors.length} soundness errors, ${pending.length} unresolved`);
      for (const probe of soundnessErrors) console.error(`  inference rejected match ${JSON.stringify(probe.changes)}`);
      if (!outPath) for (const probe of falsePositives) console.log(`  false positive ${JSON.stringify(probe.changes)}`);
      if (soundnessErrors.length) process.exitCode = 1;
    }
    if (!row.complete) console.error(`${row.id}: inference did not complete (${row.stop})`);
    if (row.projectionRegression) console.error(`${row.id}: expected a simulator exclusion that survives with links off`);
    if (row.jointMatchRegression) console.error(`${row.id}: expected both changed spreads to match together`);
    if (row.cutoffRegression) console.error(`${row.id}: expected the link only for a fully verified replay`);
    if (row.excludedPairRegression) console.error(`${row.id}: expected an exclusion proved only by the tested link`);
    if (row.excludedSpreadRegression) console.error(`${row.id}: expected a simulator exclusion to be absent from the inferred spreads`);
    if (!row.complete || row.played[0].oracle !== 'matched' || missed || row.projectionRegression || row.jointMatchRegression
      || row.cutoffRegression || row.excludedPairRegression || row.excludedSpreadRegression) process.exitCode = 1;
    save();
  }
  if (!oracleFuzz && !cases.length) throw new Error('no matching oracle fixtures');
  const sweeps = cases.map(row => row.audit).filter(Boolean);
  if (sweeps.length) {
    const total = field => sweeps.reduce((sum, sweep) => sum + sweep[field].length, 0);
    const checked = sweeps.reduce((sum, sweep) => sum + sweep.checked, 0);
    console.log(`Audit total: ${sweeps.length} fixtures, ${checked} teams, ${total('falsePositives')} false positives, `
      + `${total('soundnessErrors')} soundness errors, ${total('unresolved')} unresolved`);
  }
} else {
  for (const job of jobs) {
    if (seen.has(`${job.id} ${job.view}`)) continue;
    let row;
    try {
      row = await runCase(job.id, job.view, samples, { rebuild, probes });
    } catch (err) {
      row = { ...job, error: String(err?.stack || err).split('\n')[0] };
    }
    cases.push(row);
    save();
    const tail = row.error ? `ERROR ${row.error}`
      : `events ${row.events}  corners ${row.cornersRejected}/${row.corners} rejected  seed-fail ${row.cornersReplayFail}  samples ${row.samplesRejected} rejected ${row.samplesReplayFail} seed-fail  removed ${row.removed}  real ${row.realKept ? 'kept' : 'LOST'}  inference ${row.sound ? 'sound' : 'UNSOUND'}${row.rebuilt ? `  inference-kept misses rebuilt ${row.rebuilt.matched.length} unmatched ${row.rebuilt.unmatched.length} limited ${row.rebuilt.limited.length}` : ''}  ${row.seconds}s`;
    const verdict = row.error ? 'ERROR' : !row.sound || !row.realKept ? 'UNSOUND' : row.complete ? 'PASS' : 'GAVE UP';
    console.log(`${verdict}  ${row.id}  ${row.view}  ${tail}`);
    if (row.counterexamples?.length) console.error(`  inference rejected matching replays: ${row.counterexamples.join(', ')}`);
  }

  const ok = cases.filter(c => !c.error);
  const sum = (f) => ok.reduce((t, c) => t + (f(c) || 0), 0);
  console.log(`cases ${cases.length}  corners rejected ${sum(c => c.cornersRejected)} of ${sum(c => c.corners)}  `
    + `inference-kept corners the true dice miss ${sum(c => c.cornersReplayFail)}  `
    + `keys or values the links would drop ${sum(c => c.removed)}  `
    + `real spread lost ${ok.filter(c => c.realKept === false).length}  `
    + `unsound inference ${ok.filter(c => c.sound === false).length}`);
  if (rebuild) {
    const n = r => sum(c => c.rebuilt?.[r]?.length);
    console.log(`inference-kept misses: ${n('matched')} rebuilt with other dice, ${n('unmatched')} unmatched, ${n('limited')} search-limited`);
  }
  if (cases.some(c => c.error || !c.sound || !c.realKept)) process.exitCode = 1;
}
if (outPath) console.log(path.resolve(outPath));
