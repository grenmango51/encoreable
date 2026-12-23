/**
 * Public data for the benchmark: Reg M-D and Reg M-C replays from Showdown's replay server,
 * and the spreads people run from Smogon's usage stats.
 *
 *   npm run crawl                                 the last 2 days of every ladder we read (Reg M-D and M-C, Bo1 and Bo3, first), into .cache/crawl/
 *   npm run crawl -- --days 30 --out <dir>        reach back 30 days
 *   npm run crawl -- --history --until <UTC> --out <dir> [--from dir1,dir2,...] [--formats ids]
 *       Walk all available history, including Reg M-D and Bo3. Reuse earlier panels,
 *       daily stores or saved JSON. Repeat to resume or set a newer cutoff to catch up.
 *   npm run crawl -- --regressions --out <dir> [--from <dir>]   verify the original replay panel
 *   npm run crawl -- --sample 5000 --until 2026-12-20 --days 35 --windows 4 --out <dir>
 *       freeze a replay panel for each additional ladder, before a UTC date.
 *       Repeat the same command to resume, raise the sample to extend it.
 *       --fill-gaps <ids> also walks the cursor for these comma-separated ladders.
 *   npm run crawl -- --usage 2026-09              rewrite scripts/fixtures/usage-spreads.json from that month's stats
 *   npm run crawl -- --usage-formats 2026-11 --formats gen9championsbssregmc  refresh replay search guesses
 *   npm run crawl -- --usage-equipment 2026-10,2026-11  update the closed-sheet equipment snapshots
 *   npm run crawl -- --pick 100 --day 2026-10-30  copy 100 Bo3 games of that day into recordings/showdown/others-open/
 *   npm run crawl -- --pick 500 --day 2026-10-12 --to <dir>  copy them into <dir> instead, for a sweep (npm run score -- --mimic-dir)
 *   npm run crawl -- --pick 100000 --day 2026-10-12 --to <dir> --all-games --skip <dir2>   every game of the day
 *                                                 with both open sheets, but none already in <dir2>
 *   npm run crawl -- --pick 100000 --day 2026-10-12 --to <dir> --all-games --format gen9championsvgc2026regmd   the Bo1 ones
 *
 * Flags: --out <dir> --formats <id>[,<id>...] --days <n> --delay <ms> --usage <YYYY-MM> --usage-equipment <YYYY-MM>[,<YYYY-MM>...]
 *        --pick <n> --day <YYYY-MM-DD> --to <dir> --format <id> --all-games --skip <dir>[,<dir>...]
 *
 * Replays are kept as one gzipped JSON line each, in a bundle per format and
 * per day of upload (`<out>/<format>/<YYYY-MM-DD>.jsonl.gz`), appended to as
 * they come; `ids.txt` beside them lists every replay already fetched, so a
 * crawl fetches only what is new. Each crawl also asks the live server which
 * Showdown commit it runs (`/version`) and adds it to `<out>/versions.jsonl`
 * when it changed: a replay was played on the version live when it was
 * uploaded. One crawl at a time holds the store (`<out>/.lock`).
 *
 * A picked game is a game 1 of a Bo3 (so no two share a set) with both open
 * team sheets, teams the format accepts and a mimic battle that plays; games
 * are taken in an order fixed by their ids, so the same day gives the same
 * pick. The command prints the benchmark ids to add to
 * `scripts/fixtures/benchmark.js`. `--all-games` keeps what that leaves out
 * for a sweep - games 2 and 3, games of a team seen already, games shorter
 * than three turns - and any format's games (`--format`, Bo3 by default).
 */

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { createRequire } from 'module';

import { MIMIC_DIR, USAGE_FILE, mimicRecipe, playMimic } from './lib/mimic.mjs';
import { REPLAY_FORMATS } from './lib/formats.mjs';
import { collectHistory, collectPanel, collectRegressions } from './lib/replay-corpus.mjs';
import { EQUIPMENT_USAGE_FILE, FORMAT_USAGE_FILE, broughtSpecies, equipmentUsage } from './lib/inference/usage.mjs';
import { loadSource } from './lib/replay-source.mjs';

