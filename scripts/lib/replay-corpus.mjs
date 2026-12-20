/** Public replay panels. Freeze the search results before fitting anything.
 * Cache pages and small independent gzip members so an interrupted download
 * never needs to modify a previously saved game. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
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
    const pageFile = path.join(dir, 'search', String(before) + '.json');
    let page;
    if (fs.existsSync(pageFile)) page = read(pageFile);
    else {
      const results = await search(format, before);
      if (!Array.isArray(results)) throw new Error(`${format}: search failed at ${before}`);
      page = results.map(({ id, uploadtime, rating, password, private: secret }) =>
        password || secret ? { private: true, uploadtime } : { id, uploadtime, rating: rating ?? null });
      saveOnce(pageFile, JSON.stringify(page));
    }
    requests++;
    if (page.length && page.every(r => r.uploadtime > before)) throw new Error(`${format}: search did not honor before=${before}`);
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

const batchName = offset => String(offset).padStart(8, '0') + '.jsonl.gz';

/** A panel is the ordered public search ids, including those later
 * withdrawn. Keep unavailable downloads in the denominator. One collector
 * serves all formats in turn, with the caller pacing every network request. */
export async function collectPanel({ out, formats, days, until, windows = 4, limit, search, download, log = console.log }) {
  if (![days, windows, limit].every(n => Number.isSafeInteger(n) && n > 0) || windows > 24 ||
    !Number.isInteger(stamp(until)) || day(stamp(until)) !== until || stamp(until) > Date.now() / 1000 ||
    !formats.length || !formats.every(replayFormat) || new Set(formats).size !== formats.length) {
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
