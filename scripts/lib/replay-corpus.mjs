/** Public replay panels. Freeze the search results before fitting anything.
 * Cache pages and small independent gzip members so an interrupted download
 * never needs to modify a previously saved game. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { battleLines } from './protocol.mjs';
import { customRules } from './replay-source.mjs';
import regressions from '../fixtures/replay-regressions.json' with { type: 'json' };
import { replayFormat, replayFormatId } from './formats.mjs';

export const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const seconds = 86400;
const day = time => new Date(time * 1000).toISOString().slice(0, 10);
const stamp = date => Date.parse(date + 'T00:00:00Z') / 1000;
const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

// Publish only complete files, and never replace a file that already exists.
export function saveOnce(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temp, data, { flag: 'wx' });
  try {
    try { fs.linkSync(temp, file); } catch (e) {
      if (e.code !== 'EEXIST' || !fs.readFileSync(file).equals(Buffer.from(data))) throw e;
    }
  } finally { fs.unlinkSync(temp); }
}

export const gzipRows = rows => zlib.gzipSync(rows.map(row => JSON.stringify(row) + '\n').join(''));
export const readRows = file => zlib.gunzipSync(fs.readFileSync(file)).toString().split('\n').filter(Boolean).map(l => JSON.parse(l));

/** Balance dates, and order within a date independently of team, player,
 * result and game length. Ratings, including the unrated, are stratified
 * when splitting the collected logs into the evaluation folds. */
function ordered(candidates) {
  const groups = new Map();
  for (const row of candidates) {
    const key = day(row.uploadtime);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...row, order: hash('replay-panel-v1:' + row.id) });
  }
  const list = [];
  for (const rows of groups.values()) {
    rows.sort((a, b) => a.order.localeCompare(b.order) || byId(a, b));
    rows.forEach((r, rank) => list.push({ ...r, rank }));
  }
  return list.sort((a, b) => a.rank - b.rank || a.order.localeCompare(b.order))
    .map(({ order, rank, ...row }) => row);
}

async function pageAt(dir, format, before, search) {
  const file = path.join(dir, 'search', String(before) + '.json');
  if (fs.existsSync(file)) return read(file);
  const results = await search(format, before);
  if (!Array.isArray(results)) throw new Error(`${format}: search failed at ${before}`);
  const page = results.map(({ id, uploadtime, rating, password, private: secret }) =>
    password || secret ? { private: true, uploadtime } : { id, uploadtime, rating: rating ?? null });
  if (page.length && page.every(r => r.uploadtime > before)) throw new Error(`${format}: search did not honor before=${before}`);
  saveOnce(file, JSON.stringify(page));
  return page;
}

async function index(dir, format, until, days, windows, search) {
  const file = path.join(dir, 'index.json');
  if (fs.existsSync(file)) return read(file);
  const end = stamp(until);
  const start = end - days * seconds;
  const found = new Map();
  let requests = 0, privateRows = 0, duplicates = 0, unknown = 0, oldest = end;
  // Sample regular UTC windows on busy ladders. When a search gives
  // fewer than a window's games, reuse the earlier ones it also returned.
  // Empty pages need not mean the format was inactive on previous days.
  for (let i = 0; i < days * windows; i++) {
    const before = end - Math.floor(i * seconds / windows);
    if (before > oldest) continue;
    const page = await pageAt(dir, format, before, search);
    requests++;
    for (const row of page) {
      if (!Number.isInteger(row.uploadtime)) { unknown++; continue; }
      oldest = Math.min(row.uploadtime, oldest);
      if (row.uploadtime < start || row.uploadtime >= end) continue;
      if (row.private) { privateRows++; continue; }
      if (replayFormatId(row.id) !== format) { unknown++; continue; }
      if (found.has(row.id)) { duplicates++; continue; }
      found.set(row.id, row);
    }
    if (oldest < start) break;
  }
  const data = { format, until, days, windows, requests, privateRows, duplicates, unknown, entries: ordered(found.values()) };
  saveOnce(file, JSON.stringify(data));
  return data;
}

