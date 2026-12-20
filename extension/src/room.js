/**
 * The fake room. A MAIN-world content script on play.pokemonshowdown.com, run
 * at `document_start`, so it is in place before the client's first send.
 *
 * The live client builds a battle room from any `>roomid` frame that opens with
 * `|init|battle`, and every message it sends passes
 * through `app.send`. So the server is replaced at that one point:
 *
 *   - a branch is a battle in the simulator Worker (`engine.js`), shown as two
 *     rooms, one per side, each fed its own channel - exact HP for its own
 *     Pokemon only, as two players see it on the real server
 *   - `app.send` swallows everything that *names* a fake room, not just what
 *     is addressed to one (P5): `/choose`, `/undo` and `/forfeit` go to the
 *     Worker, chat is echoed locally, and `/noreply /leave`, `/join` and
 *     `/cmd fullformat` never reach the socket
 *   - the branch's input log is kept in sessionStorage after every change, so
 *     a reload - which makes the router `/join` the room in the URL - rebuilds
 *     the battle by re-simulating it, instead of asking a server that never
 *     heard of it
 *
 * Nothing addressed to a fake room is ever sent. Everything else is untouched.
 */
import { VGC, replayFormat, replayFormatId } from '../../scripts/lib/formats.mjs';
import { annotate, install as installSpreads, loadPanel } from './spread-panel.js';
import { importTeams, installTeamEditor } from './team-editor.js';

