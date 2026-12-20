/**
 * Grade closed replays with no imported answers for the hidden sides.
 *
 * node scripts/lib/check-replays.mjs --units --dir <panel> --regressions <root>
 *   --format gen9championsbssregmd --fold dev --count 1000 > bss.units
 * node scripts/lib/check-replays.mjs --units --kind regression --regressions <root>
 * node scripts/lib/check-replays.mjs --units --kind mimic --format gen9championsvgc2026regmdbo3
 *   --dir <daily-corpus> --until 2026-12-19 --stage <dir> --views 0,1,2
 * --kind planted or fuzz uses --count independent seeds per format and fold
 * (no --dir needed), up to 12 decisions, or 60 for every fifth seed.
 * --audit 2 also tests two legal changes per hidden field in planted games.
 * Run units with audit.sh, then --report <background-run-dir> [--compare <prior-run-dir>].
 * One --case from the units file also runs alone, with an optional --trace.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { REPLAY_FORMATS, expandedFormat, replayFormat } from './formats.mjs';
import { corpusRows, gzipRows, hash, readRows, regressionRows, saveOnce, splitPanel } from './replay-corpus.mjs';

const opts = Object.fromEntries('dir regressions format kind fold count views until stage case report compare timeout only first audit'.split(' ').map(k => [k, { type: 'string' }]));
const { values: flags } = parseArgs({ options: {
  ...opts, units: { type: 'boolean' }, trace: { type: 'boolean' }, failures: { type: 'boolean' },
} });
const encode = spec => Buffer.from(JSON.stringify(spec)).toString('base64url');
const decode = arg => JSON.parse(Buffer.from(arg, 'base64url'));
const countBy = (rows, field) => Object.fromEntries(Object.entries(Object.groupBy(rows, r => r[field])).map(([k, v]) => [k, v.length]));

// Daily files can contain thousands of battles. Stage selected logs once
// in smaller batches so a worker only reads its own small part of the day.
function compact(rows, dir) {
  const sources = Object.groupBy(rows.filter(r => !r.span), r => r.file);
  for (const [file, entries] of Object.entries(sources)) {
    const data = readRows(file);
    for (let n = 0; n < entries.length; n += 16) {
      const batch = entries.slice(n, n + 16);
      const packed = gzipRows(batch.map(r => data[r.index]));
      const dest = path.resolve(dir, hash(packed) + '.jsonl.gz');
      saveOnce(dest, packed);
      batch.forEach((r, i) => Object.assign(r, { file: dest, index: i }));
    }
  }
}

function select(format, kind) {
  if (['planted', 'fuzz'].includes(kind)) {
    const first = Number(flags.first || 1);
    const count = Number(flags.count || 100);
    const folds = (flags.fold || 'dev').split(',');
    if (!Number.isSafeInteger(first) || first < 1 || !folds.every(f => ['dev', 'a', 'b', 'c', 'd'].includes(f))) {
      throw new Error('invalid seed range or fold');
    }
    return folds.flatMap(fold => Array.from({ length: count }, (_, i) => ({
      id: [kind, format, fold, first + i].join(':'), fold, cap: (first + i) % 5 ? 12 : 60,
    })));
  }
  const fixed = expandedFormat(format) ? regressionRows(flags.regressions, format) : [];
  if (kind === 'regression') return fixed;
  if (fixed.some(r => r.excluded)) throw new Error('verify the original panel before drawing holdouts');
  const panel = splitPanel(corpusRows(flags.dir, format, flags.until), fixed);
  const folds = new Set((flags.fold || 'dev').split(','));
  if (![...folds].every(f => ['dev', 'a', 'b', 'c', 'd'].includes(f))) throw new Error('invalid fold');
  // Grade the recorded channel with both sheets hidden even when the
  // published link contains teams. Only VGC mimic generation needs them.
  const eligible = panel.filter(r => folds.has(r.fold) && (expandedFormat(format) ||
    kind !== 'mimic' || r.sheets === 2));
  console.error(JSON.stringify({
    format, kind, intake: panel.length, folds: countBy(panel, 'fold'), sheets: countBy(panel, 'sheets'),
    excluded: countBy(panel.filter(r => r.excluded), 'excluded'), selected: eligible.length,
  }));
  return eligible;
}

function units() {
  const kind = flags.kind || 'public';
  const formats = flags.format?.split(',') || Object.keys(REPLAY_FORMATS);
  const synthetic = ['planted', 'fuzz'].includes(kind);
  const knownTruth = synthetic || kind === 'mimic';
  const views = (flags.views || (knownTruth ? '1,2,0' : '0')).split(',').map(Number);
  const count = Number(flags.count || 1e9), timeout = Number(flags.timeout || 1800);
  if (!['regression', 'public', 'mimic', 'planted', 'fuzz'].includes(kind) || !formats.every(replayFormat) ||
    ![timeout, count].every(n => Number.isSafeInteger(n) && n > 0) || new Set(views).size !== views.length ||
    !views.every(n => n === 0 || knownTruth && [1, 2].includes(n))) throw new Error('invalid replay selection');
  const audit = Number(flags.audit || 0);
  if (!Number.isSafeInteger(audit) || audit < 0 || (audit && !knownTruth)) throw new Error('invalid alternative audit');
  const only = flags.only && new Set(flags.only.split(','));
  for (const format of formats) {
    if (!synthetic && expandedFormat(format) && !flags.regressions) throw new Error('supply the verified --regressions root');
    if (kind === 'regression' && !expandedFormat(format)) {
      throw new Error(`no ${kind} inputs for ${format}`);
    }
    const selected = select(format, kind).filter(r => !only || only.has(r.id)).slice(0, synthetic ? undefined : count);
    if (flags.stage && !synthetic && kind !== 'regression') compact(selected, flags.stage);
    for (const { content, ...entry } of selected) for (const channel of views) {
      const spec = { ...entry, kind, format, channel, audit };
      console.log(`timeout -k 15 ${timeout} node scripts/lib/check-replays.mjs --case ${encode(spec)}`);
    }
  }
}

function interval(hits, n) {
  if (!n) return null;
  const z = 1.96, p = hits / n, d = 1 + z * z / n;
  const centre = (p + z * z / (2 * n)) / d;
  const margin = z / d * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [p, centre - margin, centre + margin].map(x => +x.toFixed(5));
}

const caseKey = r => [r.format, r.kind, r.fold, r.channel, r.id].join('/');

function readAudit(dir) {
  const spec = JSON.parse(fs.readFileSync(path.join(dir, 'spec.json')));
  const log = path.join(dir, 'records.jsonl');
  const units = (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  const results = new Map(units.map(r => [r.unit, r]));
  if (!spec.cases.length || results.size !== units.length || units.some(r => spec.cases[r.unit - 1]?.unit !== r.unit)) {
    throw new Error('empty panel, duplicate or unrequested case');
  }
  const rows = spec.cases.map(({ command, unit }) => {
    const entry = decode(/ --case ([\w-]+)$/.exec(command)[1]);
    const record = results.get(unit);
    if (!record) return { ...entry, result: 'MISSING' };
    if (record.error || record.records?.length !== 1) return { ...entry, result: 'CRASH', error: record.error || 'no record' };
    const [row] = record.records;
    for (const field of ['format', 'id', 'kind', 'channel', 'sha256', 'fold', 'audit', 'excluded']) {
      if (row[field] !== entry[field]) throw new Error(`unit ${unit} changed ${field}`);
    }
    return row;
  });
  if (new Set(rows.map(caseKey)).size !== rows.length) throw new Error('duplicate case');
  return { rows, commit: spec.commit };
}

function report(dir) {
  const { rows, commit } = readAudit(dir);
  const old = flags.compare && readAudit(flags.compare);
  const prior = old && new Map(old.rows.map(r => [caseKey(r), r]));
  if (old) {
    if (prior.size !== rows.length) throw new Error('different panel size');
    for (const row of rows) {
      const was = prior.get(caseKey(row));
      if (!was || ['sha256', 'simulator', 'battle', 'audit', 'excluded', 'cap'].some(k =>
        row[k] !== was[k] && (row[k] != null && was[k] != null || !['CRASH', 'MISSING'].includes(row.result) &&
          !['CRASH', 'MISSING'].includes(was.result)))) throw new Error(`comparison changed the case ${caseKey(row)}`);
    }
  }
  const groups = Object.groupBy(rows, r => [r.format, r.kind, r.fold, r.channel].join('/'));
  for (const [key, cases] of Object.entries(groups)) {
    const played = cases.filter(r => r.result !== 'EXCLUDED');
    const inCut = played.filter(r => !r.outside?.length);
    const losses = prior && played.filter(r => prior.get(caseKey(r)).result === 'PASS' && r.result !== 'PASS');
    const gained = prior && played.filter(r => prior.get(caseKey(r)).result !== 'PASS' && r.result === 'PASS');
    const turns = played.map(r => r.turns).filter(Number.isInteger).sort((a, b) => a - b);
    const events = played.map(r => r.events).filter(Number.isInteger).sort((a, b) => a - b);
    const quantiles = list => [0.5, 0.9, 0.99, 1].map(q => list[Math.ceil(q * list.length) - 1] ?? null);
    const complete = played.filter(r => r.complete).length;
    const pass = played.filter(r => r.result === 'PASS').length;
    const total = field => played.reduce((sum, r) => sum + (r.stats?.[field] ?? r[field] ?? 0), 0);
    const n = played.length, seen = total('seen');
    const mean = (field, d = seen) => d ? +(total(field) / d).toFixed(4) : null;
    const alternative = played.flatMap(r => Object.values(r.alternatives?.byField || {}));
    const alt = field => alternative.reduce((sum, r) => sum + r[field], 0);
    console.log(JSON.stringify({
      commit, key, intake: cases.length, n, complete, pass,
      result: countBy(cases, 'result'), excluded: countBy(cases.filter(r => r.excluded), 'excluded'),
      outside: played.filter(r => r.outside?.length).length, removedOutside: played.filter(r => r.removedOutside?.length).length,
      previousLosses: cases.filter(r => r.baseline && r.result !== 'PASS').length,
      linesMatched: played.filter(r => r.match).length, reducedVgc: played.filter(r => r.reduced).length,
      naturalEnd: played.filter(r => r.ended).length, eligibleAlternatives: played.filter(r => r.alternatives).length,
      tried: alt('tested'), rejected: alt('rejected'), same: alt('same'), unresolved: alt('unresolved'),
      falseExclusions: played.reduce((n, r) => n + (r.alternatives?.bad?.length || 0), 0),
      ...(prior && { previous: old.commit, losses: losses.map(r => r.id), gains: gained.map(r => r.id) }),
      eventQuantiles: quantiles(events), turnQuantiles: quantiles(turns),
      inCut: inCut.length, inCutPass: inCut.filter(r => r.result === 'PASS').length,
      graded: played.filter(r => r.stats).length, slots: played.reduce((x, r) => x + (r.stats?.slots || 0), 0),
      wilson95: interval(pass, n), seen, narrowed: mean('narrower'), spreadBits: mean('bits'),
      exact: mean('exact', 6 * seen), bounded: mean('bounded', 6 * seen), natureFixed: mean('natureFixed'),
      itemFixed: mean('itemFixed'), abilityFixed: mean('abilityFixed'), moves: mean('movesRead'),
      broken: total('broken'), events: total('events'), seconds: +total('seconds').toFixed(2),
    }));
  }
  if (flags.failures) for (const row of rows) if (row.result !== 'PASS') console.log(JSON.stringify(row));
  if (rows.some(r => r.result !== 'PASS' && (r.kind === 'regression' || r.result !== 'EXCLUDED'))) process.exitCode = 1;
}

if (flags.units) units();
else if (flags.case) {
  const { gradeReplay } = await import('./replay-grade.mjs');
  const row = await gradeReplay(decode(flags.case), flags.trace);
  if (process.env.ENCOREABLE_OUT) fs.appendFileSync(process.env.ENCOREABLE_OUT, JSON.stringify(row) + '\n');
  else {
    console.log(JSON.stringify(row));
    if (row.result !== 'PASS') process.exitCode = 1;
  }
} else if (flags.report) report(flags.report);
else throw new Error('choose --units, --case or --report');