// On sparse ladders walk the search cursor as well. A window may omit
// games even if it overlaps the previous day. Freeze only the new ids,
// after the original index, so extending a sample never changes an offset.
async function supplement(dir, base, search, requested) {
  const file = path.join(dir, 'supplement.json');
  if (fs.existsSync(file)) return read(file);
  if (!requested) return null;
  const { format, until, days } = base;
  const end = stamp(until), start = end - days * seconds;
  const ids = new Set(base.entries.map(row => row.id));
  const added = [];
  let requests = 0, privateRows = 0, unknown = 0;
  const boundaries = [];
  for (let before = end; before > start;) {
    const page = await pageAt(dir, format, before, search);
    requests++;
    if (!page.length) break;
    let oldest = Infinity;
    for (const row of page) {
      if (!Number.isInteger(row.uploadtime)) { unknown++; continue; }
      oldest = Math.min(row.uploadtime, oldest);
      if (row.uploadtime < start || row.uploadtime >= end) continue;
      if (row.private) { privateRows++; continue; }
      if (replayFormatId(row.id) !== format) { unknown++; continue; }
      if (ids.has(row.id)) continue;
      ids.add(row.id);
      added.push(row);
    }
    if (!Number.isFinite(oldest)) throw new Error(`${format}: no upload times at ${before}`);
    // Overlap one second to collect ties. If the entire page is at
    // that boundary the API has no secondary cursor. Record it.
    if (oldest + 1 < before) before = oldest + 1;
    else {
      boundaries.push({ before, oldest, rows: page.length });
      before = Math.min(before - 1, oldest);
    }
  }
  const data = { format, until, days, requests, privateRows, unknown, boundaries, entries: ordered(added) };
  saveOnce(file, JSON.stringify(data));
  return data;
}

const batchName = offset => String(offset).padStart(8, '0') + '.jsonl.gz';

/** A panel is the ordered public search ids, including those later
 * withdrawn. Keep unavailable downloads in the denominator. One collector
 * serves all formats in turn, with the caller pacing every network request. */
export async function collectPanel({ out, formats, days, until, windows = 4, limit, fill = [], search, download, log = console.log }) {
  if (![days, windows, limit].every(n => Number.isSafeInteger(n) && n > 0) || windows > 24 ||
    !Number.isInteger(stamp(until)) || day(stamp(until)) !== until || stamp(until) > Date.now() / 1000 ||
    !formats.length || !formats.every(replayFormat) || !fill.every(f => formats.includes(f)) || new Set(formats).size !== formats.length) {
    throw new Error('expected distinct replay formats, a positive sample, days, 1–24 windows and an exclusive UTC end date');
  }
  const panels = formats.map(format => ({
    dir: path.join(out, `panel-${until}-${days}d-${windows}w`, format), format, offset: 0,
  }));
  let pending;
  do {
    pending = false;
    for (const p of panels) {
      const { dir, format } = p;
      if (!p.index) {
        p.index = await index(dir, format, until, days, windows, search);
        log(`${format}: ${p.index.entries.length} distinct public ids in ${p.index.requests} search pages`);
        const more = await supplement(dir, p.index, search, fill.includes(format));
        if (more) {
          p.index.entries = p.index.entries.concat(more.entries);
          log(`${format}: ${more.entries.length} additional ids in ${more.requests} cursor pages, ${more.boundaries.length} tied boundaries`);
        }
      }
      const entries = p.index.entries;
      const end = Math.min(entries.length, limit);
      const stopAt = p.offset + 128;
      while (p.offset < end && p.offset < stopAt) {
        const name = path.join(dir, batchName(p.offset));
        if (fs.existsSync(name)) {
          const prior = readRows(name);
          if (!prior.length || prior.some((r, i) => r.id !== entries[p.offset + i]?.id)) throw new Error(`misaligned batch ${name}`);
          p.offset += prior.length;
          continue;
        }
        const rows = [];
        for (const row of entries.slice(p.offset, Math.min(end, p.offset + 16))) {
          const game = await download(row.id);
          const unavailable = !game ? 'not found' : !game.log ? 'no log' :
            game.password || game.private ? 'private' : game.id !== row.id || (game.formatid && game.formatid !== format) ? 'identity changed' : null;
          rows.push(unavailable ? { ...row, formatid: format, unavailable } : {
            ...row, formatid: format, format: game.format, players: game.players, log: game.log,
          });
        }
        saveOnce(name, gzipRows(rows));
        p.offset += rows.length;
        log(`${format}: ${p.offset}/${end} indexed downloads, ${rows.filter(r => r.unavailable).length} unavailable in this batch`);
      }
      if (p.offset < end) pending = true;
    }
  } while (pending);
  return panels.map(({ format, offset, index }) => ({ format, offset, available: index.entries.length }));
}

/** Keep the original panel separate forever. An unavailable or edited
 * replay is a failed case, never a replacement drawn from the ladder. */
export async function collectRegressions({ out, from, download, log = console.log }) {
  const games = [];
  for (const { id, sha256 } of regressions) {
    const formatid = replayFormatId(id);
    const file = path.join(out, 'regression', formatid, id + '.json');
    const original = from && path.join(from, formatid, id + '.json');
    const row = fs.existsSync(file) ? read(file) : original && fs.existsSync(original) ? read(original) : await download(id);
    if (!row?.log || row.password || row.private || row.id !== id || hash(row.log) !== sha256) {
      log(`${id}: missing or changed since the original grade`);
      continue;
    }
    if (!fs.existsSync(file)) saveOnce(file, JSON.stringify(row));
    games.push(id);
  }
  log(`${games.length}/${regressions.length} regression logs verified`);
  if (games.length !== regressions.length) throw new Error('incomplete regression panel');
}

