/** Many replay grades per queue command. Each case still runs in a fresh
 * process with its own deadline. A score preempting an audit can interrupt
 * either a case or the publication of a batch. Only completed cases from
 * the same commit, in the exact requested order, can be resumed. */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { gzipRows, hash, readRows, saveOnce } from './replay-corpus.mjs';

export const encode = spec => Buffer.from(JSON.stringify(spec)).toString('base64url');
export const decode = arg => JSON.parse(Buffer.from(arg, 'base64url'));
const script = 'scripts/lib/check-replays.mjs';
const identity = spec => hash(JSON.stringify(spec));
const keyOf = ({ id, channel, sha256 }) => `${id}/${channel}/${sha256}`;

export function* packCases(specs, { stage, pack, timeout }) {
  // Stage all units of one immutable history block in a single file.
  // A worker reads only its own independently compressed member.
  if (!specs.length) return;
  const source = specs[0].file;
  if (specs.some(s => s.file !== source)) throw new Error('mixed history blocks');
  const data = [], units = [];
  let offset = 0;
  for (let i = 0; i < specs.length; i += pack) {
    const cases = specs.slice(i, i + pack);
    const bytes = gzipRows(cases);
    data.push(bytes);
    units.push({ source, span: [offset, bytes.length], digest: identity(cases), timeout });
    offset += bytes.length;
  }
  const bytes = Buffer.concat(data);
  const manifest = path.resolve(stage, hash(bytes) + '.jsonl.gz');
  saveOnce(manifest, bytes);
  for (const unit of units) yield `node ${script} --batch ${encode({ ...unit, manifest })}`;
}

function membership(unit) {
  const cases = readRows(unit.manifest, unit.span);
  if (!cases.length || identity(cases) !== unit.digest || cases.some(s => s.file !== unit.source)) {
    throw new Error('changed history batch');
  }
  return cases;
}

function checked(entry, row) {
  for (const field of ['format', 'id', 'kind', 'channel', 'sha256', 'fold', 'audit', 'excluded']) {
    if (row[field] !== entry[field]) throw new Error(`${entry.id} changed ${field}`);
  }
  if (!row.result || row.result === 'MISSING') throw new Error(`invalid result for ${entry.id}`);
  return row;
}

const missing = entry => ({ ...entry, result: 'MISSING' });
const crash = (entry, error) => ({ ...entry, result: 'CRASH', error: error || 'no record' });
const checkpoint = (unit, commit) => path.join(path.dirname(unit.manifest), commit.slice(0, 12), identity(unit) + '.progress');

function progress(unit, commit, cases) {
  let rows;
  try { rows = readRows(checkpoint(unit, commit)); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  if (rows.length > cases.length) throw new Error('too many saved results');
  return rows.map((row, i) => checked(cases[i], row));
}

function runOne(entry, timeout) {
  // Keep the child in the audit's process group. Its result has to pass
  // the same identity checks as a single --case in the queue.
  const child = spawnSync(process.execPath, [script, '--case', encode(entry)], {
    encoding: 'utf8', env: { ...process.env, ENCOREABLE_OUT: '' }, maxBuffer: 8 << 20,
    timeout: timeout * 1000, killSignal: 'SIGKILL',
  });
  if (!child.error && [0, 1].includes(child.status)) {
    let row;
    try { row = JSON.parse(child.stdout.trim().split('\n').at(-1)); }
    catch { return crash(entry, child.stderr.slice(-500) || 'missing grade'); }
    if (child.status === Number(row.result !== 'PASS')) return checked(entry, row);
  }
  const why = child.error?.code === 'ETIMEDOUT' ? `timeout after ${timeout}s` :
    child.error?.message || child.signal || `exit ${child.status}`;
  return crash(entry, `${why} ${child.stderr?.slice(-500) || ''}`.trim());
}

export function runBatch(unit) {
  const cases = membership(unit);
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim().slice(0, 12);
  const file = checkpoint(unit, commit);
  const rows = progress(unit, commit, cases);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let i = rows.length; i < cases.length; i++) {
    rows.push(runOne(cases[i], unit.timeout));
    const temp = file + '.' + randomUUID();
    try {
      fs.writeFileSync(temp, gzipRows(rows, { level: 1 }), { flag: 'wx' });
      fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, { force: true }); }
  }
  if (process.env.ENCOREABLE_OUT) {
    const record = { key: identity(unit), commit, data: gzipRows(rows).toString('base64') };
    fs.appendFileSync(process.env.ENCOREABLE_OUT, JSON.stringify(record) + '\n');
  } else {
    for (const row of rows) console.log(JSON.stringify(row));
    if (rows.some(row => row.result !== 'PASS')) process.exitCode = 1;
  }
  // The permanent copy belongs to the queue. A preemption in the small
  // interval before acknowledgement costs a retry, never a false pass.
  fs.rmSync(file, { force: true });
}

function unpack(unit, commit, record) {
  const entries = membership(unit);
  if (!record || record.error || record.records?.length !== 1) {
    const saved = progress(unit, commit, entries);
    return [...saved, ...entries.slice(saved.length).map(e => record ? crash(e, record.error) : missing(e))];
  }
  const [batch] = record.records;
  if (batch.key !== identity(unit) || batch.commit !== commit.slice(0, 12)) throw new Error('wrong history batch');
  const rows = zlib.gunzipSync(Buffer.from(batch.data, 'base64')).toString().trim().split('\n');
  if (rows.length !== entries.length) throw new Error('incomplete history batch');
  return entries.map((entry, i) => checked(entry, JSON.parse(rows[i])));
}

