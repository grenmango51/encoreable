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
 *   npm run false -- --oracle --sheets closed    audit legal set alternatives from each player's closed view
 *   npm run false -- --oracle --verify-pruning  compare fixture probes without draw pruning
 *   ENCOREABLE_VERIFY_ORACLE=1 compares snapshot search with replay from the start.
 *   ENCOREABLE_VERIFY_CHOICES=1 checks each side's accepted choices before Showdown commits the turn.
 *   ENCOREABLE_VERIFY_CHOICES_LIMIT caps parser and preview trials per request (default 200000).
 *   Incomplete verification exits with status 2 if there was no failure.
 *   Late module loads are named, counted in oracle reports, and make the command exit 1.
 *   npm run false -- --oracle --fuzz 1-300 --turns 1 --shard 0/8 --out <file>
 *                                        enumerate short Reg M-D games from all three views
 *   Paste emitted entries into module.exports.fuzz in fixtures/false.js and replay with --oracle --only <id>.
 *   npm run false -- --rebuild           also rebuild every team the true dice miss, searching the dice
 *   npm run false -- --joint-samples 0:4 --only fuzz:101 --views p2@p1 --out samples.jsonl
 *   npm run false -- --joint-samples 0:4 --mimic-dir <dir>[,<dir>...] [--only mimic:<id>]
 *   npm run false -- --retry-samples <unresolved.jsonl> --mimic-dir <dir> --node-limit <n> --out <new.jsonl>
 *   npm run false -- --sample-report part-0.jsonl,part-1.jsonl
 *
 * A matching replay outside the returned spreads, links, or speed orders is a soundness failure.
 * A pair the link allows and the battle's own dice do not replay may still
 * exist under other dice, so it is counted apart. This also checks whether
 * reapplying the links could narrow the reported knowledge further.
 *
 * Random samples change one seen Pokémon at a time around the recorded team.
 * With --rebuild, the reconstruction search tries other dice and choices.
 * A match is a witness. Any failed search leaves the candidate unresolved.
 * The closed oracle changes one fielded set at a time around the planted
 * teams, with the other sets fixed. --audit also uses the wider fixture roster.
 *
 * --joint-samples <first>[:<count>] samples whole teams, conditional on the links
 * and orders. Indices start at 0. It defaults to all three open-sheet views.
 * The true dice get the first try, then reconstruction searches dice with the
 * recorded choices. A rebuilt witness must replay exactly in a fresh simulator.
 * After that a simulator tree explores choices and dice. --sample-seed <seed>
 * defaults to 1, --node-limit <n> to 512 tree nodes per sample.
 * --out appends one JSON line per sample. --resume reuses the newest row
 * from a file with matching audit keys and node limits. Use a new --out when the audit key changes.
 * --sample-report pools the newest fingerprinted revision of each sample when
 * the audit identities match. Rows without a fingerprint and late-load retries
 * are counted separately.
 * --shard i/n partitions sample units. --sample-report reads and pools JSONL.
 * --retry-samples keeps saved spreads and seeds. With a larger node limit it
 * also scales the probe or component proposal limit if the previous search
 * stopped there. Retry rows carry their budgets and replace the old verdict
 * for that sample in a report of the original cohort.
 *
 * Flags: --tier quick|recordings|full --only <id>[,<id>...] --views <v>[,<v>...]
 *        --shard <i>/<n> --out <file> --resume --samples <n> --oracle [--audit | --verify-pruning] [--sheets closed] --rebuild [--probes <n>]
 *        --oracle --fuzz <first-last> [--turns <n>] (default 1; --views, --shard, --out, --resume supported)
 */

import fs from 'fs';
import path from 'path';
import { createHash } from 'node:crypto';
import { createRequire } from 'module';

import { fuzzOracleBattle, fuzzOracleFixtures } from './lib/false-oracle.mjs';
import { battleLines, firstDivergence } from './lib/protocol.mjs';
import { inferSpreads } from './lib/inference/infer.mjs';
import { replayWithLoadCheck, simulatorAuditIdentity, simulatorLoadCount, simulatorLoadReport, startSimulatorAudit } from './lib/oracle-choices.mjs';
import { reconstruct, reconstructRecorded, sampler } from './lib/reconstruct.mjs';
import { applyJoints, indexJoints, linksAllow, sampleSpreads } from './lib/inference/joints.mjs';
import {
  FLAT, KEY_DEF, KEY_HP, KEY_SPD, aliveOf, cloneKnowledge, containsSpread, fullEvs, maskKeys, spreadAt, spreadsLeft,
} from './lib/inference/knowledge.mjs';
import { FUZZ_TURNS, fuzzRecipe, fuzzTeams, playFuzz } from './lib/fuzz.mjs';
import { MIMIC_DIR, mimicRecipe, playMimic, usageSpreads } from './lib/mimic.mjs';
import { loadSource } from './lib/replay-source.mjs';
import {
  CHOICE_VERIFICATION_VERSION, SAMPLE_AUDIT_REVISION, choiceVerificationLimit, closedOracleCases, oracleCases, ordersAllow,
  replayOracle, summarizeChoiceVerification, summarizeParityVerification,
} from './lib/false-oracle.mjs';

const require = createRequire(import.meta.url);
const { BattleStream, Teams } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const { BATTLES } = require('./fixtures/benchmark.js');

const ROOT = process.cwd();
const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
const REBUILD_ATTEMPTS = 128;
const COMPONENT_PROPOSALS = 100_000;
const FUZZ_AUDIT_REVISION = 4;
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
  const recorded = { header: [], turns: [] };
  let supported = true;
  try {
    for (const line of inputLog.map(l => String(l).trimEnd()).filter(l => l.startsWith('>'))) {
      const player = /^>player p[12] (.*)$/.exec(line);
      if (line.startsWith('>start ') || (player && JSON.parse(player[1]).team)) {
        recorded.header.push(line);
      } else if (player || /^>(?:p[12]|reseed|forcewin|forcelose|forcetie)(?: |$)/.test(line)) {
        (recorded.turns[stream.battle.turn] ??= []).push(line);
      } else if (!/^>(?:rng|chat|chat-inputlogonly)(?: |$)/.test(line)) {
        supported = false;
      }
      if (/^>p[12] undo$/.test(line)) supported = false;
      await stream.write(line);
    }
    const raw = stream.battle.log.join('\n');
    const channels = extractChannelMessages(raw, [-1, 0, 1, 2]);
    return { omniscient: channels[-1], channels, recorded: supported && recorded.header.length === 3 ? recorded : null };
  } finally {
    stream.destroy?.();
    await Promise.race([drain, Promise.resolve()]);
  }
}