(() => {
  'use strict';
  if (window.encoreable) return;

  const FAKE_ROOM = /\bbattle-[a-z0-9]+-encoreable(\d+)-(p[12])\b/;
  const STORE = 'encoreable:branch:';
  const COUNTER = 'encoreable:next';
  const SIDES = ['p1', 'p2'];

  const branches = new Map();   // n -> { n, key, formatid, players, source, start, inference, panel, closed: Set }
  const pending = new Map();
  let nextCall = 0;
  let workerReady = null;
  let workerUrl = null;
  const log = (...a) => console.debug('[encoreable]', ...a);

  // ------------------------------------------------------------ storage

  const store = {
    get(k) { try { return JSON.parse(sessionStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch {} },
    remove(k) { try { sessionStorage.removeItem(k); } catch {} },
  };

  function allocate() {
    let n = Number(store.get(COUNTER)) || 1;
    while (branches.has(n) || store.get(STORE + n)) n++;
    store.set(COUNTER, n + 1);
    return n;
  }

  // ------------------------------------------------------------- worker

  // The isolated-world bridge knows the extension's URL; this world does not.
  window.addEventListener('message', (event) => {
    const msg = event.source === window && event.data;
    if (msg && msg.encoreable === 'worker-url' && /^chrome-extension:\/\//.test(msg.url)) workerUrl = msg.url;
  });

  function askWorkerUrl() {
    return new Promise((resolve, reject) => {
      if (workerUrl) return resolve(workerUrl);
      window.postMessage({ encoreable: 'worker-url?' }, location.origin);
      const started = Date.now();
      const wait = () => {
        if (workerUrl) return resolve(workerUrl);
        if (Date.now() - started > 5000) return reject(new Error('the extension did not answer - is it installed and enabled?'));
        setTimeout(wait, 50);
      };
      wait();
    });
  }

  function worker() {
    if (workerReady) return workerReady;
    workerReady = (async () => {
      const url = await askWorkerUrl();
      const source = await (await fetch(url)).text();
      // A blob Worker in the page: the site sends no Content-Security-Policy (P2).
      const w = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
      await new Promise((resolve, reject) => {
        w.onerror = e => reject(new Error(e.message || 'the simulator worker failed to start'));
        w.onmessage = (event) => {
          const msg = event.data;
          if (msg.push === 'ready') return resolve();
          const p = pending.get(msg.id);
          if (!p) return;
          pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error));
          else p.resolve(msg.result);
        };
      });
      return w;
    })();
    workerReady.catch(() => { workerReady = null; });
    return workerReady;
  }

  async function call(method, ...args) {
    const w = await worker();
    return new Promise((resolve, reject) => {
      const id = ++nextCall;
      pending.set(id, { resolve, reject });
      w.postMessage({ id, method, args });
    });
  }

  // -------------------------------------------------------------- rooms

  const roomId = (b, side) => `battle-${b.formatid}-encoreable${b.n}-${side}`;
  const title = (b, side) => `[${side}] ${b.players[0]} vs. ${b.players[1]}`;

  function deliver(roomid, lines, { init = false } = {}) {
    if (!lines || !lines.length || !window.app) return;
    if (!init && !app.rooms[roomid]) return;
    app.receive(`>${roomid}\n${lines.join('\n')}`);
  }

  /**
   * A side's new lines, as the server would send them: a `|request|` is its own
   * message (`player.sendRoom`), and the client reads a message as a request
   * only when it opens with one.
   */
  function deliverFrames(b, frames) {
    for (const side of SIDES) {
      if (b.closed.has(side)) continue;
      const id = roomId(b, side);
      let batch = [];
      for (const line of frames[side]) {
        if (line.startsWith('|request|')) {
          deliver(id, batch);
          deliver(id, [line]);
          batch = [];
        } else {
          batch.push(line);
        }
      }
      deliver(id, batch);
    }
  }

  function notice(roomid, text) {
    const safe = String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    deliver(roomid, [`|raw|<div class="broadcast-blue"><strong>Encoreable:</strong> ${safe}</div>`]);
  }

  function persist(b, summary) {
    store.set(STORE + b.n, {
      n: b.n, formatid: b.formatid, players: b.players, source: b.source, start: b.start, inference: b.inference,
      inputLog: summary.inputLog, evidence: b.evidence,
    });
  }

  /** The Stat Point panel needs the branch's battle; a branch shows without one rather than not at all. */
  async function withPanel(b) {
    try {
      await loadPanel(b, call);
    } catch (err) {
      b.panel = null;
      log('no Stat Point panel:', err);
    }
    return b;
  }

  /** Builds (or rebuilds) both rooms of a branch from what the Worker opened. */
  function show(b, opened, focusSide = 'p1') {
    for (const side of ['p2', 'p1']) {
      const id = roomId(b, side);
      const view = opened.sides[side];
      deliver(id, ['|init|battle', `|title|${title(b, side)}`, ...annotate(view.scrollback, b, side)], { init: true });
      if (view.request) deliver(id, [view.request]);
      b.closed.delete(side);
      teamEditor.attach(b, app.rooms[id]);
    }
    if (app.rooms[roomId(b, focusSide)]) app.focusRoom(roomId(b, focusSide));
  }

  /**
   * Opens a branch: `inputLog` cut at the start of `turn`, every later roll fresh.
   * `source` is a label kept with it (a file name, a replay id); `inference` is
   * the recording's, when its Stat Points were worked out from a replay.
   */
  async function openBranch({ inputLog, turn, source = '', inference = null, evidence = null, teamEvidence = null, setup = false }) {
    if (!window.app || !app.receive) throw new Error('the Showdown client is not loaded yet');
    const opened = await call('branch', String(inputLog), Number(turn));
    return registerBranch(opened, { source, inference, evidence, teamEvidence, setup });
  }

  async function registerBranch(opened, { source = '', inference = null, evidence = null, teamEvidence = null, setup = false } = {}) {
    const b = {
      n: allocate(), key: opened.key, formatid: opened.formatid, players: opened.players, source,
      start: opened.turn, inference, closed: new Set(),
    };
    b.evidence = evidence || (await call('teamEditor', b.key, inference, null, teamEvidence)).evidence;
    branches.set(b.n, b);
    persist(b, opened);
    await withPanel(b);
    show(b, opened, 'p1');
    if (setup) await teamEditor.open(b);
    log('opened branch', b.n, 'at turn', opened.turn, 'from', source || '(unnamed)');
    return { n: b.n, rooms: SIDES.map(s => roomId(b, s)), turn: opened.turn };
  }

  /** A branch known to this page, or one rebuilt from sessionStorage after a reload. */
  async function ensure(n) {
    if (branches.has(n)) return branches.get(n);
    const saved = store.get(STORE + n);
    if (!saved) return null;
    const opened = await call('open', saved.inputLog);
    const b = {
      n, key: opened.key, formatid: saved.formatid, players: saved.players, source: saved.source,
      start: saved.start, inference: saved.inference || null, evidence: saved.evidence || null, closed: new Set(SIDES),
    };
    branches.set(n, b);
    await withPanel(b);
    b.opened = opened;
    log('rebuilt branch', n, 'at turn', opened.turn);
    return b;
  }

  async function dispose(b) {
    branches.delete(b.n);
    store.remove(STORE + b.n);
    if (b.panel) await call('spreadPanelClose', b.panel.handle).catch(() => {});
    await call('close', b.key).catch(() => {});
  }

  const teamEditor = installTeamEditor({
    call,
    apply: async (b, teams, token) => {
      const replaceable = b.inference?.pokemon.filter(p => p.species === null).map(p => p.id) || [];
      const result = await call('editTeams', b.key, teams, token, { replaceable });
      if (!result.ok) return result;
      const opened = await registerBranch(result.opened, {
        source: `${b.source || 'Analysis'} · edited from branch ${b.n}`,
        inference: result.changed ? null : b.inference, evidence: b.evidence,
      });
      banner(`Edited teams verified against the visible history. Branch ${opened.n} is ready at turn ${opened.turn}; branch ${b.n} is kept.`, { done: true });
      return { ok: true, ...opened };
    },
  });

  // ------------------------------------------------------ the swallower

  async function addressed(b, side, text) {
    const roomid = roomId(b, side);
    const [cmd, ...rest] = text.startsWith('/') ? text.slice(1).split(' ') : [null];
    const arg = rest.join(' ');
    let result = null;
    switch (cmd) {
      case 'choose':
        result = await call('choose', b.key, side, arg);
        break;
      case 'undo':
        result = await call('undo', b.key, side, arg);
        break;
      case 'forfeit':
        result = await call('forfeit', b.key, side);
        break;
      case 'leave':
      case 'part':
        deliver(roomid, ['|deinit|']);
        return closed(b, side);
      case 'rng': {
        // The RNG panel (`scripts/client/rng-panel.js`), or a typed `/rng`. The
        // server keeps one room for both players, so its state push reaches both;
        // here each side is its own room, and each gets the push addressed to it.
        const other = side === 'p1' ? 'p2' : 'p1';
        const r = await call('rngCommand', b.key, arg, [roomid, roomId(b, other)]);
        deliver(roomid, r.room);
        for (const line of r.global) {
          app.receive(line);
          const push = /^\|queryresponse\|rng\|([\s\S]*)$/.exec(line);
          if (push && !b.closed.has(other)) {
            app.receive(`|queryresponse|rng|${JSON.stringify({ ...JSON.parse(push[1]), roomid: roomId(b, other) })}`);
          }
        }
        persist(b, r);
        return;
      }
      case 'timer':
        return notice(roomid, 'there is no battle timer in an analysis room - take as long as you like.');
      case 'savereplay':
        return notice(roomid, 'replays of a branch are not uploaded. Its input log is kept with the branch.');
      case null:
        return deliver(roomid, [`|c| ${app.user.get('name')}|${text}`]);
      case 'me':
        return deliver(roomid, [`|c| ${app.user.get('name')}|${text}`]);
      default:
        return notice(roomid, `/${cmd} goes nowhere here - this room has no server behind it.`);
    }
    deliverFrames(b, result.frames);
    persist(b, result);
  }

  async function closed(b, side) {
    b.closed.add(side);
    if (SIDES.every(s => b.closed.has(s))) await dispose(b);
  }

  async function handle(text, room, match) {
    const n = Number(match[1]);
    const side = match[2];
    const addressedHere = typeof room === 'string' && FAKE_ROOM.test(room);
    const raw = room === true ? text.replace(/^\|/, '') : text;

    if (addressedHere) {
      const b = await ensure(n);
      if (!b) return deliver(match[0], ['|noinit|nonexistent|This Encoreable branch is gone - it lived in a tab that was closed.']);
      return addressed(b, side, raw);
    }

    // Global commands that name a fake room.
    const [cmd] = raw.replace(/^\/noreply /, '/').split(' ');
    if (cmd === '/leave' || cmd === '/part') {
      const b = branches.get(n);
      if (b) await closed(b, side);
      return;
    }
    if (cmd === '/join' || cmd === '/j') {
      const b = await ensure(n);
      if (!b) {
        deliver(match[0], ['|noinit|nonexistent|This Encoreable branch is gone - it lived in a tab that was closed.'], { init: true });
        return;
      }
      show(b, b.opened || await call('view', b.key), side);
      delete b.opened;
      return;
    }
    // `/cmd fullformat <room>` (Rematch) and anything else: never answered, never sent.
    log('swallowed', raw);
  }

  function report(err) {
    console.error('[encoreable]', err);
    banner(`${err.message || err}`, { error: true });
  }

  // ------------------------------------------------------------ banner

  let bannerEl = null;
  /** One line of status across the top of the page; `null` text removes it. */
  function banner(text, { error = false, done = false } = {}) {
    if (text === null) { bannerEl?.remove(); bannerEl = null; return; }
    if (!document.body) return;
    if (!bannerEl) {
      bannerEl = document.createElement('div');
      bannerEl.id = 'encoreable-banner';
      bannerEl.setAttribute('role', 'status');
      bannerEl.style.cssText = 'position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:10000;max-width:min(720px,90vw);' +
        'padding:6px 32px 6px 12px;border-radius:6px;font:13px/1.4 Verdana,sans-serif;box-shadow:0 2px 6px rgba(0,0,0,.3);white-space:pre-wrap';
      const close = document.createElement('button');
      close.textContent = '×';
      close.setAttribute('aria-label', 'Dismiss');
      close.style.cssText = 'position:absolute;top:2px;right:6px;border:0;background:none;font-size:16px;cursor:pointer;color:inherit';
      close.onclick = () => banner(null);
      bannerEl.append(document.createElement('span'), close);
      document.body.append(bannerEl);
    }
    bannerEl.dataset.kind = error ? 'error' : done ? 'done' : 'working';
    bannerEl.style.background = error ? '#fbe3e4' : done ? '#e2f5e3' : '#e8f0fb';
    bannerEl.style.color = error ? '#8a1f11' : '#123';
    bannerEl.firstChild.textContent = `Encoreable: ${text}`;
    if (done) setTimeout(() => { if (bannerEl && bannerEl.firstChild.textContent === `Encoreable: ${text}`) banner(null); }, 6000);
  }

  // ---------------------------------------------------- ways in: opening

  const toId = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

  /** Show the visible roster. Without team preview the first sightings
   * tell us only the members that actually entered the battle. */
  function previewSpecies(log) {
    const out = { p1: [], p2: [] };
    const entered = { p1: new Set(), p2: new Set() };
    for (const line of String(log).split('\n')) {
      const m = /^\|poke\|(p[12])\|([^,|]+)/.exec(line);
      if (m) out[m[1]].push(m[2]);
      const lead = /^\|(?:switch|drag)\|(p[12])[a-d]?: [^|]+\|([^,|]+)/.exec(line);
      if (lead) entered[lead[1]].add(lead[2]);
    }
    for (const s of ['p1', 'p2']) if (!out[s].length) out[s] = [...entered[s]];
    return out;
  }

  /** Species in a packed team: the second field, or the nickname when it is empty. */
  const packedSpecies = packed => String(packed).split(']').filter(Boolean).map((set) => {
    const f = set.split('|');
    return toId(f[1] || f[0]);
  });

  /** A team from this browser's teambuilder that is one side of the replay, Stat Points and all. */
  function ownTeam(log, formatid) {
    const teams = (window.Storage && Array.isArray(Storage.teams)) ? Storage.teams : [];
    const sides = previewSpecies(log);
    const matches = [];
    for (const side of ['p1', 'p2']) {
      const want = sides[side].map(toId).sort();
      if (!want.length) continue;
      if (!log.includes(`|poke|${side}|`) && !log.includes(`|teamsize|${side}|${want.length}\n`)) continue;
      for (const t of teams) {
        if (!t?.team || !(t.format === formatid || (VGC.test(formatid) && VGC.test(t.format)))) continue;
        const have = packedSpecies(t.team).sort();
        if (have.length !== want.length) continue;
        const found = { side, packed: t.team, name: t.name };
        if (VGC.test(formatid)) {
          if (want.every(w => have.some(h => h === w || h.startsWith(w) || w.startsWith(h)))) return found;
        } else if (want.every((w, j) => w === have[j])) matches.push(found);
      }
    }
    return matches.length === 1 ? matches[0] : null;
  }

  const replies = new Map();
  let nextReply = 0;
  window.addEventListener('message', (event) => {
    const msg = event.source === window && event.data;
    if (!msg || (msg.encoreable !== 'saved' && msg.encoreable !== 'set-games-found')) return;
    const p = replies.get(msg.replyId);
    if (!p) return;
    replies.delete(msg.replyId);
    if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg.result);
  });
  /** One request to the recordings store, through the bridge. */
  function toStore(type, message) {
    return new Promise((resolve, reject) => {
      const replyId = ++nextReply;
      replies.set(replyId, { resolve, reject });
      window.postMessage({ encoreable: type, replyId, ...message }, location.origin);
    });
  }
  const saveRecording = (name, recording, source) => toStore('save-recording', { name, source, text: `${JSON.stringify(recording, null, 2)}\n` });

  const recordingId = name => String(name).replace(/\.log\.json$/i, '');
  const asGame = (name, rec) => ({
    recording: recordingId(name), bestOf: rec.bestOf, complete: rec.complete, p1: rec.p1, p2: rec.p2, format: rec.format, inference: rec.inference,
  });

  /**
   * A recording's inference narrowed by every other game of its best-of set in
   * the store (`combineSet` in the Worker), and what to tell the player: which
   * games went in, which did not and why, and the next game when the replay
   * names one the store does not hold. Anything that goes wrong leaves the
   * game's own inference.
   */
  async function withSet(name, rec) {
    const own = rec.inference || null;
    if (!own || !rec.bestOf) return { inference: own, said: [] };
    try {
      const rows = await toStore('set-games', { set: rec.bestOf.set });
      const others = rows.filter(r => recordingId(r.name) !== recordingId(name)).map((r) => {
        try { return asGame(r.name, JSON.parse(r.text)); } catch { return null; }
      }).filter(Boolean);
      const set = await call('combineSet', asGame(name, rec), others);
      const said = [];
      if (set.combined.length) said.push(`Stat Points combined with ${set.combined.map(g => `game ${g.game}`).join(' and ')} of this best-of-${rec.bestOf.of}.`);
      for (const s of set.skipped) said.push(`Game ${s.game} of this set is not combined: ${s.reason}.`);
      const next = rec.bestOf.next && rec.bestOf.game + 1;
      if (next && !others.some(o => o.bestOf?.game === next)) {
        said.push(`Game ${next} is not in your recordings; Play from here on replay.pokemonshowdown.com/${rec.bestOf.next} adds it.`);
      }
      return { inference: set.inference, said };
    } catch (err) {
      log('could not combine the set:', err);
      return { inference: own, said: [] };
    }
  }

  /**
   * Fetches a replay, rebuilds it into a recording in the Worker, keeps it, and
   * branches it, its Stat Points combined with the other games of its set.
   */
  async function openReplay({ id, importTeams: ask }, turn) {
    banner(`fetching replay ${id}...`);
    const res = await fetch(`https://replay.pokemonshowdown.com/${encodeURIComponent(id)}.json`);
    if (!res.ok) throw new Error(`replay ${id} is not on the replay server (HTTP ${res.status})`);
    const replay = await res.json();
    const formatid = replay.formatid || replayFormatId(id);
    if (!replayFormat(formatid)) throw new Error('This format has no replay reader yet.');
    const build = teams => call('reconstructReplay', {
      source: { name: id, log: replay.log, replay: id }, teams, explicitSides: true,
      infer: teams[0] ? teams[1] ? null : 'p2' : teams[1] ? 'p1' : 'both',
      threads: navigator.hardwareConcurrency || 4,
    });
    let built;
    let teamNote;
    if (ask) {
      banner(null);
      built = await importTeams({
        id, turn, build, players: replay.players || [], preview: previewSpecies(replay.log),
        choices: (window.Storage?.teams || []).filter(t => t.team && t.format === formatid),
      });
      if (!built) return null;
    } else {
      const mine = ownTeam(replay.log, formatid);
      const teams = [null, null];
      if (mine) teams[mine.side === 'p1' ? 0 : 1] = { packed: mine.packed };
      banner(`Rebuilding ${id}. ` + (mine
        ? `Using "${mine.name}" as ${mine.side} and inferring the other team…`
        : 'Inferring both teams from the replay…'));
      if (!mine || VGC.test(formatid)) {
        built = await build(teams);
      } else {
        // Even a unique species match can be a different version of
        // the team. Only the automatic path may fall back to both hidden.
        let error;
        try { built = await build(teams); } catch (e) { error = e; }
        teamNote = `Used "${mine.name}" for ${mine.side} from your teambuilder.`;
        if (!built || built.report.verifiedOpening < turn) {
          banner(`Could not reach turn ${turn} with "${mine.name}". Inferring both teams…`);
          try {
            const hidden = await build([null, null]);
            if (!built || hidden.report.verifiedOpening > built.report.verifiedOpening) {
              built = hidden;
              teamNote = `Inferred both teams after "${mine.name}" did not reach turn ${turn}.`;
            }
          } catch (other) {
            if (!built) throw new Error(`${error.message}\nWith both teams hidden, ${other.message}`);
          }
        }
      }
    }
    const rec = built.recording;
    const base = `reconstructed-${id}`;
    const saved = await saveRecording(base, rec, `replay.pokemonshowdown.com/${id}`).catch(err => log('could not save', err));
    const name = saved?.id || base;
    const reach = rec.verifiedOpening ?? (rec.complete ? rec.turns : rec.verifiedThroughTurn);
    if (turn > reach) {
      const earlier = saved ? `Open "${name}" at turn ${reach} or earlier from Recordings.`
        : `The recording could not be saved. Try turn ${reach} or earlier on the replay page.`;
      throw new Error(reach
        ? `${id} matched up to the start of turn ${reach} of ${rec.turns}. ${earlier}`
        : `${id} did not match the opening position. No turn could be verified.`);
    }
    const set = await withSet(name, rec);
    const opened = await openBranch({ inputLog: rec.inputLog.join('\n'), turn, source: `replay ${id}`, inference: set.inference, teamEvidence: rec.teamEvidence, setup: true });
    banner([`${id}: rebuilt (${rec.complete ? 'matches the replay line for line' : `verified to the start of turn ${reach}`}) and branched at turn ${opened.turn}.`,
      ...(teamNote ? [teamNote] : []),
      ...(!saved ? ['The recording could not be saved.'] : name !== base ? [`Saved as "${name}".`] : []),
      ...set.said].join(' '), { done: true });
    return opened;
  }

  function clientUp() {
    return new Promise((resolve) => {
      const check = () => (window.app && app.rooms && app.rooms[''] && document.body ? resolve() : setTimeout(check, 100));
      check();
    });
  }

  /** A request the background parked for this tab: a stored recording or a replay, and a turn. */
  async function takeRequest(request) {
    await clientUp();
    if (request.error) throw new Error(request.error);
    if (request.recording) {
      banner(`opening ${request.recording.name} at turn ${request.turn}...`);
      const data = JSON.parse(request.recording.text);
      const reach = data.verifiedOpening ?? (data.complete === false ? data.verifiedThroughTurn : data.turns);
      if (data.reconstructed && request.turn > reach) throw new Error(reach
        ? `This replay matched up to the start of turn ${reach}. Choose that turn or earlier.`
        : 'No playable turn was verified for this replay.');
      const inputLog = Array.isArray(data.inputLog) ? data.inputLog.join('\n') : String(data.inputLog);
      const set = await withSet(request.recording.name, data);
      const opened = await openBranch({ inputLog, turn: request.turn, source: request.recording.name, inference: set.inference, teamEvidence: data.teamEvidence, setup: true });
      banner([`${request.recording.name} branched at turn ${opened.turn}.`, ...set.said].join(' '), { done: true });
      return opened;
    }
    if (request.replay) return openReplay(request.replay, request.turn);
    return null;
  }

  window.addEventListener('message', (event) => {
    const msg = event.source === window && event.data;
    if (msg && msg.encoreable === 'open' && msg.request) takeRequest(msg.request).catch(report);
  });

  function hookApp(a) {
    if (!a || a.__encoreableHooked) return;
    a.__encoreableHooked = true;
    const original = a.send;
    Object.defineProperty(a, 'send', {
      configurable: true,
      writable: true,
      value: function send(data, room) {
        const text = String(data);
        const match = (typeof room === 'string' && FAKE_ROOM.exec(room)) || FAKE_ROOM.exec(text);
        if (match) {
          handle(text, room, match).catch(report);
          return undefined;
        }
        return original.apply(this, arguments);
      },
    });
  }

  // The RNG panel serves fake rooms only; a real battle's tooltips stay vanilla.
  window.__rngPanelRooms = roomid => FAKE_ROOM.test(String(roomid));

  // So does the Stat Point panel.
  installSpreads({
    call,
    branchOf: (roomid) => {
      const m = FAKE_ROOM.exec(String(roomid || ''));
      return m ? branches.get(Number(m[1])) || null : null;
    },
  });

  // `App.initialize` runs `window.app = this` before it sends anything.
  let appRef = window.app;
  if (appRef) hookApp(appRef);
  Object.defineProperty(window, 'app', {
    configurable: true,
    enumerable: true,
    get() { return appRef; },
    set(value) { appRef = value; hookApp(value); },
  });

  window.encoreable = {
    version: 1,
    openBranch,
    editTeams: async n => {
      const b = await ensure(Number(n));
      if (!b) throw new Error(`no branch ${n}`);
      return teamEditor.open(b);
    },
    openReplay: (id, turn, importTeams = false) => openReplay({ id, importTeams }, Number(turn) || 1),
    branches: () => [...branches.values()].map(b => ({
      n: b.n, players: b.players, source: b.source, rooms: SIDES.map(s => roomId(b, s)), combined: b.inference?.combined || null,
    })),
    exportLog: n => call('exportLog', branches.get(Number(n))?.key),
    rng: (n, target) => {
      const b = branches.get(Number(n));
      if (!b) throw new Error(`no branch ${n}`);
      return call('rngCommand', b.key, target, SIDES.map(s => roomId(b, s)));
    },
    call,
  };
})();