export function unitRows(command, commit, record) {
  const match = / --(batch|case) ([\w-]+)$/.exec(command);
  if (!match) throw new Error(`not a replay grade: ${command.slice(0, 80)}`);
  const entry = decode(match[2]);
  if (match[1] === 'batch') return unpack(entry, commit, record);
  if (!record) return [missing(entry)];
  if (record.error || record.records?.length !== 1) return [crash(entry, record.error)];
  return [checked(entry, record.records[0])];
}

export const caseKey = r => [r.format, r.kind, r.fold, r.channel, r.id].join('/');

export function readAudit(dir, spec = JSON.parse(fs.readFileSync(path.join(dir, 'spec.json')))) {
  const log = path.join(dir, 'records.jsonl');
  let saved = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  if (!fs.existsSync(path.join(dir, 'done'))) saved = saved.slice(0, saved.lastIndexOf('\n') + 1);
  const units = saved.trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  const results = new Map(units.map(r => [r.unit, r]));
  if (!spec.cases.length || results.size !== units.length || units.some(r => spec.cases[r.unit - 1]?.unit !== r.unit)) {
    throw new Error('empty panel, duplicate or unrequested case');
  }
  const rows = spec.cases.flatMap(({ command, unit }) => unitRows(command, spec.commit, results.get(unit)));
  if (new Set(rows.map(caseKey)).size !== rows.length) throw new Error('duplicate case');
  return { rows, commit: spec.commit };
}

// An audit can eventually contain several GB of compressed results. Index
// the byte offsets once, skipping an incomplete last write. Hold unpacked
// results only for the history block currently being counted.
async function indexLog(dir, cases, done) {
  const file = path.join(dir, 'records.jsonl');
  const size = fs.existsSync(file) && fs.statSync(file).size;
  const index = new Map();
  if (!size) return index;
  let offset = 0;
  const input = fs.createReadStream(file, { end: size - 1 });
  for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
    const length = Buffer.byteLength(line);
    if (!done && offset + length >= size) break;
    const { unit } = JSON.parse(line);
    if (cases[unit - 1]?.unit !== unit || index.has(unit)) throw new Error('duplicate or unknown grade unit');
    index.set(unit, { file, offset, length });
    offset += length + 1;
  }
  return index;
}

function readRecord({ file, offset, length }) {
  const bytes = Buffer.alloc(length);
  const fd = fs.openSync(file, 'r');
  try {
    for (let at = 0; at < length;) {
      const n = fs.readSync(fd, bytes, at, length - at, offset + at);
      if (!n) throw new Error('truncated grade output');
      at += n;
    }
  } finally { fs.closeSync(fd); }
  return JSON.parse(bytes);
}

export async function historyGrades(runs, { revision, formats, kind, audit, views }) {
  const legacy = new Map(), blocks = new Map();
  function add(map, row, { active, commit, order }) {
    if (!(row.kind === kind || kind === 'public' && row.kind === 'regression') || (row.audit || 0) !== audit ||
      !formats.includes(row.format) || !views.includes(row.channel) || row.excluded) return;
    if (row.result === 'MISSING' && !active) return;
    const key = keyOf(row);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ order, commit, row });
  }
  for (const [order, dir] of runs.entries()) {
    const spec = JSON.parse(fs.readFileSync(path.join(dir, 'spec.json')));
    const { commit, cases } = spec;
    if (revision && !commit.startsWith(revision) && !revision.startsWith(commit)) continue;
    const done = fs.existsSync(path.join(dir, 'done'));
    const run = { order, commit, active: !done && !fs.existsSync(path.join(dir, 'cancel')) };
    if (!cases.some(c => c.command.includes(' --batch '))) {
      for (const row of readAudit(dir, spec).rows) add(legacy, row, run);
      continue;
    }
    const index = await indexLog(dir, cases, done);
    for (const [i, { command, unit }] of cases.entries()) {
      const match = / --batch ([\w-]+)$/.exec(command);
      if (unit !== i + 1 || !match) throw new Error(`unexpected batch command in ${dir}`);
      const batch = decode(match[1]);
      if (!blocks.has(batch.source)) blocks.set(batch.source, []);
      blocks.get(batch.source).push({ batch, run, record: index.get(unit) });
    }
  }

  let source, current;
  return spec => {
    if (source !== spec.file) {
      source = spec.file;
      current = new Map();
      for (const { batch, run, record } of blocks.get(source) || []) {
        const rows = unpack(batch, run.commit, record && readRecord(record));
        for (const row of rows) add(current, row, run);
      }
    }
    const key = keyOf(spec);
    const matches = [...legacy.get(key) || [], ...current.get(key) || []];
    if (!matches.length) return {};
    let grade, waiting = false, previous;
    for (const { row, commit, order } of matches.sort((a, b) => a.order - b.order)) {
      if (order === previous) throw new Error(`duplicate grade for ${key}`);
      previous = order;
      if (row.result === 'MISSING') { waiting = true; continue; }
      grade = {
        commit, result: row.result, complete: !!row.complete, events: row.events,
        graded: !!row.stats && row.result !== 'CRASH', cpu: row.cpu, seconds: row.seconds,
        rebuildEvents: row.rebuildEvents,
        turns: row.turns, opening: row.opening, error: row.error?.slice(0, 400), diff: row.diff,
        ...(row.conflict && { conflict: row.conflict }),
        removed: row.removed?.length || row.misread?.length || row.invalid?.length ||
          row.alternatives?.bad?.length || row.witnessAlternatives?.bad?.length || 0,
        broken: row.broken || 0, prior: (grade?.prior || 0) + Number(!!grade),
        lost: !!grade && (grade.lost || grade.result === 'PASS') && row.result !== 'PASS',
      };
    }
    return { grade, waiting };
  };
}