const require = createRequire(import.meta.url);
const { Dex } = require('pokemon-showdown');

const ROOT = process.cwd();
const SEARCH = 'https://replay.pokemonshowdown.com/search.json';
const REPLAY = 'https://replay.pokemonshowdown.com';
const LIVE = 'wss://sim3.psim.us/showdown/websocket';
const STATS = 'https://www.smogon.com/stats';
const FORMATS = [
  'gen9championsvgc2026regmdbo3', 'gen9championsvgc2026regmd',
  'gen9championsvgc2026regmcbo3', 'gen9championsvgc2026regmc',
];
const USAGE_FORMAT = 'gen9championsvgc2026regmcbo3';
const USAGE_FORMATS = [...FORMATS, 'gen9championsvgc2026regmbbo3', 'gen9championsvgc2026regmb',
  'gen9championsvgc2026regmabo3', 'gen9championsvgc2026regma'];
const PICK_FORMAT = 'gen9championsvgc2026regmdbo3';
// Per species, the spreads kept: the most run first, until they cover this
// share of the species' teams, at most `USAGE_MAX` of them.
const USAGE_COVER = 0.9;
const USAGE_MAX = 50;

function flag(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** A URL's JSON, retried with a growing wait on a refusal or a server error; null on a 404. */
async function getJson(url, batch = false, beforeRequest) {
  for (let attempt = 1; ; attempt++) {
    if (beforeRequest) await beforeRequest();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(45000),
        headers: { 'user-agent': 'replay-crawl' } });
      if (res.status === 404) return null;
      if (res.ok) {
        // The public batch action uses Showdown's JSON dispatch prefix.
        if (batch) return JSON.parse((await res.text()).replace(/^\]/, ''));
        return await res.json();
      }
      if (res.status === 429) {
        const delay = res.headers.get('retry-after');
        const wait = Number(delay) * 1000 || Date.parse(delay) - Date.now();
        if (wait > 0) await sleep(wait);
      }
      if (attempt >= 6 || (res.status < 500 && res.status !== 429)) throw new Error(`${url}: HTTP ${res.status}`);
    } catch (err) {
      if (attempt >= 6) throw err;
    }
    await sleep(5000 * attempt);
  }
}

/** The commit the live server runs, from `/version`, or null if it does not answer. */
function liveVersion() {
  return new Promise((resolve) => {
    let ws;
    const done = (v) => { clearTimeout(timer); try { ws?.close(); } catch { /* closed */ } resolve(v); };
    const timer = setTimeout(() => done(null), 20000);
    try {
      ws = new WebSocket(LIVE);
    } catch {
      done(null);
      return;
    }
    ws.onmessage = (e) => {
      const s = String(e.data);
      if (s.includes('|challstr|')) ws.send('|/version');
      const m = /Server version: <b>([^<(]*)\(commit <a href="[^"]*\/commits\/([0-9a-f]+)"/.exec(s);
      if (m) done({ version: m[1].trim(), commit: m[2] });
    };
    ws.onerror = () => done(null);
  });
}

const dayOf = t => new Date(t * 1000).toISOString().slice(0, 10);

/** Every line of a bundle, its gzip members one after another. */
function readBundle(file) {
  if (!fs.existsSync(file)) return [];
  return zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}

// ------------------------------------------------------------------ crawl

/**
 * Hold the store for one crawl: two crawls appending to one bundle on a shared
 * disk can interleave. The holder touches its lock every minute; one untouched
 * for ten is a crawl that died, as when the queue stops it for someone sitting
 * down at its machine. Release only the lock we still own.
 */
function lock(out, stop) {
  const at = path.join(out, '.lock');
  try {
    fs.mkdirSync(at);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    const age = Date.now() - fs.statSync(at).mtimeMs;
    if (age < 600e3) return null;
    fs.rmSync(at, { recursive: true, force: true });
    fs.mkdirSync(at);
  }
  const file = path.join(at, 'owner'), owner = `${os.hostname()} ${process.pid} ${new Date().toISOString()}\n`;
  fs.writeFileSync(file, owner);
  const mine = () => fs.existsSync(file) && fs.readFileSync(file, 'utf8') === owner;
  const heartbeat = setInterval(() => {
    if (!mine()) throw new Error('lost crawl lock ' + at);
    const now = new Date();
    fs.utimesSync(at, now, now);
  }, 60000).unref();
  const release = () => {
    clearInterval(heartbeat);
    if (mine()) fs.rmSync(at, { recursive: true, force: true });
  };
  process.on('exit', release);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {
    if (!stop || stop.signal.aborted) process.exit(1);
    stop.abort(new Error(`interrupted by ${signal} after the last complete page`));
  });
  return release;
}

