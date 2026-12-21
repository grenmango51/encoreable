/** Public replay panels. Freeze the search results before fitting anything.
 * Cache pages and small independent gzip members so an interrupted download
 * never needs to modify a previously saved game. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { setImmediate } from 'node:timers/promises';
import { battleLines } from './protocol.mjs';
import { battleDateOf, customRules } from './replay-source.mjs';
import regressions from '../fixtures/replay-regressions.json' with { type: 'json' };
import { REPLAY_FORMATS, replayFormat, replayFormatId } from './formats.mjs';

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

export const gzipRows = (rows, options) => zlib.gzipSync(rows.map(row => JSON.stringify(row) + '\n').join(''), options);
export function readRows(file, span) {
  let bytes;
  if (span) {
    const [offset, length] = span;
    const fd = fs.openSync(file, 'r');
    try {
      bytes = Buffer.alloc(length);
      for (let at = 0; at < length;) {
        const n = fs.readSync(fd, bytes, at, length - at, offset + at);
        if (!n) throw new Error(`truncated replay member in ${file}`);
        at += n;
      }
    } finally { fs.closeSync(fd); }
  } else bytes = fs.readFileSync(file);
  return zlib.gunzipSync(bytes).toString().split('\n').filter(Boolean).map(l => JSON.parse(l));
}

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
    day: uploadtime ? day(uploadtime) : null, battleDay: battleDateOf(lines)?.slice(0, 10) ?? null, rating: rating || null,
    ended: lines.some(l => /^\|(win|tie)(\||$)/.test(l)),
  };
}

export function* corpusRows(root, format, until, blockCount = Infinity) {
  if (!replayFormat(format)) throw new Error(`unsupported panel: ${format}`);
  const dir = path.join(root, format);
  const blocks = bundles(dir);
  const withheld = withheldIds(dir, format);
  if (blocks.length) {
    const seen = new Set();
    const missing = new Map();
    for (const { members, file, block } of historyBlocks(root, format)) {
      if (block >= blockCount) break;
      for (const { span, ids } of members) {
        if (!ids.length) continue;
        const rows = readRows(file, span);
        if (rows.length !== ids.length) throw new Error(`${file}: invalid member length`);
        for (const [index, row] of rows.entries()) {
          if (ids[index] !== row.id || !publicId(row.id, format)) throw new Error(`${file}: unexpected ${row.id}`);
          if (seen.has(row.id) || until && row.uploadtime >= stamp(until)) continue;
          const current = withheld.has(row.id) ? { id: row.id, unavailable: 'withheld' } : row;
          const entry = { ...replayIndex(current), file, span, index };
          if (current.unavailable) {
            missing.set(row.id, entry);
          } else {
            seen.add(row.id);
            missing.delete(row.id);
            yield entry;
          }
        }
      }
    }
    yield* missing.values();
    return;
  }
  for (const name of fs.readdirSync(dir).sort()) {
    if (!/^(?:\d{8}|\d{4}-\d\d-\d\d)\.jsonl\.gz$/.test(name) || (until && name >= until && name[4] === '-')) continue;
    const file = path.resolve(dir, name);
    for (const [index, row] of readRows(file).entries()) {
      if (replayFormatId(row.id) !== format) throw new Error(`${file}: wrong format for ${row.id}`);
      yield { ...replayIndex(withheld.has(row.id) ? { id: row.id, unavailable: 'withheld' } : row), file, index };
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

// The public API returns at most 51 uploads, strictly before a timestamp.
// "page" and "before" cannot be combined. Ask again from one second past
// the last timestamp to collect the whole boundary, including the oldest
// game's peers. Only a *full* page in one second can leave a blind spot.
export const historyFormats = [...Object.keys(REPLAY_FORMATS), 'gen9championsvgc2026regmd', 'gen9championsvgc2026regmdbo3'];
const pageSize = 51;
const blockPages = 32;
const publicId = (id, format) => typeof id === 'string' && !/-[a-z0-9]+pw$/i.test(id) && replayFormatId(id) === format;
const timestamp = value => new Date(value * 1000).toISOString();
const bundles = dir => fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => /^\d{8}\.bundle$/.test(name)).sort() : [];

// An archive can predate an owner making a replay private. Keep immutable
// members and offsets intact, but stop offering that id to any worker,
// including one that received a command before the change.
export function withheldIds(dir, format) {
  const file = path.join(dir, 'withheld.txt');
  let contents;
  try { contents = fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return new Set(); throw error; }
  const ids = new Set(contents.split(/\r?\n/).filter(Boolean));
  for (const id of ids) if (!publicId(id, format)) throw new Error(`${file}: invalid withheld id`);
  return ids;
}

// Each atomically published directory holds many independently readable
// gzip members. A single worker reads only its page, a restart reads only
// the manifests, and a long history doesn't use an inode per replay.
export function* historyBlocks(root, format) {
  const dir = path.resolve(root, format);
  for (const [i, name] of bundles(dir).entries()) {
    const file = path.join(dir, name, 'games.jsonl.gz');
    const [header, ...members] = readRows(path.join(dir, name, 'index.jsonl.gz'));
    if (header.format !== format || header.block !== i || header.bytes !== fs.statSync(file).size) {
      throw new Error(`inconsistent replay history block ${file}`);
    }
    yield { ...header, members, file };
  }
}

function remember(state, member) {
  for (const id of member.ids) state.ids.add(id);
  for (const [id, problem] of member.unavailable) state.missing.set(id, problem);
  if (member.recovered) for (const id of member.recovered) state.missing.delete(id);
}

function commitBlock(state, pages, header) {
  if (!pages.length && !header.imported?.length) return;
  const { dir, format } = state;
  const block = state.blocks;
  const tmp = fs.mkdtempSync(path.join(dir, '.writing-'));
  const members = [], data = [];
  let bytes = 0;
  for (const { games, ...search } of pages) {
    const packed = gzipRows(games, { level: 2 });
    members.push({
      ...search, span: [bytes, packed.length], ids: games.map(r => r.id),
      unavailable: games.filter(r => r.unavailable).map(r => [r.id, r.unavailable]),
    });
    bytes += packed.length;
    data.push(packed);
  }
  fs.writeFileSync(path.join(tmp, 'games.jsonl.gz'), Buffer.concat(data));
  fs.writeFileSync(path.join(tmp, 'index.jsonl.gz'), gzipRows([{ format, block, bytes, ...header }, ...members]));
  fs.renameSync(tmp, path.join(dir, String(block).padStart(8, '0') + '.bundle'));
  state.blocks++;
  for (const member of members) remember(state, member);
}

function openHistory(root, format) {
  const dir = path.resolve(root, format);
  fs.mkdirSync(dir, { recursive: true });
  const state = {
    format, dir, blocks: 0, ids: new Set(), missing: new Map(), windows: new Map(), withheld: withheldIds(dir, format),
    oldest: Infinity, newest: 0, pages: 0, privateRows: 0, unknown: 0, ties: [], cached: new Map(), scanned: new Map(),
  };
  for (const { members, window, source, imported } of historyBlocks(root, format)) {
    state.blocks++;
    for (const member of members) {
      remember(state, member);
      if (member.before) trackPage(state, member);
    }
    if (window) state.windows.set(window.end, window);
    if (imported) for (const [file, version] of imported) state.scanned.set(path.join(source, file), version);
  }
  for (const id of state.withheld) if (state.ids.has(id)) state.missing.set(id, 'withheld');
  return state;
}

function trackPage(state, page) {
  state.pages++;
  state.privateRows += page.privateRows;
  state.unknown += page.unknown;
  if (page.oldest != null) state.oldest = Math.min(state.oldest, page.oldest);
  if (page.newest != null) state.newest = Math.max(state.newest, page.newest);
  if (page.tie) state.ties.push(page.oldest);
}

function progress(s) {
  return {
    format: s.format, unique: s.ids.size, downloaded: s.ids.size - s.missing.size, unavailable: s.missing.size,
    withheld: [...s.withheld].filter(id => s.ids.has(id)).length,
    olderCachedIdsPending: s.cached.size, blocks: s.blocks, pages: s.pages, privateRows: s.privateRows,
    unknown: s.unknown, saturatedSeconds: s.ties, oldest: isFinite(s.oldest) ? timestamp(s.oldest) : null,
    newest: s.newest ? timestamp(s.newest) : null, windows: [...s.windows.values()],
  };
}

export function historyStatus(root, format) {
  if (!historyFormats.includes(format) || !fs.existsSync(path.resolve(root, format))) throw new Error(`no history for ${format}`);
  // Cached leads are counted by the collector when its input roots
  // are open, not by inspecting the published bundles in isolation.
  const { olderCachedIdsPending, ...status } = progress(openHistory(root, format));
  return status;
}

function publicGame(format, entry, row) {
  const { id, uploadtime, rating } = entry;
  const unavailable = !row ? 'not found' : !row.log ? 'no log' : row.password || row.private ? 'private' :
    row.id !== id || row.formatid && row.formatid !== format ? 'identity changed' : null;
  if (unavailable) return { id, uploadtime, rating, formatid: format, unavailable };
  return {
    id, formatid: format, format: row.format, players: row.players, log: row.log,
    uploadtime: row.uploadtime ?? uploadtime, rating: row.rating ?? rating ?? null,
  };
}

// Read the existing daily Aalto corpus, earlier sample panels, and
// directories of saved replay JSON without writing any of them. A public
// id only seen in a search cache is still a lead if it has since vanished.
async function importHistory(state, sources, end, refresh, signal) {
  const { format, ids, missing, cached, scanned, withheld } = state;
  const offer = row => {
    if (!row || row.password || row.private || !publicId(row.id, format) || withheld.has(row.id) || row.uploadtime >= end) return;
    if (!ids.has(row.id)) cached.set(row.id, {
      id: row.id, uploadtime: row.uploadtime, rating: row.rating ?? null,
    });
  };
  for (const source of sources) {
    const dir = path.resolve(fs.existsSync(path.join(source, format)) ? path.join(source, format) : source);
    const changed = fs.statSync(dir).mtimeMs;
    if (refresh && scanned.get(dir) === changed) continue;
    const pages = [];
    const imported = [];
    let page = [];
    const seen = new Set();
    const flush = () => {
      commitBlock(state, pages.splice(0), { source: dir, imported: imported.splice(0) });
      for (const id of seen) cached.delete(id);
      seen.clear();
    };
    const publish = () => {
      if (page.length) pages.push({ games: page, recovered: page.filter(r => missing.has(r.id)).map(r => r.id) });
      page = [];
      if (pages.length === blockPages * 4) flush();
    };
    function take(row) {
      if (!publicId(row.id, format) || row.password || row.private || withheld.has(row.id) || row.uploadtime >= end ||
        seen.has(row.id) || ids.has(row.id) && !missing.has(row.id)) return;
      const game = publicGame(format, row, row);
      if (game.unavailable) { offer(row); return; }
      page.push(game);
      seen.add(row.id);
      if (page.length === pageSize) publish();
    }
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      if (/^(?:\d{8}|\d{4}-\d\d-\d\d)\.jsonl\.gz$/.test(name)) {
        const { ino, size, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true });
        const version = `${ino}:${size}:${mtimeNs}:${ctimeNs}`;
        if (scanned.get(file) === version) continue;
        // A restart can skip a whole source file only once every public
        // log it could supply is durable. A cached id with no log still
        // needs to be offered again, as does a row past today's cutoff.
        // Publish the marker with (or after) its last page, never before.
        let complete = true;
        for (const row of readRows(file)) {
          take(row);
          if (publicId(row.id, format) && !row.password && !row.private && !seen.has(row.id) &&
            (!ids.has(row.id) || missing.has(row.id))) complete = false;
        }
        if (complete) imported.push([name, version]);
        scanned.set(file, version);
        // Large archives arrive while a collector is live. Give its
        // lock heartbeat and shutdown handlers a turn between files.
        await setImmediate();
        signal?.throwIfAborted();
      } else if (refresh) continue;
      else if (name.endsWith('.json') && publicId(name.slice(0, -5), format)) {
        take(read(file));
      } else if (name === 'ids.txt') {
        for (const id of fs.readFileSync(file, 'utf8').split(/\r?\n/)) offer({ id });
      } else if (name === 'search') {
        for (const f of fs.readdirSync(file)) if (/^\d+\.json$/.test(f)) {
          for (const row of read(path.join(file, f))) offer(row);
        }
      }
    }
    publish();
    flush();
    scanned.set(dir, changed);
  }
}

async function getGames(format, candidates, batch, download) {
  if (!candidates.length) return [];
  const ids = new Set(candidates.map(r => r.id));
  const results = await batch([...ids]);
  if (!Array.isArray(results) || results.some(r => !ids.has(r.id)) ||
    new Set(results.map(r => r.id)).size !== results.length) throw new Error(`${format}: invalid batch response`);
  const games = new Map(results.map(r => [r.id, r]));
  // Only ids already in a public search or saved public index reach
  // this point. A batch can omit a row. Check its individual endpoint
  // once before counting it as unavailable.
  if (download) for (const id of ids) {
    if (!games.has(id)) games.set(id, await download(id));
  }
  return candidates.map(r => publicGame(format, r, games.get(r.id)));
}

async function advance(state, window, search, batch, download) {
  const { format, ids, cached } = state;
  const pages = [];
  const pending = new Set();
  try {
    while (pages.length < blockPages && window.before) {
      const { before, start } = window;
      const results = await search(format, before);
      if (!Array.isArray(results) || results.length > pageSize) throw new Error(`${format}: invalid search at ${before}`);
      const page = { before, size: results.length, privateRows: 0, unknown: 0, duplicates: 0 };
      const entries = [];
      for (const r of results) {
        if (!Number.isSafeInteger(r.uploadtime) || r.uploadtime <= 0 || r.uploadtime >= before) {
          throw new Error(`${format}: invalid cursor at ${before}`);
        }
        page.oldest = Math.min(page.oldest ?? Infinity, r.uploadtime);
        page.newest = Math.max(page.newest ?? 0, r.uploadtime);
        if (r.private || r.password || /-[a-z0-9]+pw$/i.test(r.id) || state.withheld.has(r.id)) { page.privateRows++; continue; }
        if (!publicId(r.id, format)) { page.unknown++; continue; }
        if (ids.has(r.id) || pending.has(r.id)) { page.duplicates++; continue; }
        pending.add(r.id);
        entries.push({ id: r.id, uploadtime: r.uploadtime, rating: r.rating ?? null });
      }
      page.games = await getGames(format, entries, batch, download);
      if (!results.length || page.oldest < start) {
        window.reason = results.length ? 'overlap' : 'empty';
        window.before = null;
      } else if (page.oldest + 1 < before) {
        window.before = page.oldest + 1;
      } else {
        page.tie = results.length === pageSize;
        window.before = page.oldest;
      }
      for (const r of entries) cached.delete(r.id);
      pages.push(page);
      trackPage(state, page);
    }
  } finally { commitBlock(state, pages, { window }); }
}

// A later cutoff first closes the gap to the last cutoff. The interrupted
// older walk then continues from exactly its last committed cursor. Never
// stop just because a whole page was already in the corpus.
export async function collectHistory({ out, formats = historyFormats, until, sources = [], search, batch, download, signal, log = console.log }) {
  const end = Date.parse(until?.length === 10 ? until + 'T00:00:00Z' : until) / 1000;
  if (!Number.isSafeInteger(end) || end <= 0 || end > Date.now() / 1000 || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\dZ)?$/.test(until) ||
    !formats.length || !formats.every(f => historyFormats.includes(f)) || new Set(formats).size !== formats.length) {
    throw new Error('expected distinct history formats and an exclusive UTC cutoff (YYYY-MM-DD or YYYY-MM-DDTHH:mm:ssZ)');
  }
  const states = formats.map(f => openHistory(out, f));
  for (const state of states) {
    const last = Math.max(0, ...state.windows.keys());
    if (end < last) throw new Error(`${state.format}: latest cutoff is ${timestamp(last)}`);
    if (end > last) state.windows.set(end, { end, start: last, before: end });
    await importHistory(state, sources, end, false, signal);
    log(JSON.stringify(progress(state)));
  }
  let pending;
  do {
    pending = false;
    for (const state of states) {
      // Public archive shards can arrive while a long walk is active.
      // Rescan only newly published compressed files between blocks.
      const previous = state.blocks;
      await importHistory(state, sources, end, true, signal);
      if (state.blocks !== previous) log(JSON.stringify(progress(state)));
      const { format, cached, windows } = state;
      const window = [...windows.values()].reverse().find(w => w.before);
      if (window) {
        await advance(state, window, search, batch, download);
        log(JSON.stringify(progress(state)));
      } else if (cached.size) {
        const pages = [];
        try {
          while (pages.length < blockPages && cached.size) {
            const entries = [];
            for (const row of cached.values()) {
              entries.push(row);
              if (entries.length === pageSize) break;
            }
            const games = await getGames(format, entries, batch, download);
            pages.push({ games, recovered: games.filter(r => !r.unavailable && state.missing.has(r.id)).map(r => r.id) });
            for (const r of entries) cached.delete(r.id);
          }
        } finally { commitBlock(state, pages, { source: 'cached search' }); }
        log(JSON.stringify(progress(state)));
      }
      if (cached.size || [...windows.values()].some(w => w.before)) pending = true;
    }
  } while (pending);
  return states.map(progress);
}
