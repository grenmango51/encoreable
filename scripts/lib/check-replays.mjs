/**
 * Grade closed replays with no imported answers for the hidden sides.
 *
 * node scripts/lib/check-replays.mjs --units --dir <panel> --regressions <root>
 *   --format gen9championsbssregmd --fold dev --count 1000 > bss.units
 * node scripts/lib/check-replays.mjs --units --kind regression --regressions <root>
 * node scripts/lib/check-replays.mjs --units --kind recorded --format gen9championsvgc2026regmd
 * node scripts/lib/check-replays.mjs --units --kind mimic --format gen9championsvgc2026regmdbo3
 *   --dir <daily-corpus> --until 2026-12-19 --stage <dir> --views 0,1,2
 * --kind planted or fuzz uses --count independent seeds per format and fold
 * (no --dir needed), up to 12 decisions, or 60 for every fifth seed.
 * --audit 2 also tests two legal changes per hidden field in planted games.
 * --coverage --dir <history> --regressions <root> [--runs @paths]
 *   Account for all published ids. --units adds pending commands on stdout.
 *   --runs takes audit directories oldest first, comma-separated or one per
 *   line in @paths. --commit <sha> limits credited results to that revision.
 * Run units with audit.sh, then --report <background-run-dir> [--compare <prior-run-dir>].
 * One --case from the units file also runs alone, with an optional --trace.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { REPLAY_FORMATS, expandedFormat, replayFormat } from './formats.mjs';
import { corpusRows, gzipRows, hash, historyFormats, historyStatus, readRows, regressionRows, saveOnce, splitPanel } from './replay-corpus.mjs';

const opts = Object.fromEntries('dir regressions format kind fold count views until stage case report compare timeout only first audit runs commit'.split(' ').map(k => [k, { type: 'string' }]));
const { values: flags } = parseArgs({ options: {
  ...opts, units: { type: 'boolean' }, trace: { type: 'boolean' }, failures: { type: 'boolean' }, coverage: { type: 'boolean' },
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
  if (kind === 'recorded') {
    // Keep recordings separate from public ids, even when a server was
    // restarted and issued a room number twice. Bind the commands to the file.
    return fs.globSync('recordings/local/**/*.log.json').sort().flatMap(file => {
      const raw = fs.readFileSync(file, 'utf8');
      const { inputLog } = JSON.parse(raw);
      const start = (Array.isArray(inputLog) ? inputLog : inputLog.split('\n')).find(l => l.startsWith('>start '));
      if (JSON.parse(start.slice(7)).formatid !== format) return [];
      return [{ id: file.split(path.sep).join('/'), file, sha256: hash(raw), fold: 'recorded' }];
    });
  }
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
  const knownTruth = synthetic || kind === 'mimic' || kind === 'recorded';
  const views = (flags.views || (knownTruth ? '1,2,0' : '0')).split(',').map(Number);
  const count = Number(flags.count || 1e9), timeout = Number(flags.timeout || 1800);
  if (!['regression', 'public', 'mimic', 'planted', 'fuzz', 'recorded'].includes(kind) || !formats.every(replayFormat) ||
    ![timeout, count].every(n => Number.isSafeInteger(n) && n > 0) || new Set(views).size !== views.length ||
    !views.every(n => n === 0 || knownTruth && [1, 2].includes(n))) throw new Error('invalid replay selection');
  const audit = Number(flags.audit || 0);
  if (!Number.isSafeInteger(audit) || audit < 0 || (audit && !knownTruth)) throw new Error('invalid alternative audit');
  const only = flags.only && new Set(flags.only.split(','));
  for (const format of formats) {
    if (!synthetic && kind !== 'recorded' && expandedFormat(format) && !flags.regressions) throw new Error('supply the verified --regressions root');
    if (kind === 'regression' && !expandedFormat(format)) {
      throw new Error(`no ${kind} inputs for ${format}`);
    }
    const selected = select(format, kind).filter(r => !only || only.has(r.id)).slice(0, synthetic ? undefined : count);
    if (flags.stage && ['public', 'mimic'].includes(kind)) compact(selected, flags.stage);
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
  let saved = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  if (!fs.existsSync(path.join(dir, 'done'))) saved = saved.slice(0, saved.lastIndexOf('\n') + 1);
  const units = saved.trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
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

if (flags.coverage) coverage();
else if (flags.units) units();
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

// A queue may be interrupted or still running. Credit exactly the latest
// completed grade of this log in the supplied runs, including crashes and
// regressions. Never call a pending command a failure or a success.
function coverage() {
  const formats = flags.format ? flags.format.split(',') : historyFormats;
  const kind = flags.kind || 'public';
  const views = (flags.views || (kind === 'public' ? '0' : '1,2,0')).split(',').map(Number);
  const folds = (flags.fold || 'dev,a,b,c,d').split(',');
  const timeout = Number(flags.timeout || 1800), audit = Number(flags.audit || 0);
  if (!['public', 'mimic'].includes(kind) || !formats.every(f => historyFormats.includes(f)) ||
    !views.every(v => v === 0 || kind === 'mimic' && [1, 2].includes(v)) ||
    !folds.every(f => ['dev', 'a', 'b', 'c', 'd'].includes(f)) ||
    [formats, views, folds].some(a => new Set(a).size !== a.length) ||
    !Number.isSafeInteger(timeout) || timeout <= 0 || !Number.isSafeInteger(audit) || audit < 0 ||
    audit && kind !== 'mimic' || flags.count || flags.only || flags.stage || flags.until || flags.first ||
    flags.commit && !/^[0-9a-f]{7,40}$/.test(flags.commit)) throw new Error('invalid history selection');
  const runs = !flags.runs ? [] : flags.runs.startsWith('@') ?
    fs.readFileSync(flags.runs.slice(1), 'utf8').trim().split(/\r?\n/).filter(Boolean) : flags.runs.split(',');
  const keyOf = ({ id, channel, sha256 }) => `${id}/${channel}/${sha256}`;
  const grades = new Map(), waiting = new Set();
  for (const dir of runs) {
    const { rows, commit } = readAudit(dir);
    if (flags.commit && !commit.startsWith(flags.commit) && !flags.commit.startsWith(commit)) continue;
    const active = !['done', 'cancel'].some(name => fs.existsSync(path.join(dir, name)));
    for (const row of rows) {
      if (!(row.kind === kind || kind === 'public' && row.kind === 'regression') || (row.audit || 0) !== audit ||
        !formats.includes(row.format) || !views.includes(row.channel) || row.excluded) continue;
      const key = keyOf(row);
      if (row.result === 'MISSING') {
        if (active) waiting.add(key);
        continue;
      }
      const prior = grades.get(key);
      grades.set(key, {
        commit, result: row.result, complete: !!row.complete, events: row.events,
        turns: row.turns, opening: row.opening, error: row.error?.slice(0, 400), diff: row.diff,
        removed: row.removed?.length || row.misread?.length || row.invalid?.length || 0,
        broken: row.broken || 0, prior: (prior?.prior || 0) + Number(!!prior),
        lost: !!prior && (prior.lost || prior.result === 'PASS') && row.result !== 'PASS',
      });
    }
  }
  const increment = (obj, key, n = 1) => { obj[key] = (obj[key] || 0) + n; };
  const emit = summary => (flags.units ? console.error : console.log)(JSON.stringify(summary));
  for (const format of formats) {
    const status = historyStatus(flags.dir, format);
    const fixed = expandedFormat(format) ? regressionRows(flags.regressions, format) : [];
    if (fixed.some(r => r.excluded)) throw new Error('missing or changed regression logs');
    const groups = new Set(fixed.map(r => r.group));
    const baseline = new Map(fixed.map(r => [r.id, r]));
    const channels = new Map(views.map(channel => [channel, {
      channel, pending: 0, queued: 0, graded: 0, complete: 0, full: 0, partial: 0, result: {},
      earlierGrades: 0, lost: 0, commits: {}, broken: 0, removed: 0, events: 0, byMonth: {},
    }]));
    const summary = { ...status, kind, selected: 0, eligible: 0, excluded: {}, folds: {}, sheets: {}, byMonth: {},
      beforeChampionsPatch: 0, noBattleDate: 0, duplicateContents: 0, channels: [...channels.values()] };
    const seen = new Set();
    let intake = 0;
    for (const { content, ...entry } of corpusRows(flags.dir, format, null, status.blocks)) {
      intake++;
      if (groups.has(entry.group)) entry.fold = 'dev';
      if (!folds.includes(entry.fold)) continue;
      summary.selected++;
      const month = entry.battleDay?.slice(0, 7) || 'unknown';
      increment(summary.byMonth, month);
      increment(summary.folds, entry.fold);
      increment(summary.sheets, entry.sheets);
      if (!entry.battleDay) summary.noBattleDate++;
      else if (format.includes('champions') && entry.battleDay < '2026-12-02') summary.beforeChampionsPatch++;
      const exclude = entry.excluded || (!expandedFormat(format) && kind === 'mimic' && entry.sheets !== 2 && 'missing sheets');
      if (exclude) { increment(summary.excluded, exclude); continue; }
      // Identical battles on distinct URLs count separately for coverage.
      // Keep them visible and in the same fold for comparisons.
      if (seen.has(content)) summary.duplicateContents++;
      seen.add(content);
      summary.eligible++;
      for (const [channel, totals] of channels) {
        const original = kind === 'public' && baseline.get(entry.id);
        const info = original && original.sha256 === entry.sha256 ? {
          ...entry, kind: 'regression', fold: 'regression', baseline: original.baseline,
        } : { ...entry, kind };
        const spec = { ...info, format, channel, audit };
        const key = keyOf(spec);
        const grade = grades.get(key);
        const result = grade?.result || (waiting.has(key) ? 'QUEUED' : 'PENDING');
        increment(totals.result, result);
        increment(totals.byMonth[month] ||= {}, result);
        if (!grade) {
          totals.pending++;
          if (waiting.has(key)) totals.queued++;
          else if (flags.units) console.log(`timeout -k 15 ${timeout} node scripts/lib/check-replays.mjs --case ${encode(spec)}`);
          continue;
        }
        totals.graded++;
        totals.complete += Number(grade.complete);
        totals.full += Number(result === 'PASS');
        totals.partial += Number(!grade.complete && result !== 'CRASH');
        totals.earlierGrades += grade.prior;
        totals.lost += Number(grade.lost);
        totals.removed += Number(!!grade.removed);
        totals.broken += grade.broken;
        totals.events += grade.events || 0;
        increment(totals.commits, grade.commit);
        if (flags.failures && result !== 'PASS') emit({ id: entry.id, channel, ...grade });
      }
    }
    if (intake !== status.unique) throw new Error(`${format}: history changed during the scan, retry`);
    emit(summary);
    if (!flags.units && (status.windows.some(w => w.before) || !status.windows.length || status.unknown ||
      status.saturatedSeconds.length || status.unavailable ||
      summary.channels.some(c => c.full !== summary.eligible))) process.exitCode = 1;
  }
}