async function crawl({ out, formats, days, delay }) {
  fs.mkdirSync(out, { recursive: true });
  // The crawl the queue starts again finds its own old lock: it waits until that is stale.
  for (let told = false; !lock(out); told = true) {
    if (!told) console.log(`another crawl holds ${path.join(out, '.lock')}: waiting for its end`);
    await sleep(15e3);
  }
  const live = await liveVersion();
  const versions = path.join(out, 'versions.jsonl');
  const known = fs.existsSync(versions) ? fs.readFileSync(versions, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  if (live && known.at(-1)?.commit !== live.commit) {
    fs.appendFileSync(versions, `${JSON.stringify({ at: new Date().toISOString(), ...live })}\n`);
  }
  console.log(`live server: ${live ? `${live.version} (${live.commit})` : 'did not answer /version'}`);
  const cutoff = Math.floor(Date.now() / 1000) - days * 86400;
  for (const format of formats) {
    const dir = path.join(out, format);
    fs.mkdirSync(dir, { recursive: true });
    const idsFile = path.join(dir, 'ids.txt');
    const have = new Set(fs.existsSync(idsFile) ? fs.readFileSync(idsFile, 'utf8').split('\n').filter(Boolean) : []);
    let before = null;
    let fetched = 0;
    let pages = 0;
    for (;;) {
      const page = await getJson(`${SEARCH}?format=${format}${before ? `&before=${before}` : ''}`);
      pages++;
      await sleep(delay);
      if (!page?.length) break;
      const fresh = page.filter(r => !have.has(r.id) && !r.password && r.uploadtime >= cutoff);
      const byDay = new Map();
      for (const entry of fresh) {
        const replay = await getJson(`${REPLAY}/${entry.id}.json`);
        await sleep(delay);
        have.add(entry.id);
        if (!replay?.log) continue;
        const kept = {
          id: replay.id, format: replay.format, formatid: replay.formatid || format, players: replay.players,
          rating: replay.rating ?? null, uploadtime: replay.uploadtime, log: replay.log,
        };
        const day = dayOf(kept.uploadtime);
        if (!byDay.has(day)) byDay.set(day, []);
        byDay.get(day).push(JSON.stringify(kept));
      }
      for (const [day, lines] of byDay) fs.appendFileSync(path.join(dir, `${day}.jsonl.gz`), zlib.gzipSync(`${lines.join('\n')}\n`));
      if (fresh.length) fs.appendFileSync(idsFile, `${fresh.map(r => r.id).join('\n')}\n`);
      fetched += [...byDay.values()].reduce((t, l) => t + l.length, 0);
      const oldest = Math.min(...page.map(r => r.uploadtime));
      if (oldest < cutoff || oldest === before) break;
      before = oldest;
      if (pages % 10 === 0) console.log(`${format}: ${fetched} new, back to ${new Date(oldest * 1000).toISOString()}`);
    }
    console.log(`${format}: ${fetched} new replays from ${pages} search pages; ${have.size} kept in all`);
  }
}

// ------------------------------------------------------------------ usage

async function usage(month) {
  const url = `${STATS}/${month}/chaos/${USAGE_FORMAT}-0.json`;
  const data = await getJson(url);
  if (!data) throw new Error(`${url}: not found`);
  const dex = Dex.forFormat('gen9championsvgc2026regmd');
  const merged = new Map();
  for (const [name, entry] of Object.entries(data.data)) {
    const species = dex.species.get(name);
    if (!species.exists) continue;
    // Smogon counts a Mega by its Mega forme; a team brings the species it evolves from.
    const brought = species.battleOnly ? (Array.isArray(species.battleOnly) ? species.battleOnly[0] : species.battleOnly) : species.name;
    const into = merged.get(brought) || new Map();
    for (const [key, weight] of Object.entries(entry.Spreads || {})) {
      const [nature, sp] = key.split(':');
      const values = String(sp).split('/').map(Number);
      if (values.length !== 6 || values.some(v => !Number.isInteger(v) || v < 0 || v > 32) || values.reduce((a, b) => a + b, 0) > 66) continue;
      into.set(`${nature}:${sp}`, (into.get(`${nature}:${sp}`) || 0) + weight);
    }
    merged.set(brought, into);
  }
  const spreads = {};
  for (const [species, into] of [...merged].sort(([a], [b]) => a.localeCompare(b))) {
    const all = [...into].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const total = all.reduce((t, [, w]) => t + w, 0);
    const kept = [];
    let covered = 0;
    for (const [key, weight] of all) {
      if (kept.length >= USAGE_MAX || covered >= USAGE_COVER * total) break;
      const w = Math.round(weight);
      if (w < 1) break;
      const [nature, sp] = key.split(':');
      kept.push([nature, sp, w]);
      covered += weight;
    }
    if (kept.length) spreads[species] = kept;
  }
  const fixture = { source: url, battles: data.info['number of battles'], spreads };
  fs.writeFileSync(path.join(ROOT, USAGE_FILE), `${JSON.stringify(fixture).replace(/\],"/g, '],\n"')}\n`);
  console.log(`${USAGE_FILE}: ${Object.keys(spreads).length} species from ${fixture.battles} battles (${url})`);
}

/** Compact, per-format priors. Keep only the ordering information a
 * search needs. Missing species, fields and rare sets remain possible. */
async function refreshGuesses(month, formats) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`invalid usage month: ${month}`);
  const file = path.join(ROOT, FORMAT_USAGE_FILE);
  const guesses = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const allowed = new Set(Object.values(REPLAY_FORMATS).flat());
  for (const format of formats) {
    if (!allowed.has(format)) throw new Error(`unsupported replay prior: ${format}`);
    const url = `${STATS}/${month}/chaos/${format}-0.json`;
    const data = await getJson(url);
    if (!data) { console.log(`${url}: no data`); continue; }
    const dex = Dex.forFormat(format);
    const bySpecies = new Map();
    for (const [name, entry] of Object.entries(data.data)) {
      if (!dex.species.get(name).exists) continue;
      const base = broughtSpecies(dex, name);
      const fields = bySpecies.get(base) || {};
      bySpecies.set(base, fields);
      for (const field of ['Items', 'Abilities', 'Spreads', 'Moves', 'Tera Types']) {
        if (field === 'Abilities' && base !== name) continue;
        const table = fields[field] ||= new Map();
        for (const [id, weight] of Object.entries(entry[field] || {})) {
          if (weight > 0 && id) table.set(id, (table.get(id) || 0) + weight);
        }
      }
    }
    const spreads = {}, sets = {};
    for (const [species, fields] of [...bySpecies].sort(([a], [b]) => a.localeCompare(b))) {
      const top = (field, n) => [...(fields[field] || [])].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, n);
      const ids = (field, n) => top(field, n).map(([id]) => id === 'nothing' ? '' : id);
      spreads[species] = top('Spreads', 10).map(([key, weight]) => [...key.split(':'), Math.round(weight)]);
      sets[species] = {
        items: ids('Items', 6), abilities: ids('Abilities', 3), moves: ids('Moves', 12),
        ...(ids('Tera Types', 3).some(Boolean) ? { tera: ids('Tera Types', 3).filter(Boolean) } : {}),
      };
    }
    guesses[format] = { month, source: url, battles: data.info['number of battles'], spreads, sets };
    console.log(`${format}: ${bySpecies.size} species from ${guesses[format].battles} battles`);
  }
  fs.writeFileSync(file, `${JSON.stringify(guesses).replace(/(\]|}),"/g, '$1,\n"')}\n`);
}

