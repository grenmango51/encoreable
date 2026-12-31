// A native battle room backed by the local simulator. Intercept every
// command naming an analysis room before it can reach the live socket.
import { readAnalysis, exportAnalysis, checkLog } from './analysis-file.js';
import { readGame, saveGame, current, commit, travel, addLine, mountTree } from './workspace.js';
import { VGC, replayFormat, replayFormatId } from '../../scripts/lib/formats.mjs';
import { annotate, install as installSpreads, loadPanel } from './spread-panel.js';
import { installTeamEditor } from './team-editor.js';
import { importTeams, installTextEditor } from './text-editor.js';

(() => {
  'use strict';
  if (window.encoreable) return;

  const FAKE_ROOM = /\bbattle-[a-z0-9]+-encoreable(\d+)-(p[12])\b/;
  const STORE = 'encoreable:branch:';
  const COUNTER = 'encoreable:next';
  const SIDES = ['p1', 'p2'];

  const branches = new Map(); // room number to the live workspace
  const pending = new Map();
  let nextCall = 0;
  let workerReady = null;
  let bundleUrl, engine;
  let workerUrl = typeof ENCOREABLE_SITE !== 'undefined' && ENCOREABLE_SITE ? new URL('/sim-worker.js', location.href).href : null;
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
      engine = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(source)))).join('-');
      bundleUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      const w = new Worker(bundleUrl);
      await new Promise((resolve, reject) => {
        w.onerror = e => reject(new Error(e.message || 'the simulator worker failed to start'));
        w.onmessage = (event) => {
          const msg = event.data;
          if (msg.push === 'ready') return resolve();
          const p = pending.get(msg.id);
          if (!p) return;
          if (msg.push === 'progress') return p.progress?.(msg.line);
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
    const progress = typeof args.at(-1) === 'function' ? args.pop() : null;
    const w = await worker();
    return new Promise((resolve, reject) => {
      const id = ++nextCall;
      pending.set(id, { resolve, reject, progress });
      w.postMessage({ id, method, args });
    });
  }

  // A slow conditional search can be abandoned without killing the live battle.
  function analyst(progress) {
    const w = new Worker(bundleUrl, progress ? { name:'encoreable-analysis' } : {});
    const jobs = new Map();
    function stop(error = new Error('Editor closed')) {
      w.terminate();
      for (const job of jobs.values()) job.reject(error);
      jobs.clear();
    }
    w.onerror = event => stop(new Error(event.message || 'Analysis worker stopped'));
    w.onmessage = ({ data: msg }) => {
      const job = jobs.get(msg.id);
      if (!job) return;
      if (msg.push === 'progress') return progress?.(msg.line);
      jobs.delete(msg.id);
      if (msg.error) job.reject(new Error(msg.error));
      else job.resolve(msg.result);
    };
    return { stop, run: (method, ...args) => new Promise((resolve, reject) => {
      const id = ++nextCall;
      jobs.set(id, { resolve, reject });
      w.postMessage({ id, method, args });
    }) };
  }

  // -------------------------------------------------------------- rooms

  const roomId = b => 'battle-' + b.formatid + '-encoreable' + b.n + '-p1';

  function deliver(roomid, lines, { init = false } = {}) {
    if (!lines || !lines.length || !window.app) return;
    if (!init && !app.rooms[roomid]) return;
    app.receive(`>${roomid}\n${lines.join('\n')}`);
  }

  function notice(roomid, text) {
    deliver(roomid, ['|error|' + String(text).replace(/[\r\n]/g, ' ')]);
  }

  // The client normally rotates the battlefield when it receives a request
  // for the other player. Project the actor's perspective only while native
  // controls run, leaving the scene, log and animations in the camera view.
  function controls(room, b) {
    const battle = room.battle;
    room.updateSideLocation = data => { room.side = data.id; };
    room.notifyRequest = () => {};
    room.autoTimerActivated = true;
    room.requestLeave = () => true;
    const switchViewpoint = room.switchViewpoint;
    room.switchViewpoint = () => {
      switchViewpoint.call(room);
      b.camera = battle.mySide.sideid;
      battle.myPokemon = b.rosters?.[b.camera];
    };
    let depth = 0;
    function project(fn) {
      if (depth || !b.actor) return fn();
      const { mySide, nearSide, farSide, viewpointSwitched, myPokemon } = battle;
      depth++;
      try {
        battle.mySide = battle.nearSide = battle[b.actor];
        battle.farSide = b.actor === 'p1' ? battle.p2 : battle.p1;
        battle.viewpointSwitched = b.actor === 'p2';
        battle.myPokemon = room.request?.side?.pokemon;
        return fn();
      } finally {
        Object.assign(battle, { mySide, nearSide, farSide, viewpointSwitched, myPokemon });
        depth--;
      }
    }
    // Keep the targets in the same rows and left/right order as the camera.
    // Reorder only the native buttons. Their actor-relative values stay intact.
    const nativeMoves = room.updateMoveControls;
    room.updateMoveControls = function (...args) {
      const result = nativeMoves.apply(this,args);
      if (args[0] === 'movetarget' && battle.nearSide.isFar) {
        const rows = [...room.el.querySelectorAll('.battle-controls .switchmenu')];
        if (rows.length === 2) {
          for (const row of rows) for (const button of [...row.querySelectorAll('button')]) row.prepend(button);
          rows[0].before(rows[1]);
        }
      }
      return result;
    };
    room.encoreableControls = project;
    for (const method of ['updateControlsForPlayer','chooseMove','chooseMoveTarget','chooseSwitch','chooseSwitchTarget',
      'endChoice','endTurn','clearChoice','updateMoveControls','updateSwitchControls','updateWaitControls','chooseDisabled']) {
      const native = room[method];
      if (native) room[method] = (...args) => project(() => native.apply(room,args));
    }
    const tips = room.tooltips;
    const show = tips.showTooltip, pokemon = tips.showPokemonTooltip;
    tips.showTooltip = function(el) {
      const run = () => show.call(this, el);
      return el.closest('.battle-controls') ? project(run) : run();
    };
    tips.showPokemonTooltip = function(mon, data, ...rest) {
      if (mon && !data) data = b.rosters?.[mon.side.sideid]?.find(p => p.ident === mon.ident);
      if (mon && data?.moves && rest[0]) {
        // Keep native active modifiers and PP, adding unplayed moves to
        // a temporary view only. Never mutate the client's observation.
        const moveTrack = mon.moveTrack.slice();
        for (const id of data.moves) {
          const name = battle.dex.moves.get(id).name;
          if (!moveTrack.some(row => row[0] === name)) moveTrack.push([name,0]);
        }
        mon = Object.assign(Object.create(mon), { moveTrack });
      }
      return pokemon.call(this, mon, data, ...rest);
    };
  }

  function promptActor(b, state) {
    const room = app.rooms[roomId(b)];
    b.actor = state.actor;
    b.rosters = {};
    for (const [i,line] of state.requests.entries()) {
      if (!line) continue;
      const request = JSON.parse(line.slice(9));
      const roster = request.side?.pokemon;
      if (!roster) continue;
      for (const p of roster) {
        room.battle.parseDetails(p.ident.slice(4),p.ident,p.details,p);
        room.battle.parseHealth(p.condition,p);
      }
      b.rosters[SIDES[i]] = roster;
    }
    room.battle.myPokemon = b.rosters[room.battle.mySide.sideid];
    if (b.actor) {
      const cancel = room.el.querySelector('button[name=undoChoice]');
      deliver(room.id, [state.requests[+b.actor[1]-1]]);
      // Keep Showdown's own Cancel for the submitted first side until
      // both decisions have gone through the simulator.
      if (cancel && b.actor === 'p2' && b.pending && !state.lines.some(Boolean)) room.$controls.find('.whatdo').prepend(cancel);
    }
    else room.request = null;
    b.refresh?.();
  }

  async function withPanel(b) {
    if (b.panel) await call('spreadPanelClose', b.panel.handle).catch(() => {});
    b.panel = b.sources = null;
    try { await loadPanel(b, call); } catch (err) { log('no Stat Point panel:', err); }
  }

  function persist(b) {
    store.set(STORE + b.n, b.game.id);
    current(b.game).visited = Date.now();
    return saveGame(b.game);
  }

  function describe(b) {
    const line = current(b.game);
    return { n:b.n, rooms:[roomId(b)], players:b.players, source:b.source, combined:b.inference?.combined || null,
      turn:line.state.turn, active:line.id, actor:b.actor, lines:b.game.lines.map(l => ({ id:l.id, name:l.name, turn:l.state.turn, last:l.state.last })) };
  }

  function queue(b, fn) {
    const job = (b.queue || Promise.resolve()).then(fn);
    b.queue = job.catch(() => {});
    return job;
  }

  async function restore(b, opened) {
    const line = current(b.game), state = line.state;
    const base = b.game.bases[state.generation];
    if (!opened) {
      if (state.ended && state.original) opened = await call('open',base.origin);
      else if (state.position) opened = await call('open', state.position);
      else opened = await call('branch', state.log || base.origin, state.turn, { source: state.original ? base.inference?.source : null });
    }
    const live = await call('workspaceView', opened.key);
    if (b.key && b.key !== opened.key) await call('close', b.key);
    Object.assign(b, base, { key:opened.key, formatid:opened.formatid, players:opened.players, locks:state.locks,
      start:state.original ? state.turn : Math.min(state.turn,state.start), placeholders:opened.placeholders || base.placeholders });
    state.position = live.inputLog;
    if (!base.evidence) base.evidence = (await call('teamEditor', b.key, b.inference, null, b.teamEvidence)).evidence;
    b.evidence = base.evidence;
    b.teamEvidence ||= b.inference?.source?.sets.map(team => team.map(set => {
      if (!set.boxes) return set;
      const hidden = [...(set.boxes.standIns || []), ...(set.boxes.assumedMoves || [])].map(toId);
      return { item:set.boxes.item === 'assumed' ? null : set.item, ability:set.boxes.ability === 'assumed' ? null : set.ability,
        nature:null, moves:set.moves.filter(m => !hidden.includes(toId(m))) };
    }));
    if (!base.originalTeams && !live.ended) base.originalTeams = (await call('draftModel',b.key)).teams;
    b.originalTeams = base.originalTeams;
    await withPanel(b);
    const id = roomId(b);
    const lines = annotate(live.lines, b, 'p1');
    let room = app.rooms[id];
    if (room) {
      room.request = room.choice = null;
      room.battleEnded = false;
      room.controlsShown = false;
      room.battle.setQueue(lines);
      room.battle.seekTurn(Infinity, true);
      room.battleEnded = live.ended;
      room.el.querySelector('.enc-tree')?.remove();
      room.el.querySelector('.enc-team-toolbar')?.remove();
    } else {
      deliver(id, ['|init|battle', '|title|' + b.players.join(' vs. '), ...lines], { init:true });
      room = app.rooms[id];
      controls(room,b);
    }
    b.pending = false;
    b.refresh = null;
    if (!b.camera && b.inference?.source?.known?.[1]) room.battle.setViewpoint('p2');
    promptActor(b,live);
    teamEditor.attach(b,room);
    mountTree(room,b,(...args) => queue(b,()=>action(b,...args)).catch(report));
    app.focusRoom(id);
    await syncRng(b);
    await persist(b);
    return describe(b);
  }

  async function syncRng(b) {
    const result = await call('rngCommand', b.key, 'state', [roomId(b)]);
    for (const line of result.global) app.receive(line);
  }

  async function action(b, command, id, value) {
    if (document.querySelector('.enc-team-dialog[open],.enc-text-dialog[open]')) return;
    if (command === 'export') {
      const file = new Blob([exportAnalysis(b.game, b.players)], {type:'application/json'});
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = (b.game.replay || 'battle') + '.encoreable.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      return;
    }
    if (command === 'reload') return openReplay({ id:b.game.replay, importTeams:b.game.imported },current(b.game).state.turn,b);
    const game = b.game;
    const line = id == null ? current(game) : game.lines.find(l => l.id === id);
    if (!line) return;
    const index = game.lines.indexOf(line);
    if (command === 'fork') {
      const turn = value;
      const s = line.state, base = game.bases[s.generation];
      if (!Number.isInteger(turn) || turn < 1 || turn > s.last) return;
      // Resolve the clicked row directly. Leave its cursor and future intact,
      // even when forking from a different branch or the finished replay.
      const opened = turn === s.turn && !s.ended && s.position
        ? await call('open',s.position)
        : await call('branch',s.log || base.origin,turn,{ source:s.original ? base.inference?.source : null });
      addLine(game,turn,line,opened.inputLog);
      return restore(b,opened);
    }
    if (command === 'jump') {
      game.active = id;
      const turn = value;
      if (turn != null) {
        const s = line.state;
        const ended = turn === 'end';
        line.state = { ...s, turn:ended ? s.last : turn, ended, position:ended || (turn === s.last && !s.finished) ? s.log : null };
      }
    } else if (command === 'delete' && game.lines.length > 1) {
      game.deleted = game.lines.splice(index,1)[0];
      if (game.active === id) game.active = game.lines[Math.max(0,index-1)].id;
      else { b.refresh(); return persist(b); }
    } else if (command === 'restore' && game.deleted) {
      game.lines.push(game.deleted);
      game.active = game.deleted.id;
      delete game.deleted;
    } else if (command === 'undo' || command === 'redo') {
      if (!travel(line,command)) return;
    } else {
      if (command === 'rename') {
        line.name = value.trim().slice(0,32) || line.name;
        return persist(b);
      }
      if (command === 'up' || command === 'down') {
        game.lines.splice(index,1);
        game.lines.splice(index + (command === 'up' ? -1 : 1),0,line);
      }
      b.refresh();
      return persist(b);
    }
    return restore(b);
  }

  window.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.target.closest?.('input,textarea,select,[contenteditable]') ||
        document.querySelector('dialog[open],.ps-popup')) return;
    const room = app.curRoom;
    const match = room && FAKE_ROOM.exec(room.id);
    const b = match && branches.get(+match[1]);
    const key = event.key.toLowerCase();
    if (!b || b.pending || !['z','y'].includes(key) || room.choice?.choices?.length && !room.choice.waiting) return;
    event.preventDefault();
    queue(b,()=>action(b,key === 'y' || event.shiftKey ? 'redo' : 'undo')).catch(report);
  },true);

  async function enter(game, turn, resume = false, existing = null) {
    await worker();
    const b = existing || [...branches.values()].find(other => other.game.id === game.id) || { n:allocate() };
    b.game = game;
    // restore() copies the saved base (including its engine) onto the room.
    b.currentEngine = engine;
    if (!resume) {
      const match = game.lines.filter(l => l.entry === turn && l.state.generation === game.latest)
        .sort((a,c) => c.visited - a.visited)[0];
      if (!match) addLine(game,turn);
      else {
        game.active = match.id;
        const s = match.state;
        const at = Math.min(s.last,turn);
        match.state = { ...s, turn:at, ended:false, position:at === s.last && !s.finished ? s.log : null };
      }
    }
    branches.set(b.n,b);
    try { return await restore(b); }
    catch (err) { if (!b.key) branches.delete(b.n); throw err; }
  }

  async function openBranch({ inputLog, turn, source = '', inference = null, evidence = null, teamEvidence = null,
    gameId = crypto.randomUUID(), last, replay, imported, previous, resume = false }) {
    if (!window.app || !app.receive) throw new Error('Showdown is still loading');
    await worker();
    checkLog(inputLog);
    const full = !last && await call('resim',String(inputLog));
    if (full) last = full.turns;
    const finished = full ? full.ended : inference?.complete !== false;
    const game = previous ? structuredClone(previous.game) : { id:gameId, bases:[], lines:[], serial:0, replay, imported };
    game.latest = game.bases.length;
    game.bases.push({ origin:String(inputLog), source, inference, teamEvidence, evidence, last:last || Number(turn), finished, engine });
    return enter(game,Number(turn),resume && game.lines.length,previous);
  }

  const restoring = new Map();
  async function ensure(n) {
    if (restoring.has(n)) return restoring.get(n);
    if (branches.has(n)) return branches.get(n);
    const id = store.get(STORE + n);
    if (typeof id !== 'string') return null;
    const job = (async () => {
      const game = await readGame(id);
      if (!game) return null;
      await enter(game,null,true,{n});
      return branches.get(n);
    })();
    restoring.set(n,job);
    try { return await job; } finally { restoring.delete(n); }
  }

  // Teams with EVs are edited as export text: the sliders count Stat Points.
  const textEditor = installTextEditor({
    call,
    apply: (b,teams,token) => queue(b,async () => {
      const replaceable = b.inference?.pokemon.filter(p => p.species === null).map(p => p.id) || [];
      const result = await call('editTeams',b.key,teams,token,{ replaceable });
      if (!result.ok || !result.changed) return result;
      const { opened } = result;
      commit(current(b.game),{ start:Math.min(b.start,opened.turn), original:false, turn:opened.turn, last:opened.turn,
        log:opened.inputLog, position:opened.inputLog, finished:false, ended:false });
      await restore(b,opened);
      return result;
    }),
  });

  const teamEditor = installTeamEditor({
    call, analyst, textEditor,
    prepare: async b => {
      const line = current(b.game);
      if (line.state.ended) await action(b,'jump',line.id,line.state.last);
    },
    apply: (b,token,result,locks,locksOnly) => queue(b,async () => {
      const line = current(b.game);
      const opened = await call('applyDraft',b.key,token,result);
      const patch = locksOnly ? { locks } : { locks, start:Math.min(b.start,result.turn), original:false,
        turn:result.turn, last:result.turn, log:result.inputLog, position:result.inputLog, finished:false, ended:false };
      commit(line,patch);
      if (locksOnly) {
        b.locks = locks;
        await call('close',opened.key);
        await persist(b);
      } else await restore(b,opened);
    }),
  });

  async function addressed(b, text) {
    const id = roomId(b);
    const [cmd,...args] = text.startsWith('/') ? text.slice(1).split(' ') : [null];
    const arg = args.join(' ');
    if (cmd === 'leave' || cmd === 'part') {
      deliver(id,['|deinit|']);
      return closed(b);
    }
    if (cmd === 'rng') {
      const result = await call('rngCommand',b.key,arg,[id]);
      deliver(id,result.room);
      for (const line of result.global) app.receive(line);
      const line = current(b.game);
      if (result.inputLog !== line.state.position) {
        if (b.pending) return;
        line.state = { ...line.state, position:result.inputLog };
        await persist(b);
      }
      return;
    }
    if (cmd === null || cmd === 'me') return deliver(id,['|c| ' + app.user.get('name') + '|' + text]);
    if (!['choose','undo','forfeit'].includes(cmd)) return;
    const actor = cmd === 'undo' ? b.lastActor : b.actor;
    if (!actor) return;
    const result = await call('workspacePlay', b.key,cmd,actor,arg);
    if (result.errors.length) {
      deliver(id,result.errors);
      promptActor(b,result);
      return;
    }
    b.pending = !result.ended && result.turn === current(b.game).state.turn && cmd !== 'undo';
    b.lastActor = actor;
    if (result.lines.some(Boolean)) deliver(id,result.lines);
    const line = current(b.game);
    const advanced = result.turn !== line.state.turn || result.ended;
    if (advanced) {
      commit(line,{ start:b.start, original:false, turn:result.turn, last:result.turn, log:result.inputLog,
        position:result.inputLog, finished:result.ended, ended:result.ended });
    }
    promptActor(b,result);
    if (advanced) {
      await syncRng(b);
      await persist(b);
    }
  }

  async function closed(b) {
    branches.delete(b.n);
    store.remove(STORE + b.n);
    if (b.panel) await call('spreadPanelClose', b.panel.handle).catch(() => {});
    await call('close', b.key).catch(() => {});
  }

  async function handle(text, room, match) {
    const n = Number(match[1]);
    const addressedHere = typeof room === 'string' && FAKE_ROOM.test(room);
    const raw = room === true ? text.replace(/^\|/, '') : text;

    if (addressedHere) {
      const b = await ensure(n);
      if (!b) return deliver(match[0], ['|noinit|nonexistent|This Encoreable branch is gone - it lived in a tab that was closed.']);
      return queue(b,() => addressed(b, raw));
    }

    // Global commands that name a fake room.
    const [cmd] = raw.replace(/^\/noreply /, '/').split(' ');
    if (cmd === '/leave' || cmd === '/part') {
      const b = branches.get(n);
      if (b) await closed(b);
      return;
    }
    if (cmd === '/join' || cmd === '/j') {
      const b = await ensure(n);
      if (!b) {
        deliver(match[0], ['|noinit|nonexistent|This Encoreable branch is gone - it lived in a tab that was closed.'], { init: true });
        return;
      }
      if (app.rooms[roomId(b)]) app.focusRoom(roomId(b));
      return;
    }
    // `/cmd fullformat <room>` (Rematch) and anything else: never answered, never sent.
    log('swallowed', raw);
  }

  function report(err) {
    if (err?.name === 'AbortError') return;
    console.error('[encoreable]', err);
    const reason = String(err.message || err).split('\n')[0];
    const message = /Failed to fetch|NetworkError/.test(reason) ? 'Could not reach Showdown. Check your connection and try again.'
      : /Replay unavailable/.test(reason) ? 'Replay unavailable. Check the link or open a saved copy.'
      : /No verified turn|replay consistently/.test(reason) ? 'Could not reproduce the opening. Try importing the teams.'
      : /quota/i.test(reason) ? 'Browser storage is full. Export your analysis before closing.'
      : /^(Invalid |Unsupported |This format|Analysis updated|The battle changed|Showdown is still)/.test(reason) ? reason
      : 'Could not finish that action. Try again or reopen the battle.';
    banner(message, { error: true });
  }

  // ------------------------------------------------------------ banner

  let bannerEl = null, loading;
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
    const cancel = !error && !done && loading && !text.startsWith('Verified') ? loading : null;
    const close = bannerEl.lastChild;
    close.textContent = cancel ? 'Cancel' : '×';
    close.setAttribute('aria-label', cancel ? 'Cancel' : 'Dismiss');
    close.style.fontSize = cancel ? '13px' : '16px';
    bannerEl.style.paddingRight = cancel ? '74px' : '32px';
    close.onclick = () => { cancel?.abort(); banner(null); };
    bannerEl.dataset.kind = error ? 'error' : done ? 'done' : 'working';
    bannerEl.style.background = error ? '#fbe3e4' : done ? '#e2f5e3' : '#e8f0fb';
    bannerEl.style.color = error ? '#8a1f11' : '#123';
    bannerEl.firstChild.textContent = text;
    if (!error && !done && !text.startsWith('Verified')) {
      const meter = document.createElement('progress');
      meter.style.cssText = 'display:block;width:180px;height:7px;margin:3px 0';
      bannerEl.firstChild.append(meter);
    }
    if (done) setTimeout(() => { if (bannerEl && bannerEl.firstChild.textContent === text) banner(null); }, 6000);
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
    for (const s of SIDES) if (!out[s].length) out[s] = [...entered[s]];
    return out;
  }

  /** Species in a packed team: the second field, or the nickname when it is empty. */
  const packedSpecies = packed => String(packed).split(']').filter(Boolean).map((set) => {
    const f = set.split('|');
    return toId(f[1] || f[0]);
  });

  /** A team from this browser's teambuilder that is one side of the replay, Stat Points and all. */
  function ownTeams(log,formatid,date) {
    const matches = [];
    const teams = (window.Storage && Array.isArray(Storage.teams)) ? Storage.teams : [];
    const sides = previewSpecies(log);
    for (const side of ['p1', 'p2']) {
      const want = sides[side].map(toId).sort();
      if (!want.length) continue;
      if (!log.includes(`|poke|${side}|`) && !log.includes(`|teamsize|${side}|${want.length}\n`)) continue;
      for (const t of teams) {
        if (!t?.team || !(t.format === formatid || (VGC.test(formatid) && VGC.test(t.format)))) continue;
        const have = packedSpecies(t.team).sort();
        const fits = VGC.test(formatid) ? want.every(w => have.some(h => h === w || h.startsWith(w) || w.startsWith(h)))
          : want.every((w,j) => w === have[j]);
        if (!fits || have.length !== want.length) continue;
        const stamp = t.lastModified ?? t.updatedAt ?? t.timestamp;
        const ms = Number(stamp) ? Number(stamp) * (Number(stamp) < 1e12 ? 1000 : 1) : Date.parse(stamp);
        if (!matches.some(m => m.side === side && m.packed === t.team)) {
          matches.push({ side, packed:t.team, name:t.name, prior:ms <= date ? ms : 0 });
        }
      }
    }
    // Outside VGC a wrong version of a team costs a long search, so only one match counts.
    if (!VGC.test(formatid) && matches.length > 1) return [];
    return matches.sort((a,b) => b.prior - a.prior);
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
  async function openReplay(request, turn, previous = null) {
    loading?.abort();
    const job = loading = new AbortController();
    try { return await rebuildReplay(request, turn, previous, job); }
    catch (err) {
      if (job.signal.aborted) return null;
      throw err;
    } finally {
      if (loading === job) loading = null;
    }
  }

  async function rebuildReplay({ id, resume = false, importTeams:ask = false }, turn, previous, job) {
    const { signal } = job;
    const name = 'reconstructed-' + id;
    if (!previous && !ask) {
      const game = await readGame(name);
      signal.throwIfAborted();
      if (game && (resume || !game.imported)) {
        const base = game.bases[game.latest];
        if (base.inference?.complete === false) banner('Verified through turn ' + base.last);
        return enter(game, Math.min(turn,base.last), resume);
      }
    }
    banner('Loading…');
    const sample = typeof ENCOREABLE_SITE !== 'undefined' && ENCOREABLE_SITE && id === 'gen9championsvgc2026regmd-2729029399';
    const res = await fetch(sample ? '/example.json' : 'https://replay.pokemonshowdown.com/' + encodeURIComponent(id) + '.json', {signal});
    if (!res.ok) throw new Error('Replay unavailable (' + res.status + ')');
    const replay = await res.json();
    const formatid = replay.formatid || replayFormatId(id);
    if (!replayFormat(formatid)) throw new Error('This format has no replay reader yet.');
    const date = Number(/^\|t:\|(\d+)/m.exec(replay.log)?.[1] || replay.uploadtime) * 1000;
    if (window.Storage?.whenTeamsLoaded && !Storage.whenTeamsLoaded.isLoaded) {
      await new Promise(resolve => {
        Storage.whenTeamsLoaded(resolve);
        setTimeout(resolve,3000);
      });
    }
    signal.throwIfAborted();
    const build = async teams => {
      await worker();
      signal.throwIfAborted();
      const task = analyst(progress);
      const stop = () => task.stop(signal.reason);
      signal.addEventListener('abort', stop, {once:true});
      try {
        return await task.run('reconstructReplay', {
          source:{name:id, log:replay.log, replay:id}, teams, explicitSides:true,
          infer:teams[0] ? teams[1] ? null : 'p2' : teams[1] ? 'p1' : 'both',
          threads:Math.min(4,navigator.hardwareConcurrency || 2),
        });
      } finally {
        signal.removeEventListener('abort', stop);
        task.stop();
      }
    };
    function progress(line) {
      if (ask || signal.aborted) return;
      const round = /^round (\d+).*?: (the whole log reproduces|reproduces through turn \d+)/.exec(line);
      if (round) banner('Pass ' + round[1] + (round[2].match(/\d+$/) ? ' · Turn ' + round[2].match(/\d+$/)[0] : ''));
      else if (line.startsWith('closed')) banner('Checking equipment…');
      else if (line.includes('evidence')) banner('Checking stats…');
    }
    let built, note = '';
    if (ask) {
      banner(null);
      built = await importTeams({ id, turn, build, job, players:replay.players || [], preview:previewSpecies(replay.log),
        choices:(window.Storage?.teams || []).filter(t => t.team && t.format === formatid) });
      if (!built) return null;
    } else {
      // A species match can be another version of the team. Only a team that
      // reproduces the replay, or outside VGC the turn asked for, is kept.
      for (const mine of [...ownTeams(replay.log,formatid,date),null]) {
        const teams = [null,null];
        if (mine) teams[mine.side === 'p1' ? 0 : 1] = { packed:mine.packed };
        let tried;
        try { tried = await build(teams); }
        catch (error) {
          if (signal.aborted || (!mine && !built)) throw error;
          log('team did not reproduce replay',error);
        }
        if (mine && !VGC.test(formatid)) note = `Inferred both teams after "${mine.name}" did not reach turn ${turn}.`;
        if (!tried) continue;
        if (mine && !VGC.test(formatid) && tried.report.verifiedOpening >= turn) {
          built = tried;
          note = `Used "${mine.name}" for ${mine.side} from your teambuilder.`;
          break;
        }
        if (!built || VGC.test(formatid) || tried.report.verifiedOpening > built.report.verifiedOpening) built = tried;
        else note = '';
        if (built.ok) break;
      }
    }
    signal.throwIfAborted();
    if (loading === job) loading = null;
    banner(null);
    const rec = built.recording;
    if (!built.selfConsistent) throw new Error('The reconstructed battle did not replay consistently.');
    const reach = rec.verifiedOpening ?? (rec.complete ? rec.turns : rec.verifiedThroughTurn);
    if (!reach) throw new Error('No verified turn.');
    const saved = await saveRecording(name,rec,'replay.pokemonshowdown.com/' + id).catch(err => log('could not save',err));
    const gameId = saved?.id || (ask ? crypto.randomUUID() : name);
    const told = [note, rec.complete ? '' : 'Verified through turn ' + reach + ' of ' + rec.turns].filter(Boolean).join(' ');
    // The same rebuild opened before keeps its branches.
    const game = !previous && await readGame(gameId);
    const set = !game && await withSet(gameId,rec);
    const opened = game ? await enter(game,Math.min(turn,reach)) : await openBranch({ gameId, previous, replay:id, imported:ask, last:reach,
      inputLog:rec.inputLog.join('\n'), turn:Math.min(turn,reach), source:'replay ' + id, inference:set.inference, teamEvidence:rec.teamEvidence });
    banner(told || null, { done:!!told && rec.complete });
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
      const gameId = request.recordingId || recordingId(request.recording.name);
      const game = await readGame(gameId);
      if (game) return enter(game,Math.min(Number(request.turn),game.bases[game.latest].last),request.resume);
      const data = JSON.parse(request.recording.text);
      if (data.encoreableAnalysis != null) return enter({ ...readAnalysis(data), id:gameId }, null, true);
      const inputLog = Array.isArray(data.inputLog) ? data.inputLog.join('\n') : String(data.inputLog);
      const set = await withSet(request.recording.name, data);
      const last = data.verifiedOpening ?? (data.complete === false ? data.verifiedThroughTurn : data.turns);
      if (data.reconstructed && !last) throw new Error('No verified turn.');
      return openBranch({ gameId, inputLog, last, turn:Math.min(request.turn,last || request.turn), source:request.recording.name,
        replay:request.recording.replay, inference:set.inference, teamEvidence:data.teamEvidence });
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
    ...(typeof ENCOREABLE_SITE !== 'undefined' && ENCOREABLE_SITE ? {openLocal:takeRequest} : {}),
    version: 1,
    openBranch,
    editTeams: async n => {
      const b = await ensure(Number(n));
      if (!b) throw new Error(`no branch ${n}`);
      return teamEditor.open(b);
    },
    openReplay: (id, turn, importTeams = false) => openReplay({ id, importTeams }, Number(turn) || 1),
    branches: () => [...branches.values()].filter(b => b.key).map(describe),
    exportLog: n => call('exportLog', branches.get(Number(n))?.key),
    rng: (n, target) => {
      const b = branches.get(Number(n));
      if (!b) throw new Error(`no branch ${n}`);
      return call('rngCommand', b.key, target, [roomId(b)]);
    },
    call,
  };
})();