// Hold a matchup together across repeated games, best-of sets, side
// changes, nicknames and EV choices. Without Team Preview use the two
// players: the visible subset of a Gen 3 team changes from game to game.
function groupOf(row, lines) {
  const preview = ['p1', 'p2'].map(side => lines.filter(line => line.startsWith(`|poke|${side}|`))
    .map(line => line.split('|')[3].split(',')[0]).sort().join(','));
  const pair = preview.every(Boolean) ? preview : (row.players || []).map(p => p.toLowerCase().replace(/[^a-z0-9]/g, ''));
  return hash('matchup-v1:' + (pair.length === 2 ? pair.sort().join('/') : row.id));
}

export function replayIndex(row) {
  const { id, uploadtime, rating } = row;
  const lines = String(row.log || '').split(/\r?\n/);
  const group = groupOf(row, lines);
  // Assign before solving. Appending another day must never move a
  // development case or one of its rematches into a held-out fold.
  const bucket = parseInt(group.slice(0, 8), 16) % 8;
  const fold = bucket < 4 ? 'dev' : 'abcd'[bucket - 4];
  const turns = Number(lines.findLast(l => l.startsWith('|turn|'))?.slice(6) || 0);
  const sheets = ['p1', 'p2'].filter(p => lines.some(l => l.startsWith(`|showteam|${p}|`))).length;
  const excluded = row.unavailable || (!row.log ? 'no log' : customRules(lines) ? 'custom rules' : !turns ? 'no turn' : null);
  const content = hash(JSON.stringify([row.players, battleLines(lines).filter(line => !line.startsWith('|showteam|'))]));
  return {
    id, group, fold, turns, sheets, content, excluded, sha256: hash(row.log || ''),
    day: uploadtime ? day(uploadtime) : null, rating: rating || null,
    ended: lines.some(l => /^\|(win|tie)(\||$)/.test(l)),
  };
}

export function* corpusRows(root, format, until) {
  if (!replayFormat(format)) throw new Error(`unsupported panel: ${format}`);
  const dir = path.join(root, format);
  for (const name of fs.readdirSync(dir).sort()) {
    if (!/^(?:\d{8}|\d{4}-\d\d-\d\d)\.jsonl\.gz$/.test(name) || (until && name >= until && name[4] === '-')) continue;
    const file = path.resolve(dir, name);
    for (const [index, row] of readRows(file).entries()) {
      if (replayFormatId(row.id) !== format) throw new Error(`${file}: wrong format for ${row.id}`);
      yield { ...replayIndex(row), file, index };
    }
  }
}

export function regressionRows(root, format) {
  return regressions.filter(r => replayFormatId(r.id) === format).map(({ id, sha256, complete }) => {
    const file = path.resolve(root, 'regression', format, id + '.json');
    const row = fs.existsSync(file) ? read(file) : { id, unavailable: 'missing' };
    const meta = replayIndex(row);
    if (meta.sha256 !== sha256 || row.id !== id) meta.excluded = row.unavailable || 'changed';
    return { ...meta, id, sha256, fold: 'regression', file, baseline: complete };
  });
}

// Sample proportionally within upload day and rating bands. Taking
// every row includes the long tail, even broken or unsupported records.
// Return excluded rows too, so both intake and playable counts persist.
export function splitPanel(rows, previous = []) {
  const seen = new Set(previous.map(r => r.content));
  const ids = new Set(previous.map(r => r.id));
  const groups = new Set(previous.map(r => r.group));
  const strata = new Map(), panel = [];
  for (const row of rows) {
    const entry = { ...row };
    if (ids.has(row.id) || seen.has(row.content) && !row.excluded) entry.excluded = 'duplicate';
    ids.add(row.id);
    if (!row.excluded) seen.add(row.content);
    if (groups.has(row.group)) entry.fold = 'dev';
    const band = [entry.fold, entry.day, Math.floor((entry.rating || 0) / 200)].join('/');
    if (!strata.has(band)) strata.set(band, []);
    entry.order = hash('sample-v1:' + entry.id);
    strata.get(band).push(entry);
    panel.push(entry);
  }
  for (const group of strata.values()) {
    group.sort((a, b) => a.order.localeCompare(b.order)).forEach((row, i) => {
      // Randomise the first fraction, especially in small strata.
      row.rank = (i + parseInt(hash('band:' + row.id).slice(0, 8), 16) / 2 ** 32) / group.length;
    });
  }
  return panel.sort((a, b) => a.rank - b.rank || a.order.localeCompare(b.order))
    .map(({ rank, order, ...entry }) => entry);
}