function usageSnapshot(month, format, url, data) {
  const dex = Dex.forFormat('gen9championsvgc2026regmd');
  const items = new Map();
  const abilities = new Map();
  const addCounts = (table, species, counts) => {
    const into = table.get(species) || new Map();
    for (const [id, weight] of Object.entries(counts || {})) {
      if (weight > 0) into.set(id, (into.get(id) || 0) + weight);
    }
    if (into.size) table.set(species, into);
  };
  for (const [name, entry] of Object.entries(data.data)) {
    const species = dex.species.get(name);
    if (!species.exists) continue;
    // Smogon counts a Mega by its Mega forme; a team brings the species it evolves from.
    const brought = broughtSpecies(dex, species.name);
    addCounts(items, brought, entry.Items);
    // Smogon records the transformed ability for battle-only formes.
    if (brought === species.name) addCounts(abilities, brought, entry.Abilities);
  }
  const shares = (table, key = id => id) => Object.fromEntries([...table].sort(([a], [b]) => a.localeCompare(b)).map(([species, counts]) => {
    const total = [...counts.values()].reduce((sum, weight) => sum + weight, 0);
    return [species, Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b)).map(([id, weight]) => [key(id), weight / total]))];
  }));
  return {
    month, format, source: url, battles: data.info['number of battles'],
    items: shares(items, id => id === 'nothing' ? '' : id), abilities: shares(abilities),
  };
}

