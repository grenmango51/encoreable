/** A blind public replay pass over every history block, on the audit queue.
 * node scripts/lib/replay-screen.mjs --dir <history> --regressions <root> --units > search.units
 * Same again with --runs @paths to skip finished and queued work. Omit
 * --units to report. --failures prints individual development cases only.
 * A fresh witness confirms a branch, never the soundness of any ranges.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { parseArgs } from 'node:util';
import { expandedFormat } from './formats.mjs';
import { gzipRows, hash, historyBlocks, historyFormats, historyStatus, readRows, regressionRows, replayIndex, withheldIds } from './replay-corpus.mjs';

const strings = 'dir regressions unit format runs trials timeout commit'.split(' ');
const { values: flags } = parseArgs({ options: {
  ...Object.fromEntries(strings.map(k => [k, { type: 'string' }])),
  units: { type: 'boolean' }, failures: { type: 'boolean' }, retry: { type: 'boolean' },
} });
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const decode = value => JSON.parse(Buffer.from(value, 'base64url'));
const membersPerUnit = 4;
const identity = spec => hash(JSON.stringify(spec));
const increment = (obj, key, n = 1) => { obj[key] = (obj[key] || 0) + n; };
const simulator = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url))).dependencies['pokemon-showdown'].split('#').at(-1);

function membership(members, withheld) {
  // A later block may recover an unavailable id. Only that block tests it.
  const ids = members.flatMap(m => m.ids.filter(id => !withheld.has(id) && !m.unavailable.some(([x]) => x === id)));
  return { games: ids.length, ids: hash(JSON.stringify(ids)) };
}

async function worker(spec) {
  const { screenGame } = await import('./replay-grade.mjs');
  const { format, file, first, trials } = spec;
  const withheld = withheldIds(path.dirname(path.dirname(file)), format);
  const [header, ...all] = readRows(path.join(path.dirname(file), 'index.jsonl.gz'));
  const members = all.slice(first, first + membersPerUnit);
  if (header.format !== format || header.bytes !== fs.statSync(file).size || membership(members, withheld).ids !== spec.ids) {
    throw new Error('history member changed');
  }
  const fixed = expandedFormat(format) ? regressionRows(spec.regressions, format) : [];
  if (fixed.some(r => r.excluded)) throw new Error('missing or changed regression logs');
  const development = new Set(fixed.map(row => row.group));
  const results = [];
  for (const { span, ids, unavailable } of members) {
    const rows = readRows(file, span);
    if (rows.length !== ids.length) throw new Error('wrong member length');
    for (const [index, row] of rows.entries()) {
      if (row.id !== ids[index] || !!row.unavailable !== unavailable.some(([id]) => id === row.id) ||
        row.formatid !== format) throw new Error('changed history entry');
      if (row.unavailable || withheld.has(row.id)) continue;
      const { id, sha256, turns, fold, group, excluded, sheets, day, battleDay, ended } = replayIndex(row);
      const base = { id, sha256, turns, fold: development.has(group) ? 'dev' : fold, sheets, day, battleDay, ended };
      const outcome = excluded ? { result: 'EXCLUDED', excluded } : await screenGame(row, format, trials);
      results.push({ ...base, ...outcome });
    }
  }
  if (results.length !== spec.games) throw new Error('wrong number of public results');
  if (process.env.ENCOREABLE_OUT) {
    const bundle = { key: identity(spec), simulator, data: gzipRows(results).toString('base64') };
    fs.appendFileSync(process.env.ENCOREABLE_OUT, JSON.stringify(bundle) + '\n');
  } else {
    for (const row of results) console.log(JSON.stringify(row));
    if (results.some(r => !['WITNESS', 'EXCLUDED'].includes(r.result))) process.exitCode = 1;
  }
}

// Keep only the address of each result in memory. Several million grades
// need neither one queue command per game nor a several-GB report heap.
async function reconcile(todo, runs) {
  for (const dir of runs) {
    const { cases, commit } = JSON.parse(fs.readFileSync(path.join(dir, 'spec.json')));
    if (flags.commit && !commit.startsWith(flags.commit) && !flags.commit.startsWith(commit)) continue;
    const completed = fs.existsSync(path.join(dir, 'done'));
    const active = !completed && !fs.existsSync(path.join(dir, 'cancel'));
    const specs = cases.map(({ command, unit }, i) => {
      const match = / scripts\/lib\/replay-screen\.mjs --unit ([\w-]+)$/.exec(command);
      if (!match || unit !== i + 1) throw new Error(`unexpected screen unit in ${dir}`);
      return todo.get(identity(decode(match[1])));
    });
    if (!specs.some(Boolean)) continue;
    const file = path.join(dir, 'records.jsonl');
    const seen = new Set();
    if (fs.existsSync(file)) {
      const size = fs.statSync(file).size;
      let offset = 0;
      if (size) for await (const line of readline.createInterface({
        input: fs.createReadStream(file, { end: size - 1 }), crlfDelay: Infinity,
      })) {
        const length = Buffer.byteLength(line);
        if (offset + length >= size && !completed) break; // an unpublished tail
        const { unit } = JSON.parse(line);
        if (!cases[unit - 1] || seen.has(unit)) throw new Error('duplicate or unknown screen unit');
        seen.add(unit);
        const job = specs[unit - 1];
        if (job) Object.assign(job, { file, offset, length, commit });
        offset += length + 1;
      }
    }
    if (active) specs.forEach((job, i) => { if (job && !seen.has(i + 1)) job.waiting = true; });
  }
}

function readResult(job, key, fd) {
  const bytes = Buffer.alloc(job.length);
  for (let at = 0; at < bytes.length;) {
    const n = fs.readSync(fd, bytes, at, bytes.length - at, job.offset + at);
    if (!n) throw new Error('truncated queue output');
    at += n;
  }
  const { records, error } = JSON.parse(bytes);
  if (error || records?.length !== 1) return null;
  const data = records[0];
  if (data.key !== key || !data.simulator) throw new Error('wrong screen result');
  const rows = zlib.gunzipSync(Buffer.from(data.data, 'base64')).toString().trim().split('\n').map(l => JSON.parse(l));
  if (rows.length !== job.spec.games || hash(JSON.stringify(rows.map(r => r.id))) !== job.spec.ids) {
    throw new Error('incomplete or changed screen result');
  }
  return { rows, pin: data.simulator };
}

async function main() {
  const formats = flags.format ? flags.format.split(',') : historyFormats;
  const trials = Number(flags.trials || 1), timeout = Number(flags.timeout || 1800);
  if (!flags.dir || !formats.every(f => historyFormats.includes(f)) || new Set(formats).size !== formats.length ||
    formats.some(expandedFormat) && !flags.regressions || ![trials, timeout].every(n => Number.isSafeInteger(n) && n > 0) ||
    flags.commit && !/^[0-9a-f]{7,40}$/.test(flags.commit)) throw new Error('invalid history selection');
  const runs = !flags.runs ? [] : flags.runs.startsWith('@') ?
    fs.readFileSync(flags.runs.slice(1), 'utf8').trim().split(/\r?\n/).filter(Boolean) : flags.runs.split(',');
  const todo = new Map(), summaries = new Map();
  for (const format of formats) {
    const status = historyStatus(flags.dir, format);
    const withheld = withheldIds(path.join(flags.dir, format), format);
    const summary = {
      ...status, trials, queued: 0, pending: 0, failedUnits: 0, failedGames: 0, screened: 0, excluded: {}, result: {},
      witnesses: 0, attempted: 0, byFold: {}, byMonth: {}, commits: {}, pins: {}, events: 0, ms: 0,
    };
    summaries.set(format, summary);
    let publicRows = 0;
    for (const { block, members, file } of historyBlocks(flags.dir, format)) {
      if (block >= status.blocks) break;
      for (let first = 0; first < members.length; first += membersPerUnit) {
        const part = membership(members.slice(first, first + membersPerUnit), withheld);
        if (!part.games) continue;
        publicRows += part.games;
        const spec = { format, file, first, ...part, trials,
          ...(expandedFormat(format) && { regressions: path.resolve(flags.regressions) }) };
        todo.set(identity(spec), { spec, summary });
      }
    }
    if (publicRows !== status.downloaded) throw new Error(`${format}: screen membership disagrees with public history`);
  }
  await reconcile(todo, runs);
  const files = new Map();
  try {
    for (const [key, job] of todo) {
      const { spec, summary } = job;
      if (job.file) {
        if (!files.has(job.file)) files.set(job.file, fs.openSync(job.file, 'r'));
        const result = readResult(job, key, files.get(job.file));
        if (result) {
          increment(summary.commits, job.commit, spec.games);
          increment(summary.pins, result.pin, spec.games);
          for (const row of result.rows) {
            summary.screened++;
            increment(summary.result, row.result);
            increment(summary.byFold[row.fold] ||= {}, row.result);
            increment(summary.byMonth[row.battleDay?.slice(0, 7) || 'unknown'] ||= {}, row.result);
            if (row.result === 'EXCLUDED') { increment(summary.excluded, row.excluded); continue; }
            summary.attempted++;
            summary.events += row.events || 0;
            summary.ms += row.ms || 0;
            if (row.result === 'WITNESS') summary.witnesses++;
            else if (!flags.units && flags.failures && row.fold === 'dev') console.log(JSON.stringify({
              ...row, commit: job.commit, file: spec.file, first: spec.first,
            }));
          }
          continue;
        }
        summary.failedUnits++;
        summary.failedGames += spec.games;
      }
      summary.pending += spec.games;
      if (job.waiting) summary.queued += spec.games;
      else if (flags.units && (!job.file || flags.retry)) console.log(
        `timeout -k 15 ${timeout} node scripts/lib/replay-screen.mjs --unit ${encode(spec)}`);
    }
  } finally { for (const fd of files.values()) fs.closeSync(fd); }
  for (const summary of summaries.values()) {
    if (summary.screened + summary.pending !== summary.downloaded) throw new Error('incomplete history count');
    (flags.units ? console.error : console.log)(JSON.stringify(summary));
    if (!flags.units && (summary.pending || summary.witnesses !== summary.attempted || summary.unavailable ||
      !summary.windows.length || summary.windows.some(w => w.before) || summary.unknown || summary.saturatedSeconds.length)) {
      process.exitCode = 1;
    }
  }
}

if (flags.unit) await worker(decode(flags.unit));
else await main();