let fuzzPool = null;
async function battleOf(id, source) {
  if (id.startsWith('fuzz:')) {
    fuzzPool ||= fuzzTeams().teams;
    const played = await playFuzz(fuzzRecipe(Number(id.slice(5)), fuzzPool, FUZZ_TURNS));
    const replayed = await replayInputLog(played.inputLog);
    const same = battleLines(replayed.channels[1]).join('\n') === battleLines(played.ch1).join('\n');
    return { inputLog: played.inputLog, replayed, same };
  }
  if (id.startsWith('mimic:')) {
    const recipe = mimicRecipe(id, source);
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

function withPackedTeam(line, packed) {
  const m = /^>player (p([1-4])) (.*)$/.exec(line);
  const player = m && JSON.parse(m[3]);
  // An avatar update carries no team, and the simulator refuses a second team.
  const team = player?.team && packed[Number(m[2]) - 1];
  return team ? `>player ${m[1]} ${JSON.stringify({ ...player, team })}` : line;
}

/** Play an input log in a fresh simulator, optionally swapping the packed teams. */
async function replayPacked(inputLog, packed) {
  const lines = inputLog.map(l => String(l).trimEnd()).filter(l => l.startsWith('>'));
  const stream = new BattleStream({ keepAlive: true, noCatch: true });
  // An error the stream raises while draining is a replay that failed, as one thrown by a write is.
  const drain = (async () => { for await (const chunk of stream) { /* discard */ } })().catch(() => {});
  try {
    for (const line of lines) await stream.write(packed ? withPackedTeam(line, packed) : line);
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

async function loadCase(id, view, source) {
  const { infer, channel } = VIEWS[view];
  const { inputLog, replayed, same } = await battleOf(id, source);
  if (!same) throw new Error('the input log does not replay the battle');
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
  return { inputLog, observed, formatid, players, truth, known, recorded: replayed.recorded };
}

async function inferCase(id, view, source) {
  const setup = await loadCase(id, view, source);
  const { observed, formatid, players, truth, known } = setup;
  const { channel } = VIEWS[view];
  const zero = Object.fromEntries(STATS.map(s => [s, 0]));
  const sets = truth.map((team, s) => (known[s] ? team : team.map(set => ({ ...set, evs: { ...zero } }))));
  const usage = usageSpreads()?.spreads || null;
  const inf = await inferSpreads({
    formatid, sets, known, playerNames: players.map(p => p.name), observed, channel,
    sampleSeed: 1, threads: 1, usage,
    truth: Object.fromEntries(truth.flatMap((team, s) => (known[s] ? [] : team.map((set, i) => [`p${s + 1}:${i}`, set.evs || {}])))),
  });
  return { ...setup, inf };
}

async function runCase(id, view, samples, { rebuild = false, probes = 600 } = {}) {
  const started = Date.now();
  const base = { id, view };
  const { channel } = VIEWS[view];
  const { inputLog, observed, formatid, players, truth, known, inf } = await inferCase(id, view);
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

// The joint sampler uses independent uniform proposals over the existing
// key and flat domains. The membership check also enforces every local tie.
function spreadSampler(knowledge, nature) {
  const keys = maskKeys(knowledge.keys);
  const flats = FLAT.map(stat => aliveOf(knowledge.dom[stat]));
  return pick => {
    if (!keys.length || flats.some(domain => !domain.length)) return null;
    for (let attempt = 0; attempt < 10_000; attempt++) {
      const key = keys[pick(keys.length)];
      const [atk, spa, spe] = flats.map(domain => domain[pick(domain.length)]);
      const spread = { hp: KEY_HP[key], atk, def: KEY_DEF[key], spa, spd: KEY_SPD[key], spe, nature };
      if (containsSpread(knowledge, spread, nature)) return spread;
    }
    return null;
  };
}

function samplePicker(parts) {
  const key = JSON.stringify(parts);
  let block = Buffer.alloc(0);
  let at = 0;
  let counter = 0;
  return n => {
    if (n === 1) return 0;
    const end = 2 ** 32 - (2 ** 32 % n);
    for (;;) {
      if (at === block.length) {
        block = createHash('sha256').update(key).update(String(counter++)).digest();
        at = 0;
      }
      const value = block.readUInt32LE(at);
      at += 4;
      if (value < end) return value % n;
    }
  };
}

// Links and orders only couple their two endpoints. With known spreads
// fixed, disconnected components can be sampled independently.
function proposalComponents(draw, links, orders) {
  const pending = new Set(draw.keys());
  const neighbors = new Map([...pending].map(pid => [pid, []]));
  const attach = (a, b, rule, field) => {
    neighbors.get(a)?.push({ other: b, rule, field });
    if (b !== a) neighbors.get(b)?.push({ other: a, rule, field });
  };
  for (const link of links) attach(link.attacker, link.defender, link, 'links');
  for (const order of orders || []) attach(order.fast, order.slow, order, 'orders');
  const components = [];
  while (pending.size) {
    const component = [];
    // Visit constrained slots first so failed proposals avoid drawing a
    // full roster. Close each constraint as soon as both ends are assigned.
    let frontier = pending;
    while (frontier.size) {
      const pid = [...frontier].reduce((a, b) => neighbors.get(a).length >= neighbors.get(b).length ? a : b);
      if (frontier === pending) frontier = new Set();
      frontier.delete(pid);
      pending.delete(pid);
      const step = { pid, roll: draw.get(pid), links: [], orders: [] };
      component.push(step);
      for (const { other, rule, field } of neighbors.get(pid)) {
        if (pending.has(other)) frontier.add(other);
        else step[field].push(rule);
      }
    }
    components.push(component);
  }
  return components;
}

function drawComponents(components, real, draw, pick, knowledge, limit) {
  const spreads = new Map([...real].filter(([pid]) => !draw.has(pid)));
  let fallbackProposals = 0;
  for (const component of components) {
    let accepted = false;
    for (let attempt = 0; attempt < limit; attempt++) {
      fallbackProposals++;
      accepted = true;
      for (const { pid, roll, links, orders } of component) {
        const spread = roll(pick);
        if (!spread) return { fallbackProposals, reason: 'spread proposal limit' };
        spreads.set(pid, spread);
        if (linksAllow(links, spreads) && ordersAllow(orders, spreads, knowledge)) continue;
        // This partial proposal failed a fully assigned constraint. The
        // unread draws would have been independent, so skipping them gives
        // the same uniform distribution conditional on acceptance.
        accepted = false;
        break;
      }
      if (accepted) break;
    }
    if (!accepted) return { fallbackProposals, reason: 'joint proposal limit' };
  }
  return { fallbackProposals, sampled: spreads };
}

async function* sampleCase({ id, view, mimicSource }, indices, sampleSeed, { nodeLimit, verification, source, retry }) {
  const started = performance.now();
  const audit = { id, view, sampleSeed, auditRevision: SAMPLE_AUDIT_REVISION, nodeLimit, verification, ...auditIdentity,
    ...(mimicSource ? { mimicSource } : {}),
  };
  let setup;
  try {
    const needsInference = !retry || indices.some(sample => !retry.get(sample).spreads);
    setup = await (needsInference ? inferCase : loadCase)(id, view, source);
  } catch (error) {
    if (simulatorLoadCount()) yield {
      ...audit, sample: indices[0], previewMode: 'full-after-late-load', ...simulatorLoadReport(),
      verdict: 'unresolved', runs: 0, reasons: ['late load'], error: error instanceof Error ? error.message : String(error),
    };
    throw error;
  }
  const { inputLog, observed, formatid, truth, known, inf, recorded } = setup;
  const { channel } = VIEWS[view];
  const oracleLines = log => battleLines(log, { keepPlayerMetadata: true });
  const lines = oracleLines(observed);
  const turns = Number(lines.findLast(line => line.startsWith('|turn|'))?.slice(6)) || 0;
  const index = indexJoints(inf?.joints || []);
  const real = new Map();
  const draw = new Map();
  for (const [s, team] of truth.entries()) for (const [i, set] of team.entries()) {
    const pid = `p${s + 1}:${i}`;
    const spread = withNature(set.evs, set.nature);
    real.set(pid, spread);
    if (!known[s]) draw.set(pid, inf ? spreadSampler(inf.knowledge.get(pid), spread.nature) : null);
  }
  const inferenceSeconds = (performance.now() - started) / 1000;
  let components;
  for (const sample of indices) {
    const start = performance.now();
    const previous = retry?.get(sample);
    const probeLimit = previous && !previous.reasons.includes('probe limit')
      ? previous.retry?.probeLimit ?? previous.nodeLimit : nodeLimit;
    const componentLimit = previous?.reasons.includes('joint proposal limit')
      ? COMPONENT_PROPOSALS * (nodeLimit / 512) : previous?.retry?.componentLimit ?? COMPONENT_PROPOSALS;
    const limits = previous ? { probeLimit, componentLimit, previousNodeLimit: previous.nodeLimit } : undefined;
    const pick = samplePicker([id, view, sample, sampleSeed]);
    let proposals = 0;
    let rejected = 0;
    let result;
    let sampled;
    let fallbackProposals;
    if (previous?.spreads) {
      const saved = new Map(Object.entries(previous.spreads));
      if (saved.size !== draw.size || [...draw.keys()].some(pid => !saved.has(pid))) {
        throw new Error(`${id} ${view} sample ${sample}: saved spreads do not cover the inferred roster`);
      }
      sampled = new Map([...real, ...saved]);
      ({ proposals, rejected, fallbackProposals } = previous);
    }
    for (; !sampled && proposals < 10_000;) {
      const spreads = new Map(real);
      for (const [pid, roll] of draw) {
        const spread = roll(pick);
        if (!spread) {
          result = { verdict: 'unresolved', runs: 0, reasons: ['spread proposal limit'] };
          break;
        }
        spreads.set(pid, spread);
      }
      if (result) break;
      proposals++;
      if (linksAllow(index, spreads) && ordersAllow(inf.orders, spreads, inf.knowledge)) {
        sampled = spreads;
        break;
      }
      rejected++;
    }
    if (!sampled && !result) {
      // Retain the original proposal stream up to its cap. Every accepted
      // component is uniform on its own support, independent of the other
      // components and of the earlier rejected whole-team proposals.
      components ??= proposalComponents(draw, index, inf.orders);
      const fallback = drawComponents(components, real, draw, pick, inf.knowledge, componentLimit);
      fallbackProposals = fallback.fallbackProposals;
      if (fallback.reason) result = { verdict: 'unresolved', runs: 0, reasons: [fallback.reason] };
      else {
        sampled = fallback.sampled;
        if (!linksAllow(index, sampled) || !ordersAllow(inf.orders, sampled, inf.knowledge)) {
          throw new Error(`${id} ${view}: component sampler accepted a forbidden spread`);
        }
      }
    }
    let details;
    let rebuildWork;
    if (sampled) {
      const packed = packTeams(truth, sampled);
      const divergenceOf = channels => firstDivergence(lines, oracleLines(channels?.[channel] || []));
      const replay = (log, changed) => replayWithLoadCheck(() => replayPacked(log, changed), channels => !!channels && !divergenceOf(channels));
      const trueDice = await replay(inputLog, packed);
      const diff = divergenceOf(trueDice.output);
      if (trueDice.matched) {
        result = { verdict: 'witness', runs: 0, witnessSource: 'true-dice' };
      } else if (recorded) {
        const built = await reconstructRecorded({
          formatid, packedTeams: packed, observed, channel, maxAttempts: REBUILD_ATTEMPTS,
          recorded: { ...recorded, header: recorded.header.map(line => withPackedTeam(line, packed)) },
        });
        rebuildWork = { rebuildAttempts: built.attempts };
        if (built.error) rebuildWork.rebuildError = built.error;
        else if (!built.inputLog) Object.assign(rebuildWork, { rebuildStop: built.stop, rebuildLimits: built.limits });
        if (built.inputLog) {
          const verified = await replay(built.inputLog);
          if (verified.matched) {
            result = { verdict: 'witness', runs: 0, witnessSource: 'rebuild', witnessInputLog: built.inputLog };
          } else {
            rebuildWork.rebuildVerificationFailed = true;
          }
        }
      }
      if (!result) {
        result = replayOracle(inputLog, packed, lines, channel, nodeLimit, { probeLimit });
        if (result.verdict === 'witness') result.witnessSource = 'dfs';
        if (result.verdict === 'excluded') {
          const atTurn = ({ index, expected, actual }) => ({
            turn: Number(lines.slice(0, index + 1).findLast(line => line.startsWith('|turn|'))?.slice(6)) || 0,
            index, expected: expected ?? null, actual: actual ?? null,
          });
          details = {
            divergence: atTurn(result.divergence),
            trueDiceAt: diff && atTurn(diff),
            ...(retry ? { exclusionReplay: { inputLog, packed, lines, channel } } : {}),
            changes: [...draw.keys()].flatMap(pid => {
              const from = real.get(pid);
              const to = sampled.get(pid);
              const stats = STATS.filter(stat => from[stat] !== to[stat]).map(stat => ({ stat, witness: from[stat], sampled: to[stat] }));
              return stats.length ? [{ pid, species: truth[Number(pid[1]) - 1][Number(pid.slice(3))].species, stats }] : [];
            }),
          };
        }
      }
    }
    result ??= { verdict: 'unresolved', runs: 0, reasons: ['joint proposal limit'] };
    if (simulatorLoadCount()) {
      Object.assign(result, simulatorAuditIdentity(), { previewMode: 'full-after-late-load' });
      if (result.verdict === 'unresolved' && !result.reasons?.includes('late load')) result.reasons = ['late load', ...(result.reasons || [])];
    }
    yield {
      ...audit, sample, turns, proposals, rejected,
      ...(fallbackProposals === undefined ? {} : { fallbackProposals }),
      ...result, ...simulatorLoadReport(),
      inferenceComplete: inf?.complete ?? previous.inferenceComplete,
      inferenceEvents: inf?.work.events ?? previous.inferenceEvents, inferenceSeconds,
      ...(limits ? { retry: limits } : {}),
      seconds: (performance.now() - start) / 1000,
      ...(sampled ? { spreads: Object.fromEntries([...draw.keys()].map(pid => [pid, sampled.get(pid)])) } : {}),
      ...rebuildWork,
      ...details,
    };
  }
}

function shardOf() {
  const shard = arg('shard');
  if (!shard) return [0, 1];
  const [i, n] = shard.split('/').map(Number);
  if (!Number.isInteger(i) || !Number.isInteger(n) || n < 1 || i < 0 || i >= n) throw new Error('--shard <i>/<n>');
  return [i, n];
}

function mimicCases(dirs, only) {
  if (only) {
    const ids = only.split(',');
    if (new Set(ids).size !== ids.length) throw new Error('--only: duplicate mimic case');
    return ids.map(id => {
      if (!id.startsWith('mimic:') || path.basename(id) !== id) throw new Error(`--mimic-dir requires a mimic id: ${id}`);
      const name = `${id.slice('mimic:'.length)}.json`;
      const matches = dirs.map(dir => path.join(dir, name)).filter(file => fs.existsSync(file));
      if (!matches.length) throw new Error(`--mimic-dir: no game for ${id}`);
      if (matches.length > 1) throw new Error(`--mimic-dir: ${id} is in two folders`);
      return { id, file: matches[0] };
    });
  }
  const files = new Map();
  for (const dir of dirs) {
    for (const name of fs.readdirSync(dir).filter(name => name.endsWith('.json')).sort()) {
      const id = `mimic:${name.slice(0, -'.json'.length)}`;
      if (files.has(id)) throw new Error(`--mimic-dir: ${id} is in two folders`);
      files.set(id, { id, file: path.join(dir, name) });
    }
  }
  return [...files.values()];
}

function casesOf(joint = false) {
  const tier = arg('tier', 'quick');
  const only = arg('only');
  let cases = BATTLES.filter(b => tier === 'full' || (b.quick && (tier === 'quick' || !b.id.includes(':'))));
  if (!['quick', 'recordings', 'full'].includes(tier)) throw new Error('--tier quick|recordings|full');
  if (mimicDirs) cases = mimicCases(mimicDirs, only);
  else if (only) {
    const ids = new Set(only.split(','));
    cases = BATTLES.filter(b => ids.has(b.id));
  }
  const views = (arg('views', joint ? Object.keys(VIEWS).join(',') : 'both@spectator')).split(',');
  for (const v of views) if (!VIEWS[v]) throw new Error(`unknown view ${v}`);
  const jobs = cases.flatMap(({ id, file }) => views.map(view => ({ id, view, file })));
  if (joint) return jobs;
  const [i, n] = shardOf();
  return jobs.filter((_, idx) => idx % n === i);
}

function fuzzOutcome(rows) {
  if (rows.some(row => row.counts.soundnessFailure)) return 'soundness failure';
  if (rows.some(row => row.counts.falsePositive)) return 'false positive';
  if (rows.some(row => row.error || row.counts.unresolved || row.reasons.length)) return 'unresolved';
  return 'clean';
}

function printChoiceVerification(checks, scope = '') {
  const result = summarizeChoiceVerification(checks);
  if (!result) return;
  const { status, verified, unverified, different, trials, reasons, previewRequests, previewRequestsWithNewOutcomes } = result;
  const label = scope ? `Choice verification (${scope})` : 'Choice verification';
  const why = reasons.length ? ` (${reasons.join(', ')})` : '';
  console.log(`${label} ${status}, ${verified} verified, ${unverified} unverified, ${different} different, ${trials} trials${why}`);
  if (previewRequests) console.log(`Preview composites reached new outcomes in ${previewRequestsWithNewOutcomes} of ${previewRequests} requests`);
  if (different) process.exitCode = 1;
  else if (status === 'incomplete' && (scope || process.env.ENCOREABLE_VERIFY_CHOICES === '1')) process.exitCode ||= 2;
}

function printParityVerification(checks, scope) {
  const result = summarizeParityVerification(checks);
  if (!result) return;
  const { incomplete, reasons } = result;
  console.log(`Parity verification${scope ? ` (${scope})` : ''} incomplete (${reasons.join(', ')}), ${incomplete} ${incomplete === 1 ? 'check' : 'checks'}`);
  process.exitCode ||= 2;
}

function lateLoadReport(rows) {
  const known = rows.filter(row => Number.isSafeInteger(row.lateLoads));
  if (!known.length) return 'late module loads unrecorded';
  const loads = known.reduce((sum, row) => sum + row.lateLoads, 0);
  const count = `${loads} late module ${loads === 1 ? 'load' : 'loads'}`;
  return known.length < rows.length ? `${count} (${rows.length - known.length} unrecorded)` : count;
}

function printChoiceRequests(label, check) {
  for (const { request, turn, kind, at, sides, changes } of check?.requests || []) {
    const source = changes ? ` candidate ${JSON.stringify(changes)}` : '';
    const result = sides.map(({ side, status, reason, missing, preview }) => `${side} ${status}`
      + (reason ? ` (${reason})` : '') + (missing ? ` missing ${JSON.stringify(missing)}` : '')
      + (preview?.newOutcomes.length ? ` new preview outcomes ${JSON.stringify(preview.newOutcomes)}` : ''));
    console.log(`${label}${source} request ${request}, turn ${turn} ${kind}, protocol line ${at + 1}: ${result.join(', ')}`);
  }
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
  const verificationLimit = choiceVerificationLimit();
  const options = {
    range, cap, views, shard, ...(verificationLimit === null ? {} : { verificationLimit }),
    ...(process.env.ENCOREABLE_VERIFY_ORACLE === '1' ? { verifyOracle: true } : {}),
  };
  const saved = resume && fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, 'utf8')) : null;
  const marked = (saved?.cases || []).flatMap(row => sampleLoadedLate(row) ? [row] : Object.values(row.byView || {}).filter(sampleLoadedLate));
  if (marked.length) throw new Error(savedLateLoadMessage(marked));
  if (saved && JSON.stringify(saved.oracleFuzz) !== JSON.stringify(options)) {
    throw new Error('--resume requires the original fuzz range, turns, views, shard and verifier settings');
  }
  const compatible = saved?.fuzzAuditRevision === FUZZ_AUDIT_REVISION ? saved.cases || [] : [];
  const done = new Map(compatible.filter(row => !row.error && row.lateLoads === 0 && views.every(view => {
    const report = row.byView?.[view];
    return report?.lateLoads === 0 && !report.error
      && (verificationLimit === null || report.choiceVerification?.version === CHOICE_VERIFICATION_VERSION);
  }))
    .map(row => [row.number, row]));
  const rows = [];
  if (outPath) fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  const selectedViews = Object.fromEntries(views.map(view => [view, VIEWS[view]]));
  let teams;
  for (let number = first + i; number <= last; number += n) {
    const id = `fuzz:${number}`;
    let row = done.get(number);
    if (!row) {
      const started = Date.now();
      try {
        const result = await fuzzOracleBattle(id, () => {
          teams ||= fuzzTeams().teams;
          return playFuzz(fuzzRecipe(number, teams, cap));
        }, selectedViews);
        row = { id, number, ...result, outcome: result.error || result.lateLoads ? 'unresolved' : fuzzOutcome(Object.values(result.byView)) };
      } catch (error) {
        row = { id, number, outcome: 'unresolved', ...simulatorLoadReport(), error: error.message };
      }
      row.seconds = (Date.now() - started) / 1000;
      if (outPath) {
        // Include resumed rows yet to be visited if the run is interrupted.
        done.set(row.number, row);
        fs.writeFileSync(`${outPath}.tmp`, JSON.stringify({ oracleFuzz: options, fuzzAuditRevision: FUZZ_AUDIT_REVISION, cases: [...done.values()] }, null, 2));
        fs.renameSync(`${outPath}.tmp`, outPath);
      }
    }
    rows.push(row);
    const reports = Object.values(row.byView || {});
    const counts = reports.map(v => v.counts);
    const sum = key => counts.reduce((total, c) => total + c[key], 0);
    const info = `${id} ${row.outcome} ${row.seconds.toFixed(2)}s, ${sum('matched')} matches kept, ${sum('rejected')} rejected, `
      + `${sum('falsePositive')} false positives, ${sum('soundnessFailure')} soundness failures, ${sum('unresolved')} unresolved probes, `
      + lateLoadReport([row]);
    console.log(info);
    if (row.error) console.error(`${id} ERROR ${row.error}`);
    for (const [view, report] of Object.entries(row.byView || {})) {
      if (report.error) console.error(`${id} ${view} ERROR ${report.error}`);
      printFuzzFindings(report);
      printChoiceRequests(`${id} ${view}`, report.choiceVerification);
      printParityVerification([report.parityVerification], `${id} ${view}`);
    }
    if (simulatorLoadCount()) break;
  }
  const count = outcome => rows.filter(row => row.outcome === outcome).length;
  const average = rows.reduce((total, row) => total + row.seconds, 0) / (rows.length || 1);
  console.log(`Oracle fuzz total: ${rows.length} battles, ${count('clean')} clean, ${count('false positive')} false positive, `
    + `${count('soundness failure')} soundness failure, ${count('unresolved')} unresolved, ${average.toFixed(2)}s/battle, `
    + lateLoadReport(rows));
  printChoiceVerification(rows.flatMap(row => Object.values(row.byView || {}).map(view => view.choiceVerification)));
  if (count('soundness failure') || rows.some(row => row.error || Object.values(row.byView || {}).some(report => report.error))) process.exitCode = 1;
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
const closedSheets = flag('sheets');
if (closedSheets && (!oracle || arg('sheets') !== 'closed' || verifyPruning)) {
  throw new Error('--sheets closed requires --oracle and cannot be combined with --verify-pruning');
}
if (closedSheets && oracleFuzz) throw new Error('--fuzz does not take --sheets closed yet');
const rebuild = flag('rebuild');
const probes = Number(arg('probes', '600'));
if (rebuild && (!Number.isSafeInteger(probes) || probes < 1)) throw new Error('--probes needs a positive integer');
const jointSamples = arg('joint-samples');
const sampleReport = arg('sample-report');
const retrySamples = flag('retry-samples');
const mimicDir = arg('mimic-dir');
if (flag('mimic-dir') && ((!jointSamples && !retrySamples) || !mimicDir || mimicDir.startsWith('--') || mimicDir.split(',').includes(''))) {
  throw new Error('--mimic-dir <dir>[,<dir>...] requires --joint-samples or --retry-samples');
}
const mimicDirs = mimicDir ? mimicDir.split(',').map(dir => path.resolve(dir)) : null;
const sampleModes = [flag('joint-samples'), flag('sample-report'), retrySamples].filter(Boolean).length;
const sampleMode = sampleModes > 0;
if (sampleMode && (oracle || rebuild || sampleModes > 1)) {
  throw new Error('choose one of --joint-samples, --retry-samples, --sample-report, --oracle or --rebuild');
}
const auditIdentity = oracle || flag('joint-samples') || retrySamples ? startSimulatorAudit() : null;
const jobs = oracle || sampleMode ? [] : casesOf();
let cases = [];
if (!oracle && !sampleMode && resume && outPath && fs.existsSync(outPath)) {
  cases = (JSON.parse(fs.readFileSync(outPath, 'utf8')).cases || []).filter(c => Array.isArray(c.counterexamples)
    && c.played?.every(p => typeof p.projected === 'boolean' && typeof p.order === 'boolean') && c.rebuildProbes === (rebuild ? probes : undefined));
}
const seen = new Set(cases.map(c => `${c.id} ${c.view}`));
const save = () => {
  if (!outPath) return;
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify({ cases }, null, 2));
};

const sampleKey = ({ id, view, sample, sampleSeed }) => JSON.stringify([id, view, sample, sampleSeed]);

function readSamples(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => {
    const row = JSON.parse(line);
    row.auditRevision ??= 0;
    if (typeof row.id !== 'string' || !row.id || !VIEWS[row.view] || !Number.isSafeInteger(row.sample) || !row.sampleSeed
      || !Number.isSafeInteger(row.auditRevision) || row.auditRevision < 0
      || (row.auditRevision >= 2 && ((row.simulatorFingerprint !== null
        && (typeof row.simulatorFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(row.simulatorFingerprint)))
        || !['reviewed', 'full', 'full-after-late-load'].includes(row.previewMode)))
      || (row.auditRevision >= 18 && row.id.startsWith('mimic:') && !/^[a-f0-9]{64}$/.test(row.mimicSource))
      || !['witness', 'excluded', 'unresolved'].includes(row.verdict)) throw new Error(`${file}: expected a sample record`);
    return row;
  });
}

// Invert Pr_p(X <= excluded) = 0.05, summing the binomial probabilities
// in log space so the endpoints also work for large pools.
function upper95(excluded, resolved, alpha = 0.05) {
  if (!resolved) return null;
  if (excluded === resolved) return 1;
  if (!excluded) return -Math.expm1(Math.log(alpha) / resolved);
  let logChoose = 0;
  for (let i = 1; i <= Math.min(excluded, resolved - excluded); i++) logChoose += Math.log((resolved - i + 1) / i);
  let low = excluded / resolved;
  let high = 1;
  for (let step = 0; step < 53; step++) {
    const p = (low + high) / 2;
    if (p === low || p === high) break;
    const odds = Math.log1p(-p) - Math.log(p);
    let term = logChoose + excluded * Math.log(p) + (resolved - excluded) * Math.log1p(-p);
    let tail = term;
    for (let k = excluded; k > 0; k--) {
      term += Math.log(k / (resolved - k + 1)) + odds;
      tail = Math.max(tail, term) + Math.log1p(Math.exp(-Math.abs(tail - term)));
    }
    if (tail > Math.log(alpha)) low = p;
    else high = p;
  }
  return high;
}

function sampleVerifierVersion(row) {
  return row.verification?.choiceVersion ?? row.choiceVerification?.version ?? 0;
}

function sampleVerifierSettings(row) {
  return [row.verification?.oracle ?? false, row.verification?.choiceLimit ?? null];
}

function sampleAuditKey(row) {
  return JSON.stringify([row.auditRevision, row.simulatorFingerprint, row.previewMode,
    ...sampleVerifierSettings(row), sampleVerifierVersion(row)]);
}

const sampleLoadedLate = row => row.lateLoads > 0 || row.lateModules?.length > 0 || row.previewMode === 'full-after-late-load';
const poolableSample = row => row.simulatorFingerprint && !sampleLoadedLate(row);

function savedLateLoadMessage(rows) {
  const modules = new Set(rows.flatMap(row => row.lateModules || []));
  return `Saved audit rejected (${lateLoadReport(rows)})${modules.size ? `: ${[...modules].join(', ')}` : ' (module names unrecorded)'}`;
}

function checkMimicSource(sources, { id, mimicSource }) {
  if (!mimicSource) return;
  if (sources.has(id) && sources.get(id) !== mimicSource) throw new Error(`${id}: conflicting mimic replay sources`);
  sources.set(id, mimicSource);
}

function latestSamples(samples) {
  const rows = new Map();
  const sources = new Map();
  for (const row of samples) {
    const key = sampleKey(row);
    const previous = rows.get(key);
    if (!previous || previous.auditRevision < row.auditRevision
      || (previous.auditRevision === row.auditRevision && sampleVerifierVersion(previous) < sampleVerifierVersion(row))) {
      rows.set(key, row);
    }
  }
  for (const row of samples) {
    const key = sampleKey(row);
    const previous = rows.get(key);
    if (previous.auditRevision !== row.auditRevision) continue;
    if (previous.simulatorFingerprint !== row.simulatorFingerprint || previous.previewMode !== row.previewMode) {
      throw new Error(`${key}: mixed simulator fingerprints or preview modes`);
    }
    if (sampleVerifierVersion(previous) !== sampleVerifierVersion(row)) continue;
    if (sampleAuditKey(previous) !== sampleAuditKey(row)) throw new Error(`${key}: mixed verifier settings for the same sample`);
    if (previous.nodeLimit !== row.nodeLimit) throw new Error(`${key}: mixed node limits for the same sample`);
    if (previous.verdict !== row.verdict) throw new Error(`${key}: conflicting results for the same sample`);
    checkMimicSource(sources, row);
    rows.set(key, row);
  }
  return rows;
}

function reportSamples(samples) {
  const unknown = [];
  const lateLoads = [];
  const ordinary = [];
  for (const row of samples) {
    if (sampleLoadedLate(row)) lateLoads.push(row);
    else if (!row.simulatorFingerprint) unknown.push(row);
    else ordinary.push(row);
  }
  if (lateLoads.length) {
    process.exitCode = 1;
    if (flag('sample-report')) console.error(savedLateLoadMessage(lateLoads));
    console.log(`Rows after a late module load  ${lateLoadReport(lateLoads)}`);
  }
  if (simulatorLoadCount()) return;
  const rows = latestSamples(ordinary);
  if (new Set([...rows.values()].map(sampleAuditKey)).size > 1) {
    throw new Error('pooled bounds require matching audit revisions, simulator fingerprints, preview modes and verifier settings');
  }
  const groups = new Map();
  for (const row of rows.values()) {
    const key = `${row.id} ${row.view}`;
    if (!groups.has(key)) groups.set(key, []);
    // The node limit decides which samples resolve, so a case's resolved
    // samples share one exclusion rate only under one limit.
    if (groups.get(key)[0] && groups.get(key)[0].nodeLimit !== row.nodeLimit) throw new Error(`${key}: mixed node limits in one case and view`);
    groups.get(key).push(row);
  }
  const percent = (n, d) => d ? `${(100 * n / d).toFixed(2)}%` : 'n/a';
  const print = (name, batch, pooled = true) => {
    const counts = { witness: 0, excluded: 0, unresolved: 0 };
    const reasons = new Map();
    let proposals = 0;
    let rejected = 0;
    let nodes = 0;
    let seconds = 0;
    for (const row of batch) {
      counts[row.verdict]++;
      proposals += row.proposals;
      rejected += row.rejected;
      nodes += row.runs;
      seconds += row.seconds;
      for (const reason of row.reasons || []) reasons.set(reason, (reasons.get(reason) || 0) + 1);
    }
    const verdicts = `${counts.witness} witnesses, ${counts.excluded} excluded, ${counts.unresolved} unresolved`;
    if (!pooled) {
      console.log(`${name}  ${verdicts}, ${lateLoadReport(batch)}`);
      return;
    }
    const resolved = counts.witness + counts.excluded;
    const n = batch.length;
    const upper = upper95(counts.excluded, resolved);
    console.log(`${name}  ${verdicts} (${percent(counts.unresolved, n)})  `
      + `joint rejection ${rejected}/${proposals} (${percent(rejected, proposals)})  `
      + `excluded among resolved ${percent(counts.excluded, resolved)}, one-sided 95% CP upper ${upper === null ? 'n/a' : percent(Math.ceil(upper * 10_000), 10_000)}  `
      + `${n ? (nodes / n).toFixed(1) : 0} nodes/sample, ${(n ? seconds / n : 0).toFixed(3)}s/sample after inference, ${lateLoadReport(batch)}`);
    if (reasons.size) console.log(`  unresolved limits  ${[...reasons].map(([reason, count]) => `${reason} ${count}`).join(', ')}`);
  };
  for (const [name, batch] of groups) {
    print(`${name} (${batch[0].turns} turns)`, batch);
    for (const row of batch.filter(row => row.verdict === 'excluded')) {
      console.log(`  sample ${row.sample} seed ${row.sampleSeed}  closest searched path first divergence ${JSON.stringify(row.divergence)}  `
        + `true-dice divergence ${JSON.stringify(row.trueDiceAt)}  changes ${JSON.stringify(row.changes)}`);
    }
  }
  if (rows.size) print('Total', [...rows.values()]);
  // Count each chosen verdict once, but keep the diagnostics from every
  // matching audit of that sample.
  const diagnostics = ordinary.filter(row => sampleAuditKey(row) === sampleAuditKey(rows.get(sampleKey(row))));
  printChoiceVerification(diagnostics.map(row => row.choiceVerification));
  printParityVerification(diagnostics.map(row => row.parityVerification));
  if (unknown.length) {
    const name = 'Rows without a simulator fingerprint';
    print(name, unknown, false);
    printChoiceVerification(unknown.map(row => row.choiceVerification), name.toLowerCase());
    printParityVerification(unknown.map(row => row.parityVerification), name.toLowerCase());
  }
  if (groups.size > 1) {
    // Pooled counts weight a case by how many of its samples resolved, so the
    // pooled bound above is descriptive only. The rate averaged over cases and
    // views is bounded by the average of per-case bounds that hold together
    // (each at 5% / cases); a case with nothing resolved counts as 100%.
    const alpha = 0.05 / groups.size;
    const bounds = [...groups.values()].map(batch => {
      const excluded = batch.filter(row => row.verdict === 'excluded').length;
      return upper95(excluded, excluded + batch.filter(row => row.verdict === 'witness').length, alpha) ?? 1;
    });
    const mean = bounds.reduce((a, b) => a + b, 0) / bounds.length;
    console.log(`Averaged over the ${groups.size} cases and views, among resolved samples: excluded at most ${percent(Math.ceil(mean * 10_000), 10_000)} (95%, simultaneous per-case bounds). The pooled bound above is descriptive. Unresolved samples are outside both.`);
  }
}

function sampleMimicSource(source) {
  return createHash('sha256').update(JSON.stringify([source.sheets, source.lines])).digest('hex');
}

if (retrySamples) {
  const file = arg('retry-samples');
  const nodeLimit = Number(arg('node-limit'));
  if (!file || !outPath || !mimicDirs || resume || fs.existsSync(outPath)) {
    throw new Error('--retry-samples requires a source JSONL, --mimic-dir and a new --out file');
  }
  if (!Number.isSafeInteger(nodeLimit) || nodeLimit <= 512 || nodeLimit % 512 !== 0
    || !Number.isSafeInteger(COMPONENT_PROPOSALS * (nodeLimit / 512))) {
    throw new Error('--retry-samples requires --node-limit to be a larger multiple of 512');
  }
  const choiceLimit = choiceVerificationLimit();
  const verification = {
    oracle: process.env.ENCOREABLE_VERIFY_ORACLE === '1', choiceLimit,
    ...(choiceLimit === null ? {} : { choiceVersion: CHOICE_VERIFICATION_VERSION }),
  };
  const auditKey = sampleAuditKey({ auditRevision: SAMPLE_AUDIT_REVISION, ...auditIdentity, verification });
  const batch = readSamples(file);
  if (!batch.length) throw new Error(`${file}: no unresolved samples`);
  const files = mimicCases(mimicDirs, [...new Set(batch.map(row => row.id))].join(','));
  const byId = new Map(files.map(job => [job.id, job.file]));
  const groups = new Map();
  for (const row of batch) {
    if (!poolableSample(row) || sampleAuditKey(row) !== auditKey || row.verdict !== 'unresolved'
      || !Array.isArray(row.reasons) || !row.reasons.length || !Number.isSafeInteger(row.nodeLimit)
      || row.nodeLimit >= nodeLimit || (!row.spreads && !row.reasons.includes('joint proposal limit'))) {
      throw new Error(`${sampleKey(row)}: expected an unresolved sample from the same audit with a smaller node limit`);
    }
    const key = JSON.stringify([row.id, row.view, row.sampleSeed]);
    if (!groups.has(key)) groups.set(key, { first: row, retry: new Map() });
    const group = groups.get(key);
    if (group.retry.has(row.sample)) throw new Error(`${sampleKey(row)}: duplicate sample`);
    group.retry.set(row.sample, row);
  }
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  for (const { first, retry } of groups.values()) {
    const { id, view, sampleSeed } = first;
    const source = loadSource(byId.get(id));
    const mimicSource = sampleMimicSource(source);
    if ([...retry.values()].some(row => row.mimicSource !== mimicSource)) throw new Error(`${id}: conflicting mimic replay sources`);
    for await (const row of sampleCase({ id, view, mimicSource }, [...retry.keys()], sampleSeed, { nodeLimit, verification, source, retry })) {
      if (!poolableSample(row) || sampleAuditKey(row) !== auditKey) throw new Error(savedLateLoadMessage([row]));
      fs.appendFileSync(outPath, JSON.stringify(row) + '\n');
    }
  }
} else if (flag('sample-report')) {
  if (!sampleReport) throw new Error('--sample-report needs one or more JSONL paths');
  reportSamples(sampleReport.split(',').flatMap(readSamples));
} else if (flag('joint-samples')) {
  if (!/^\d+(?::[1-9]\d*)?$/.test(jointSamples || '')) throw new Error('--joint-samples <first>[:<count>]');
  const [first, count = 1] = jointSamples.split(':').map(Number);
  if (!Number.isSafeInteger(first + count - 1)) throw new Error('--joint-samples index out of range');
  const sampleSeed = arg('sample-seed', '1');
  if (!sampleSeed || sampleSeed.startsWith('--')) throw new Error('--sample-seed needs a value');
  const nodeLimit = Number(arg('node-limit', '512'));
  if (!Number.isSafeInteger(nodeLimit) || nodeLimit < 1) throw new Error('--node-limit needs a positive integer');
  const choiceLimit = choiceVerificationLimit();
  const verification = {
    oracle: process.env.ENCOREABLE_VERIFY_ORACLE === '1',
    choiceLimit,
    ...(choiceLimit === null ? {} : { choiceVersion: CHOICE_VERIFICATION_VERSION }),
  };
  const [shard, shards] = shardOf();
  const previous = outPath && fs.existsSync(outPath) ? readSamples(outPath) : [];
  const marked = previous.filter(sampleLoadedLate);
  if (marked.length) throw new Error(savedLateLoadMessage(marked));
  const active = { auditRevision: SAMPLE_AUDIT_REVISION, ...auditIdentity, verification };
  const auditKey = sampleAuditKey(active);
  const settings = JSON.stringify(sampleVerifierSettings(active));
  const jobs = casesOf(true);
  if (!jobs.length) throw new Error(mimicDirs ? 'no matching mimic cases' : 'no matching benchmark cases');
  const selectedCases = new Set(jobs.map(job => `${job.id} ${job.view}`));
  const sources = new Map();
  for (const row of previous) {
    checkMimicSource(sources, row);
    if (selectedCases.has(`${row.id} ${row.view}`) && row.nodeLimit !== nodeLimit) {
      throw new Error(`${row.id} ${row.view}: sample output requires the original --node-limit (${row.nodeLimit}). Start a new --out file.`);
    }
    if (JSON.stringify(sampleVerifierSettings(row)) !== settings) {
      throw new Error('sample output requires the original oracle parity and choice verifier trial limit. Start a new --out file.');
    }
    if (sampleAuditKey(row) !== auditKey) {
      throw new Error('sample output has a different audit key. Start a new --out file.');
    }
  }
  const savedPool = latestSamples(previous.filter(poolableSample));
  const rows = [];
  if (outPath) fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  sampling: for (const [i, job] of jobs.entries()) {
    let source;
    if (job.id.startsWith('mimic:')) {
      source = loadSource(job.file || path.join(ROOT, MIMIC_DIR, `${job.id.slice('mimic:'.length)}.json`));
      job.mimicSource = sampleMimicSource(source);
      checkMimicSource(sources, job);
    }
    const indices = [];
    for (let offset = 0; offset < count; offset++) {
      const sample = first + offset;
      if ((sample % shards + i % shards) % shards !== shard) continue;
      const saved = resume && savedPool.get(sampleKey({ ...job, sample, sampleSeed }));
      if (saved) rows.push(saved);
      else indices.push(sample);
    }
    if (!indices.length) continue;
    for await (const row of sampleCase(job, indices, sampleSeed, { nodeLimit, verification, source })) {
      if (poolableSample(row) && sampleAuditKey(row) !== auditKey) {
        throw new Error('sample audit identity changed during the run. Start a new --out file.');
      }
      rows.push(row);
      if (outPath) fs.appendFileSync(outPath, JSON.stringify(row) + '\n');
      // Let a setup failure propagate after its marked row has been persisted.
      if (sampleLoadedLate(row) && row.error === undefined) break sampling;
    }
  }
  reportSamples(rows);
} else if (closedSheets) {
  const selection = name => arg(name) ? new Set(arg(name).split(',')) : null;
  const mechanism = ({ divergence }) => {
    const describe = line => {
      const kind = line?.split('|')[1] || 'no line';
      const source = /\|\[from\] ([^|]+)/.exec(line || '')?.[1];
      return source ? `${kind} from ${source.split(': ')[0]}` : kind;
    };
    const { expected, actual } = divergence || {};
    const a = describe(expected), b = describe(actual);
    if (a !== b) return `${a} versus ${b}`;
    if (a === 'move' && expected.split('|')[2] !== actual.split('|')[2]) return 'move order';
    return a;
  };
  for await (const row of closedOracleCases({ only: selection('only'), views: selection('views'), audit })) {
    cases.push(row);
    printChoiceRequests(`${row.id} ${row.view}`, row.choiceVerification);
    printParityVerification([row.parityVerification], `${row.id} ${row.view}`);
    const { soundnessErrors, falsePositives, unresolved, checked, runs, matched, rejected, seconds, inferenceMs } = row;
    console.log(`${row.id} ${row.view}: ${checked} teams, ${runs} runs, ${matched} matches kept, ${rejected} rejected, `
      + `${soundnessErrors.length} soundness failures, ${falsePositives.length} false positives, ${unresolved.length} unresolved, `
      + `${lateLoadReport([row])}, ${seconds.toFixed(2)} s (inference ${(inferenceMs / 1000).toFixed(2)} s)`);
    if (row.outsideUsageCut.length) console.log(`  outside usage cut: ${row.outsideUsageCut.join(', ')} (truth), ${row.outsideUsageLosses.length} matches dropped`);
    if (!row.complete) console.log(`  inference stopped at ${row.stop}`);
    for (const probe of soundnessErrors) console.error(`  SOUNDNESS FAILURE ${JSON.stringify(probe)}`);
    const counts = new Map();
    for (const probe of falsePositives) {
      probe.mechanism = mechanism(probe);
      counts.set(probe.mechanism, (counts.get(probe.mechanism) || 0) + 1);
      if (!outPath) console.log(`  false positive ${JSON.stringify(probe)}`);
    }
    for (const [kind, count] of counts) console.log(`  ${count} ruled out by ${kind}`);
    const reasons = new Map();
    for (const { reason } of unresolved) reasons.set(reason, (reasons.get(reason) || 0) + 1);
    for (const [why, count] of reasons) console.log(`  ${count} unresolved (${why})`);
    if (row.plantedRegression) console.error(`${row.id} ${row.view}: planted team did not match`);
    if (row.plantedRegression || soundnessErrors.length) process.exitCode = 1;
    save();
  }
  if (!cases.length) throw new Error('no matching closed oracle fixture views');
  const total = field => cases.reduce((sum, row) => sum + row[field].length, 0);
  console.log(`Closed oracle total: ${cases.length} fixture views, ${cases.reduce((sum, row) => sum + row.checked, 0)} teams, `
    + `${total('soundnessErrors')} soundness failures, ${total('falsePositives')} false positives, ${total('unresolved')} unresolved, ${lateLoadReport(cases)}`);
  printChoiceVerification(cases.map(row => row.choiceVerification));
} else if (oracle) {
  const only = arg('only');
  if (oracleFuzz) {
    if (audit || verifyPruning || flag('only')) throw new Error('--fuzz takes a battle range in place of fixture selection');
    await runOracleFuzz(arg('fuzz', ''), outPath, resume);
  }
  if (only) for await (const row of fuzzOracleFixtures(new Set(only.split(',')))) {
    cases.push(row);
    printChoiceRequests(row.id, row.choiceVerification);
    printParityVerification([row.parityVerification], row.id);
    const outcome = fuzzOutcome([row]);
    console.log(`${row.id} ${outcome}, ${row.runs} simulator runs, ${lateLoadReport([row])}`);
    printFuzzFindings(row);
    if (row.error) console.error(`${row.id} ERROR ${row.error}`);
    if (row.error || outcome === 'soundness failure') process.exitCode = 1;
    save();
  }
  for await (const row of oracleFuzz || simulatorLoadCount() ? [] : oracleCases({ only: only ? new Set(only.split(',')) : null, audit, verifyPruning })) {
    cases.push(row);
    printChoiceRequests(row.id, row.choiceVerification);
    printParityVerification([row.parityVerification], row.id);
    const count = (oracle, kept) => row.played.filter(p => p.oracle === oracle && p.kept === kept).length;
    const unresolved = row.played.filter(p => p.oracle === 'unresolved').length;
    const missed = count('matched', false);
    console.log(`${row.id}: ${count('matched', true)} matches kept, ${missed} lost, `
      + `${count('excluded', true)} exclusions still kept, ${count('excluded', false)} rejected, `
      + `${unresolved} unresolved, ${lateLoadReport([row])}, inference CPU ${row.inferenceCpuMs} ms`);
    if (row.projection) console.log(`${row.id}: projected defender checked against ${row.projection.checked} legal Attack and Special Attack allocations`);
    for (const exclusion of row.exclusions) {
      console.log(`${row.id}: marginal ${JSON.stringify(exclusion.changes)} checked against ${exclusion.checked} partner allocations, ${exclusion.oracle}`);
      if (exclusion.witness) console.error(`  matching team ${JSON.stringify(exclusion.witness)}`);
    }
    if (row.parity) {
      const { checked, prunedRuns, unprunedRuns } = row.parity;
      console.log(`${row.id}: ${checked} identical verdicts, ${prunedRuns} pruned runs, ${unprunedRuns} unpruned runs`);
      if (row.parity.reasons?.length) {
        const { reasons } = row.parity;
        printParityVerification([{ status: 'incomplete', incomplete: reasons.length, reasons }], `${row.id} without draw pruning`);
      }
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
    if (row.plantedRegression) console.error(`${row.id}: expected the planted team to replay and remain possible`);
    if (row.projectionRegression) console.error(`${row.id}: expected a simulator exclusion that survives with links off`);
    if (row.jointMatchRegression) console.error(`${row.id}: expected both changed spreads to match together`);
    if (row.cutoffRegression) console.error(`${row.id}: expected the link only for a fully verified replay`);
    if (row.excludedPairRegression) console.error(`${row.id}: expected an exclusion proved only by the tested link`);
    if (row.excludedSpreadRegression) console.error(`${row.id}: expected a simulator exclusion to be absent from the inferred spreads`);
    if (!row.complete || row.plantedRegression || missed || row.projectionRegression || row.jointMatchRegression
      || row.cutoffRegression || row.excludedPairRegression || row.excludedSpreadRegression) process.exitCode = 1;
    save();
  }
  if (!oracleFuzz && !cases.length) throw new Error('no matching oracle fixtures');
  printChoiceVerification(cases.map(row => row.choiceVerification));
  const sweeps = cases.map(row => row.audit).filter(Boolean);
  if (sweeps.length) {
    const total = field => sweeps.reduce((sum, sweep) => sum + sweep[field].length, 0);
    const checked = sweeps.reduce((sum, sweep) => sum + sweep.checked, 0);
    console.log(`Audit total: ${sweeps.length} fixtures, ${checked} teams, ${total('falsePositives')} false positives, `
      + `${total('soundnessErrors')} soundness errors, ${total('unresolved')} unresolved, ${lateLoadReport(cases.filter(row => row.audit))}`);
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