async function refreshEquipmentUsage(month) {
  const snapshots = new Map(equipmentUsage().map(row => [row.source, row]));
  for (const at of month.split(',')) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(at)) throw new Error(`invalid usage month: ${at}`);
    const found = await Promise.all(USAGE_FORMATS.map(async format => {
      const url = `${STATS}/${at}/chaos/${format}-0.json`;
      const data = await getJson(url);
      return data ? usageSnapshot(at, format, url, data) : null;
    }));
    if (!found.some(Boolean)) throw new Error(`no Champions VGC stats for ${at}`);
    for (const row of found.filter(Boolean)) snapshots.set(row.source, row);
  }
  const history = [...snapshots.values()].sort((a, b) => b.month.localeCompare(a.month)
    || USAGE_FORMATS.indexOf(a.format) - USAGE_FORMATS.indexOf(b.format));
  fs.writeFileSync(path.join(ROOT, EQUIPMENT_USAGE_FILE), `${JSON.stringify(history).replace(/(\]|}),"/g, '$1,\n"')}\n`);
  console.log(`${EQUIPMENT_USAGE_FILE}: ${history.length} month/format snapshots`);
}

// ------------------------------------------------------------------ pick

async function pick({ out, n, day, to = path.join(ROOT, MIMIC_DIR), format = PICK_FORMAT, allGames = false, skip = [] }) {
  const replays = readBundle(path.join(out, format, `${day}.jsonl.gz`));
  if (!replays.length) throw new Error(`no ${format} replays of ${day} in ${out}`);
  const hash = id => crypto.createHash('sha256').update(id).digest('hex');
  const seen = new Set();
  const ordered = [...new Map(replays.map(r => [r.id, r])).values()].sort((a, b) => hash(a.id).localeCompare(hash(b.id)));
  const dir = to;
  fs.mkdirSync(dir, { recursive: true });
  const picked = [];
  for (const replay of ordered) {
    if (picked.length >= n) break;
    if (skip.some(d => fs.existsSync(path.join(d, `${replay.id}.json`)))) continue;
    const lines = replay.log.split('\n');
    const heading = lines.filter(l => l.startsWith('|uhtml|bestof|')).at(-1) || '';
    if (!allGames && !/Game 1</.test(heading)) continue;
    if (lines.filter(l => l.startsWith('|showteam|')).length < 2) continue;
    if (!allGames && !lines.some(l => l === '|turn|3')) continue;
    const teams = lines.filter(l => l.startsWith('|showteam|')).map(l => l.split('|').slice(3).join('|')).sort().join('\n');
    if (!allGames && seen.has(teams)) continue;
    const file = path.join(dir, `${replay.id}.json`);
    const existed = fs.existsSync(file);
    if (!existed) fs.writeFileSync(file, `${JSON.stringify(replay)}\n`);
    let ok = false;
    try {
      const recipe = mimicRecipe(`mimic:${replay.id}`, loadSource(file));
      ok = !!recipe && (await playMimic(recipe)).turns > 1;
    } catch (err) {
      console.log(`${replay.id}: ${String(err.message).split('\n')[0]}`);
    }
    if (!ok) {
      if (!existed) fs.unlinkSync(file);
      continue;
    }
    seen.add(teams);
    picked.push(replay.id);
  }
  console.log(picked.map(id => `  'mimic:${id}',`).join('\n'));
  const shown = path.relative(ROOT, dir);
  console.log(`${picked.length} games in ${shown && !shown.startsWith('..') && !path.isAbsolute(shown) ? shown : dir}/`);
}

// ------------------------------------------------------------------ main

const out = path.resolve(flag('out', path.join(ROOT, '.cache/crawl')));
if (flag('sample') || process.argv.includes('--regressions') || process.argv.includes('--history')) {
  fs.mkdirSync(out, { recursive: true });
  const stop = process.argv.includes('--history') ? new AbortController() : null;
  if (!lock(out, stop)) throw new Error(`another crawl holds ${out}`);
  const delay = Number(flag('delay', 1000));
  if (!Number.isFinite(delay) || delay < 1000) throw new Error('use at least one second between panel requests');
  // Only one request in flight. Space starts, including retries, so a
  // slow download also counts toward the interval between requests.
  let next = performance.now() + delay;
  const pace = async () => {
    while (performance.now() < next) await sleep(Math.ceil(next - performance.now()));
    stop?.signal.throwIfAborted();
    next = performance.now() + delay;
  };
  const request = (url, batch) => getJson(url, batch, pace);
  if (process.argv.includes('--history')) await collectHistory({
    out, formats: flag('formats')?.split(','), until: flag('until'), sources: flag('from')?.split(','), signal: stop.signal,
    search: (format, before) => request(`${SEARCH}?format=${format}&before=${before}`),
    batch: ids => request(`${REPLAY}/api/replays/batch?ids=${ids.join(',')}`, true),
    download: id => request(`${REPLAY}/${id}.json`),
  });
  else if (process.argv.includes('--regressions')) await collectRegressions({
    out, from: flag('from'), download: id => request(`${REPLAY}/${id}.json`),
  });
  else await collectPanel({
    out, formats: flag('formats')?.split(',') || Object.keys(REPLAY_FORMATS), days: Number(flag('days', 35)),
    until: flag('until'), windows: Number(flag('windows', 4)), limit: Number(flag('sample')),
    fill: flag('fill-gaps')?.split(','),
    search: (format, before) => request(`${SEARCH}?format=${format}&before=${before}`),
    download: id => request(`${REPLAY}/${id}.json`),
  });
} else if (flag('usage-formats')) await refreshGuesses(flag('usage-formats'), flag('formats')?.split(',') || [...new Set(Object.values(REPLAY_FORMATS).flat())]);
else if (flag('usage')) await usage(flag('usage'));
else if (flag('usage-equipment')) await refreshEquipmentUsage(flag('usage-equipment'));
else if (flag('pick')) {
  await pick({
    out, n: Number(flag('pick')), day: flag('day') || dayOf(Date.now() / 1000 - 86400), ...(flag('to') ? { to: path.resolve(flag('to')) } : {}),
    format: flag('format', PICK_FORMAT), allGames: process.argv.includes('--all-games'), skip: flag('skip') ? flag('skip').split(',').map(d => path.resolve(d)) : [],
  });
}
else {
  await crawl({
    out,
    formats: flag('formats')?.split(',') || [...FORMATS, ...Object.keys(REPLAY_FORMATS)],
    days: Number(flag('days', 2)),
    delay: Number(flag('delay', 1000)),
  });
}
