/**
 * The simulator side of the extension. Runs inside a Web Worker, never on the
 * page's main thread.
 *
 * Everything here is the Node code path with the server taken out: the same
 * `BattleStream`, taught `>rng` by the same `rng-command.js`, cut by the same
 * `truncate.mjs`. Both files come through `cjs.js`, so they run as written.
 *
 * A `Session` is what `RoomBattle` is on the server (`server/room-battle.ts`),
 * cut down to the part a fake room needs: it numbers requests, holds each
 * side's wait state, refuses a stale or duplicate choice with the server's own
 * words, and splits every update per side the way `server/sockets.ts` does.
 * The page (`room.js`) turns what comes back into frames for the client.
 */

import { cardsToTeam, interpret } from './champions/model.mjs';
import { simulate } from './champions/simulation.mjs';
import { checkLog } from './analysis-file.js';
import { simRequire, SIM_ENTRY, RNG_COMMAND } from './cjs.js';
import fs from './node/fs.js';
import { usualSpreads } from '../../scripts/lib/inference/usage.mjs';
import { freshSeed, trimPins, truncateAtTurn, inputLogLines } from '../../scripts/lib/truncate.mjs';
import { battleLines, firstDivergence } from '../../scripts/lib/protocol.mjs';
import { evidencePass } from '../../scripts/lib/inference/evidence.mjs';
import { couldDisguise, reconstruct, suppliedHpProblems, unpackTeams, verifiedReplay } from '../../scripts/lib/reconstruct.mjs';
import { combineGames, inferSpreads, inferenceRecord, itemClauseProblems } from '../../scripts/lib/inference/infer.mjs';
import usage from '../../scripts/fixtures/usage-spreads.json' with { type: 'json' };
import {
  BUDGET, FLAT, SPAN, STAT_IDS, freshKnowledge, pinKnowledge, canonicalNatureName, containsSpread, fullEvs, intersectKnowledge, legalSpread, maskKeys, packKnowledge, rangesOfValues, sameSpread,
  spreadAt, spreadReachable, typicalSpread, unpackKnowledge, valuesOfKnowledge,
} from '../../scripts/lib/inference/knowledge.mjs';
import { baseFormat } from '../../scripts/lib/formats.mjs';
import { trainingFor } from '../../scripts/lib/replay-teams.mjs';
import { acceptsEVs, evKnowledge, evSeeds, evSliders, evSummary, intersectEVs } from '../../scripts/lib/inference/evs.mjs';
import {
  alignedTeam, bestOfFromLog, channelOf, crossCheckLog, crossCheckSheet, loadSource, maxHpFromLog, setsFromLog, setsFromSheet,
  playerOptionsFromInputLog, teamEvidence, teamsForSides, withLogIdentity,
} from '../../scripts/lib/replay-source.mjs';

const { BattleStream, Dex, Teams, TeamValidator, extractChannelMessages } = simRequire(SIM_ENTRY);
const rng = simRequire(RNG_COMMAND);

rng.teachStream(BattleStream);

const SIDES = ['p1', 'p2'];

/** The format a battle is played in, with the bans that were lifted for its replay. */
const rulesOf = ({ format }) => [format.id, ...(format.customRules ? [format.customRules.join(',')] : [])].join('@@@');
const CHANNEL = { p1: 1, p2: 2 };
// How long the page waits before showing the furthest rebuild so far.
// A rebuild that stops short says so in the banner.
const INFER_MS = 180000;

// Start an open sheet where the scorer and the Node replay reader start it.
// The table only orders guesses. Keep it out of saved recordings and use the
// same order when the player pins a spread and runs the inference again.
function searchOptions(sets, threads) {
  const open = sets.every(team => team.every(set => set.nature && !set.boxes));
  // Every probe worker loads its own simulator. Short open-sheet searches
  // often finish before a large pool is ready, especially on cold startup.
  return { usage: usage.spreads, threads: open ? Math.min(threads ?? globalThis.navigator?.hardwareConcurrency ?? 4, 4) : threads };
}

const blankRequest = () => ({ rqid: 0, request: '', isWait: 'cantUndo', choice: '' });

class Session {
  constructor() {
    this.stream = new BattleStream({ keepAlive: true });
    // BattleStream pushes synchronously while a write is processed, so a push
    // hook sees every chunk a write produced before the write returns.
    this.stream.push = chunk => this.receive(chunk);
    this.rqid = 1;
    this.players = { p1: blankRequest(), p2: blankRequest() };
    /** Every update line, `|split|` blocks included: the server's room log. */
    this.log = [];
    this.frames = null;
    this.end = null;
    this.crash = null;
  }

  get battle() { return this.stream.battle; }

  /** `RoomBattle.receive`, for the chunk types a two-player battle produces. */
  receive(chunk) {
    const lines = chunk.split('\n');
    const type = lines[0];
    if (type === 'update') {
      const body = lines.slice(1);
      this.log.push(...body);
      if (this.frames) {
        const channels = extractChannelMessages(body.join('\n'), [1, 2]);
        this.frames.p1.push(...channels[1]);
        this.frames.p2.push(...channels[2]);
      }
    } else if (type === 'sideupdate') {
      const side = lines[1];
      const line = lines[2] || '';
      if (line.startsWith('|error|')) this.invalid = true;
      const player = this.players[side];
      if (!player) return;
      if (line.startsWith(`|error|[Invalid choice] Can't do anything`)) {
        // the server leaves the wait state alone
      } else if (line.startsWith('|error|[Invalid choice]')) {
        player.isWait = line.includes(`Can't undo`) ? 'cantUndo' : false;
        player.choice = '';
      } else if (line.startsWith('|request|')) {
        const rqid = ++this.rqid;
        if (this.pendingRequests) this.pendingRequests[side] = { line, rqid };
        else this.receiveRequest(side, line, rqid);
        return;
      }
      this.frames?.[side].push(line);
    } else if (type === 'end') {
      this.end = JSON.parse(lines.slice(1).join('\n'));
    } else if (type === 'error') {
      this.crash = lines.slice(1).join('\n');
      for (const side of SIDES) this.frames?.[side].push('|error|The battle crashed. Nothing after this point is the simulator\'s.');
    }
  }

  receiveRequest(side, line, rqid) {
    const request = JSON.parse(line.slice(9));
    request.rqid = rqid;
    const json = JSON.stringify(request);
    this.players[side] = { rqid, request: json, isWait: request.wait ? 'cantUndo' : false, choice: '' };
    this.frames?.[side].push(`|request|${json}`);
  }

  /** Writes to the stream and returns the new lines each side sees. */
  async write(text) {
    this.frames = { p1: [], p2: [] };
    try {
      await this.stream.write(text);
      return this.frames;
    } finally {
      this.frames = null;
    }
  }

  /**
   * `RoomBattle.choose`. `data` is what the client sends after `/choose `:
   * `choice|rqid`, where the live client follows the request's id with a
   * dot and a tag of its own (`14.0b04652d1974e37f`); the id is the part
   * before it.
   */
  async choose(side, data) {
    const [choice, tagged] = String(data).split('|', 2);
    const rqid = tagged?.split('.')[0];
    const player = this.players[side];
    if (player.isWait !== false && player.isWait !== true) {
      return only(side, `|error|[Invalid choice] There's nothing to choose`);
    }
    const allWait = SIDES.every(s => !!this.players[s].isWait);
    if (allWait || (rqid && rqid !== `${player.rqid}`)) {
      return only(side, '|error|[Invalid choice] Sorry, too late to make a different move; the next turn has already started');
    }
    player.isWait = true;
    player.choice = choice;
    return this.write(`>${side} ${choice}`);
  }

  /** `RoomBattle.undo`. */
  async undo(side, data = '') {
    const rqid = String(data).split('|', 2)[1]?.split('.')[0];
    const player = this.players[side];
    if (player.isWait !== true) return only(side, `|error|[Invalid choice] There's nothing to cancel`);
    const allWait = SIDES.every(s => !!this.players[s].isWait);
    if (allWait || (rqid && rqid !== `${player.rqid}`)) {
      return only(side, '|error|[Invalid choice] Sorry, too late to cancel; the next turn has already started');
    }
    player.isWait = false;
    player.choice = '';
    return this.write(`>${side} undo`);
  }

  /** What a player sees on joining: the room log for their channel. */
  scrollback(side) {
    return extractChannelMessages(this.log.join('\n'), [CHANNEL[side]])[CHANNEL[side]];
  }

  /** The side's pending request, as the server re-sends it on join. */
  request(side) {
    const r = this.players[side].request;
    return r ? `|request|${r}` : null;
  }

  summary() {
    const battle = this.battle;
    return {
      formatid: battle.format.id,
      players: battle.sides.map(s => s.name),
      turn: battle.turn,
      ended: battle.ended,
      winner: battle.winner || null,
      inputLog: battle.inputLog.join('\n'),
    };
  }

  /**
   * The battle as the server writes it on `end` (`logData` in `room-battle.ts`):
   * input log and the channel -1 room log, the shape `verify-branch.mjs` reads.
   */
  exportLog() {
    const battle = this.battle;
    return {
      ...this.summary(),
      inputLog: battle.inputLog.slice(),
      log: extractChannelMessages(this.log.join('\n'), [-1])[-1],
      seed: battle.prngSeed,
      end: this.end,
    };
  }
}

const only = (side, line) => ({ p1: [], p2: [], [side]: [line] });

const sessions = new Map();
let nextKey = 0;

function session(key) {
  const s = sessions.get(key);
  if (!s) throw new Error(`no battle ${key} - it was closed, or the page was reloaded`);
  return s;
}

function opened(key, s) {
  const out = { key, ...s.summary(), sides: {} };
  for (const side of SIDES) out.sides[side] = { scrollback: s.scrollback(side), request: s.request(side) };
  return out;
}

/** Starts a battle from a complete input log - a branch prefix, or a saved branch after a reload. */
export async function open(inputLog) {
  const lines = inputLogLines(inputLog);
  if (!lines.some(l => l.startsWith('>start '))) throw new Error('input log has no >start line');
  const s = new Session();
  for (const line of lines) await s.write(line);
  if (!s.battle) throw new Error('the input log started no battle');
  // A side that had already chosen when the log was saved is waiting again.
  for (const [i, side] of SIDES.entries()) {
    if (s.players[side].isWait === false && s.battle.sides[i]?.isChoiceDone?.()) s.players[side].isWait = true;
  }
  return register(s);
}

function register(s) {
  const key = ++nextKey;
  sessions.set(key, s);
  return opened(key, s);
}

/** Cuts a recorded input log at the start of `turn`, reseeds the rest, and opens it. */
export async function branch(inputLog, turn, { seed = true, source = null } = {}) {
  const projection = await playableClosed(inputLog, source);
  inputLog = projection.inputLog;
  const cut = await truncateAtTurn(inputLog, Number(turn), { reseed: seed });
  if (cut.turn !== Number(turn)) throw new Error(`the recording does not reach turn ${turn}`);
  if (cut.ended) throw new Error(`the battle ended before turn ${turn} (it lasted ${cut.turn} turns)`);
  if (!cut.awaitingChoice) throw new Error(`turn ${turn} does not start with both sides choosing a move`);
  if (cut.errors.length) throw new Error(`the recording does not replay cleanly: ${cut.errors[0]}`);
  const result = await open(cut.inputLog);
  return { ...result, placeholders: projection.placeholders, from: { turn: cut.turn, seed: cut.seed, kept: cut.kept } };
}

// Keep both private requests, while the one visible battlefield receives
// the simulator's full channel. A forced replacement can skip either player.
function workspaceView(key, from = 0) {
  const s = session(key);
  return {
    ...s.summary(),
    actor: s.battle.ended ? null : SIDES.find(id => s.players[id].isWait === false),
    requests: SIDES.map(id => s.request(id)),
    lines: extractChannelMessages(s.log.slice(from).join('\n'), [-1])[-1],
  };
}

async function workspacePlay(key, command, side, arg) {
  const s = session(key);
  const turn = s.battle.turn;
  if (command === 'choose' && atDecision(s)) await s.write('>reseed ' + freshSeed());
  const from = s.log.length;
  const result = await ({ choose, undo, forfeit })[command](key, side, arg);
  if (s.battle.turn !== turn && rng.snapshot(s.battle).rules.length) {
    rng.clear(s.battle, 'all', '>rng clear all');
  }
  const state = workspaceView(key, from);
  state.errors = result.frames[side].filter(line => line.startsWith('|error|'));
  return state;
}

export async function choose(key, side, data) {
  const s = session(key);
  const frames = await s.choose(side, data);
  return { frames, ...s.summary() };
}

export async function undo(key, side, data) {
  const s = session(key);
  const frames = await s.undo(side, data);
  return { frames, ...s.summary() };
}

/** `/forfeit`: the server ends the battle for the side that asked. */
export async function forfeit(key, side) {
  const s = session(key);
  const frames = await s.write(`>forcelose ${side}`);
  return { frames, ...s.summary() };
}

// ---------------------------------------------------------------------- /rng

const escapeHTML = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#039;').replace(/\//g, '&#x2f;');

/**
 * What `rng-command.js`'s handlers need of the server's chat layer: they throw
 * `Chat.ErrorMessage` and escape with `Chat.escapeHTML`, both at call time.
 */
globalThis.Chat = globalThis.Chat || {
  ErrorMessage: class ErrorMessage extends Error {
    constructor(message) { super(message); this.name = 'ErrorMessage'; }
  },
  escapeHTML,
};

/**
 * `/rng <target>` in a branch, run by the very handler the server runs
 * (`commands.rng` in `rng-command.js`) against the branch's battle.
 *
 * `roomids` are the branch's rooms, the asking one first. The handler's room is
 * the asking one; its replies are what the server would send that room, and its
 * `|queryresponse|` pushes go to the page as global messages, as a connection's do.
 */
export async function rngCommand(key, target, roomids) {
  const s = session(key);
  const room = { roomid: roomids[0], battle: { stream: { battle: s.battle } }, users: {} };
  const out = { room: [], global: [] };
  const context = {
    requireRoom: () => room,
    sendReply: text => out.room.push(String(text)),
    sendReplyBox: html => out.room.push(`|html|<div class="infobox">${html}</div>`),
    errorReply: text => out.room.push(`|error|${text}`),
  };
  const connection = { send: line => out.global.push(String(line)), inRooms: new Set([room.roomid]) };
  const user = { id: 'encoreable', name: 'Encoreable', connections: [connection] };
  try {
    rng.commands.rng.call(context, String(target || ''), room, user, connection);
  } catch (err) {
    if (err && err.name === 'ErrorMessage') out.room.push(`|error|${err.message}`);
    else throw err;
  }
  return { ...out, ...s.summary() };
}

/** Both sides' scrollback and pending request, for re-showing an open branch. */
export function view(key) {
  return opened(key, session(key));
}

export function exportLog(key) {
  return session(key).exportLog();
}

export async function close(key) {
  const s = sessions.get(key);
  if (!s) return false;
  sessions.delete(key);
  try { await s.stream.writeEnd(); } catch {}
  return true;
}

/**
 * Re-simulates an input log in a fresh battle - `resimulate` in
 * `scripts/local-replay.mjs`, line for line, so the two can be compared byte
 * for byte.
 */
export async function resim(inputLog) {
  checkLog(inputLog);
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  await stream.write(inputLog);
  const battle = stream.battle;
  if (!battle) throw new Error('re-simulation produced no battle');
  const result = {
    debugLog: battle.getDebugLog(),
    inputLog: battle.inputLog.join('\n'),
    ended: battle.ended,
    turns: battle.turn,
    seed: battle.prngSeed,
  };
  await stream.writeEnd();
  await drain;
  return result;
}

// ------------------------------------------------------------ reconstruction

/** The command's `resimulate` (`scripts/local-reconstruct.mjs`): both channel views. */
async function resimulateViews(inputLog) {
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  for (const line of inputLogLines(inputLog)) await stream.write(line);
  const battle = stream.battle;
  const channels = extractChannelMessages([...battle.log].join('\n'), [-1, 0, 1, 2]);
  stream.destroy?.();
  await Promise.race([drain, Promise.resolve()]);
  return { channels, omniscient: channels[-1], p1: channels[1], p2: channels[2], turns: battle.turn };
}

const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#039;');

/** A replay's log in the one shape `replay-source.mjs` reads a replay from: a saved page. */
export function replayPage(log) {
  return `<!doctype html>\n<script type="text/plain" class="battle-log-data">${escapeHtml(log).replace(/\//g, '\\/')}</script>\n`;
}

/** A team as `{ packed }` (the teambuilder's form) or `{ text }` (an export). */
function packTeam(team) {
  if (!team) return null;
  if (team.packed) return team.packed;
  if (team.text) return Teams.pack(Teams.import(team.text));
  return null;
}

/**
 * Rebuilds a replay into a recording: `runOne` in `scripts/local-reconstruct.mjs`
 * for a replay source, rung S4, without the printing.
 *
 * @param source  `{ name, html }` a saved replay page, or `{ name, log }` a replay's log; `replay`
 *                beside either is its id on replay.pokemonshowdown.com, which a saved page
 *                otherwise names itself
 * @param teams   `[p1, p2]`, each `{ packed }`, `{ text }` or null - a team may sit on either side
 * @param infer   null, 'p1', 'p2' or 'both': whose Stat Points are worked out from the replay
 */
export async function reconstructReplay({ source: input, teams = [null, null], explicitSides = false, infer = null, sampleSeed = 1, maxProbes = 4000, threads, onProgress } = {}) {
  const name = String(input.name || 'replay').replace(/[\\/]/g, '_').replace(/(\.html)?$/i, '.html');
  const file = `/sources/${name}`;
  fs.writeFileSync(file, input.html ?? replayPage(input.log));
  try {
    const source = loadSource(file);
    const inferred = infer === 'both' ? ['p1', 'p2'] : infer ? [infer] : [];
    const observed = source.lines;
    const channel = channelOf(observed);

    const supplied = i => !inferred.includes(`p${i + 1}`);
    const suppliedTeams = teams.map(packTeam);
    let packedTeams = (explicitSides ? suppliedTeams : teamsForSides(observed, suppliedTeams))
      .map((packed, i) => alignedTeam(source, packed, i, supplied(i)));
    for (const i of [0, 1]) {
      if (supplied(i) && !packedTeams[i]) {
        throw new Error(`No team for p${i + 1} (${source.players[i]}). Supply its team or infer its sets.`);
      }
    }

    const problems = [];
    for (const [i, sheet] of (source.sheets || []).entries()) {
      if (!supplied(i) || !packedTeams[i]) continue;
      const found = sheet ? crossCheckSheet(sheet, packedTeams[i]) : crossCheckLog(observed, `p${i + 1}`, source.formatid, packedTeams[i]);
      for (const p of found) problems.push(`p${i + 1} ${p}`);
    }
    const statedMax = maxHpFromLog(observed);
    for (const [i, packed] of packedTeams.entries()) {
      if (supplied(i) && packed) problems.push(...suppliedHpProblems(source.formatid, packed, `p${i + 1}`, statedMax));
    }
    if (problems.length) throw new Error(`the team does not match the replay:\n${problems.join('\n')}`);

    const started = Date.now();
    let built;
    let inference = null;
    let inferenceSource = null;
    const readOffLog = [false, false];
    if (inferred.length) {
      const sets = [0, 1].map((i) => {
        readOffLog[i] = !supplied(i) && !source.sheets?.[i];
        if (supplied(i)) return Teams.unpack(packedTeams[i]);
        if (source.sheets?.[i]) return withLogIdentity(setsFromSheet(source.sheets[i]), observed, `p${i + 1}`, source.formatid);
        return setsFromLog(observed, `p${i + 1}`, source.formatid, { standIn: true, channel }).sets;
      });
      inferenceSource = {
        formatid: source.formatid, sets, known: [supplied(0), supplied(1)], playerNames: source.players,
        observed, channel, sampleSeed, battleDate: source.battleDate, usageFormat: source.usageFormat,
      };
      inference = await inferSpreads({ ...inferenceSource, onProgress, ...searchOptions(sets, threads), maxProbes, deadline: started + INFER_MS, sources: true });
      built = inference.built;
      if (inference.complete && !readOffLog.some(Boolean)) {
        const { subs, variants, turns } = built.pins;
        inferenceSource.pinDice = { subs, variants, turns: Object.fromEntries(Object.keys(subs).map(i => [i, turns[i]])) };
      }
      packedTeams = playerOptionsFromInputLog(built.inputLog).map(p => p.team);
    } else {
      built = await reconstruct({
        formatid: source.formatid, packedTeams, playerNames: source.players, observed, channel,
        seed: null, seedPlan: null, sampleSeed, maxProbes, threads,
      });
    }
    const seconds = (Date.now() - started) / 1000;

    const replayed = await resimulateViews(built.inputLog);
    const selfConsistent = battleLines(replayed.omniscient).join('\n') === battleLines(built.log).join('\n');
    const r = built.report;
    const proof = verifiedReplay(observed, replayed.channels[channel]);
    const complete = (inference?.complete ?? r.complete) && proof.match && selfConsistent;
    if (!selfConsistent) throw new Error('The reconstructed choices did not replay consistently.');
    if (inference) inference.complete = complete;
    const [p1team, p2team] = unpackTeams(packedTeams);
    return {
      ok: complete && selfConsistent,
      selfConsistent,
      seconds,
      report: {
        complete, turns: r.turns, verifiedThroughTurn: r.verifiedThroughTurn, verifiedOpening: proof.opening, winner: r.winner,
        forcedDraws: r.forcedDraws, drawsSeen: r.drawsSeen, variantsUsed: r.variantsUsed, backtracks: r.backtracks,
        notes: r.notes, diffs: r.diffs.slice(0, 3),
      },
      readOffLog,
      recording: {
        reconstructed: true,
        reconstructedFrom: input.name || name,
        rung: 's4',
        verifiedThroughTurn: r.verifiedThroughTurn, verifiedOpening: proof.opening,
        complete,
        sampleSeed,
        winner: r.winner,
        seed: built.seed,
        turns: r.turns,
        p1: source.players[0],
        p2: source.players[1],
        bestOf: bestOfFromLog(observed, input.replay || source.replayId) || undefined,
        p1team,
        p2team,
        inference: inference ? inferenceRecord(inference, inferred, null, inferenceSource) : undefined,
        teamEvidence: teamEvidence(source, packedTeams, [supplied(0), supplied(1)], channel),
        inputLog: built.inputLog,
        log: built.log,
        format: baseFormat(source.formatid),
        battleDate: source.battleDate,
        usageFormat: source.usageFormat,
        timestamp: new Date().toISOString(),
      },
    };
  } finally {
    fs.memory.delete(file);
  }
}

// ---------------------------------------------------------------- Stat Points

/**
 * A recording's inference narrowed by the other games of its best-of set that
 * the store holds (`combineGames` in `infer.mjs`). Nothing is stored: each
 * recording keeps its own game's, and a game opened later combines afresh.
 *
 * @param game    a recording's `recording` name, `bestOf`, `complete`, `p1`, `p2`, `format` and `inference`
 * @param others  the same, for every other recording of its set
 */
export function combineSet(game, others) {
  return combineGames(game, others);
}

/** Per open panel, per Pokemon id: what survives for it, and each stat's values across it. */
const panels = new Map();
let nextPanel = 0;

// An unnamed stat edit sees only the union of possible spreads. Many
// natures have identical packed constraints. Keep the first of each
// group for the picker's tie order, and all names for named checks.
function panelChoices(kn, packed) {
  if (!kn.natures) return kn;
  const seen = new Set();
  const natures = new Map();
  for (const [name, sub] of kn.natures) {
    const key = JSON.stringify(packed.natures[name]);
    if (seen.has(key)) continue;
    seen.add(key);
    natures.set(name, sub);
  }
  return natures.size === 1 ? natures.values().next().value : { ...kn, natures };
}

// The editor and sliders ask for the same projection in separate worker
// messages. Keep one immutable reading per slot until this session closes.
function panelData(current, p) {
  const cache = current.projections ||= new Map();
  const packed = JSON.stringify(p.knowledge);
  const old = cache.get(p.id);
  if (old?.packed === packed) return old;
  const named = unpackKnowledge(p.knowledge);
  const kn = panelChoices(named, p.knowledge);
  const data = { packed, kn, named, all: valuesOfKnowledge(kn) };
  cache.set(p.id, data);
  return data;
}

/**
 * What the Stat Point panel of a branch shows, for every Pokemon of both
 * teams in team order: its stats at each Stat Point for each forme it can
 * take, the spread its battle uses, and - for one whose Stat Points were
 * inferred - each stat's possible values and range, the spread Pin a Pokemon
 * opens on, how far each stat goes from there with nothing else moving, and whether the
 * battle's spread is still one of them: its own game always allows it, the
 * other games of a set combined with it need not.
 *
 * @param inference  a recording's `inference` block, combined with its set's or not, or null
 *                   when both teams were known
 */
export function spreadPanel(key, inference) {
  const current = session(key);
  const battle = current.battle;
  const training = trainingFor(battle.format.id);
  const handle = ++nextPanel;
  const byId = new Map((inference?.pokemon || []).map(p => [p.id, p]));
  const inferredSides = new Set(inference?.inferred || []);
  const pokemon = [];
  for (const [s, side] of battle.sides.entries()) {
    for (const [i, set] of side.team.entries()) {
      const id = `p${s + 1}:${i}`;
      const species = battle.dex.species.get(set.species || set.name);
      const nature = battle.dex.natures.get(set.nature || 'Serious');
      const mega = battle.dex.items.get(set.item).megaStone?.[species.baseSpecies];
      const stats = {};
      for (const forme of [species, mega && battle.dex.species.get(mega)].filter(f => f?.exists)) {
        stats[forme.name] = Object.fromEntries(STAT_IDS.map(stat => [stat, Array.from({ length: training.cap + 1 }, (_, sp) =>
          (stat === 'hp' && forme.maxHP) || battle.statModify(forme.baseStats, { ...set, evs: { ...set.evs, [stat]: sp } }, stat))]));
      }
      const used = Object.fromEntries(STAT_IDS.map(x => [x, Number(set.evs?.[x]) || 0]));
      const entry = { id, side: `p${s + 1}`, name: set.name || species.name, species: species.name, nature: nature.name, stats, used };
      const p = byId.get(id);
      if (training.evs) Object.assign(entry, { training, usedIVs: set.ivs });
      if (p?.knowledge?.kind === 'evs') {
        const kn = p.knowledge;
        const sliders = evSliders(kn), { values } = sliders;
        panels.set(`${handle}|${id}`, sliders);
        const usedFits = acceptsEVs(kn, used, nature.name, set.ivs);
        // The six marginal minima need not share a nature.
        const spread = usedFits ? used : sliders.move(used, 'hp', values.hp[0])?.spread || used;
        Object.assign(entry, {
          inferred: true, spreads: p.spreads, ranges: p.stats, ivRanges: p.ivs, values,
          spread, reach: sliders.reach(spread), usedFits,
        });
      } else if (p?.knowledge) {
        const { kn, named, all } = panelData(current, p);
        const values = Object.fromEntries(Object.entries(all.values)
          .map(([s, mask]) => [s, [...mask.keys()].filter(v => mask[v])]));
        panels.set(`${handle}|${id}`, { kn, named, values });
        const spread = typicalSpread(kn, species.baseStats, nature, all.values) || used;
        Object.assign(entry, {
          inferred: true, spreads: p.spreads, ranges: rangesOfValues(all.values), grids: all.grids,
          values, typical: spread, spread, reach: spreadReachable(kn, values, spread), usedFits: containsSpread(named, used, nature.name),
        });
      } else if (inferredSides.has(entry.side)) {
        // A recording made before what survives was kept with it.
        Object.assign(entry, { inferred: true, unrecorded: true, spread: used });
      } else {
        entry.spread = used;
      }
      pokemon.push(entry);
    }
  }
  return { handle, pokemon };
}

/**
 * One stat of a pin moved: `stat` to `value`, the others kept where `current` has
 * them if that spread survives, and otherwise moved to the nearest one that
 * does.
 */
export function spreadMove(handle, id, stat, value, current) {
  const panel = panels.get(`${handle}|${id}`);
  if (!panel) throw new Error(`no Stat Point panel for ${id}`);
  if (panel.move) return panel.move(current, stat, Number(value));
  const wanted = { ...current, [stat]: Number(value) };
  const kn = current.nature ? panel.named : panel.kn;
  const found = containsSpread(kn, wanted) ? wanted : spreadAt(kn, stat, Number(value), current, panel.values);
  if (!found) return null;
  const spread = Object.fromEntries(STAT_IDS.map(s => [s, found[s]]));
  return { spread, reach: spreadReachable(panel.kn, panel.values, spread) };
}

export function spreadPanelClose(handle) {
  for (const k of [...panels.keys()]) if (k.startsWith(`${handle}|`)) panels.delete(k);
  return true;
}

// --------------------------------------------------------------- team editor

const STAT_LABELS = ['HP', 'Atk', 'Def', 'SpA', 'SpD', 'Spe'];

/** Ordinary Showdown exports, with all six Stat Points explicit. */
function teamText(team) {
  return team.map(set => Teams.exportSet({ ...set, nature: set.nature || 'Serious', dynamaxLevel: undefined })
    .replace(/^EVs:.*\n/gm, '')
    .replace(/^[A-Za-z]+ Nature/m, `EVs: ${STAT_IDS.map((s, i) => `${set.evs?.[s] || 0} ${STAT_LABELS[i]}`).join(' / ')}\n$&`))
    .join('\n').trim();
}

/**
 * Evidence stays separate from the concrete set used to rebuild a battle.
 * Old inferred recordings did not keep which non-stat fields were assumed;
 * those fields are unknown here, rather than presenting a stand-in as a fact.
 */
function evidenceText(current, teams, inference, read, training) {
  const named = (table, value) => value ? Dex[table].get(value).name || value : value;
  return teams.map((team, side) => team.map((set, i) => {
    const p = inference?.pokemon?.find(p => p.id === `p${side + 1}:${i}`);
    const inferred = inference?.inferred?.includes(`p${side + 1}`);
    const known = read?.[side]?.[i];
    if (known?.species === null || p?.species === null) {
      return `${set.name || 'Unseen ' + (i + 1)} · Unknown species\nNever sent out. The entire set is unknown.`;
    }
    const ranges = p?.knowledge?.kind === 'evs' ? p.stats
      : p?.knowledge ? rangesOfValues(panelData(current, p).all.values) : null;
    const name = known?.maskedForm || (set.name && set.name !== set.species ? `${set.name} (${set.species})` : set.species);
    const stat = (s, iv = false) => {
      const r = (iv ? p?.ivs : ranges)?.[s];
      return r ? r.min === r.max ? `${r.min}` : `${r.min}-${r.max}` : inferred ? '?' : String(iv ? set.ivs?.[s] ?? 31 : set.evs?.[s] || 0);
    };
    const trainingLine = (iv = false) => {
      const cap = iv ? training.ivCap : training.cap;
      const row = iv ? p?.ivs : ranges;
      if (training.evs && inferred && STAT_IDS.every(s => row?.[s]?.count === cap + 1)) {
        return `0–${cap} per stat${iv ? '' : ' (up to ' + training.budget + ' total)'}`;
      }
      return STAT_IDS.map((s, i) => `${stat(s, iv)} ${STAT_LABELS[i]}`).join(' / ');
    };
    const item = known ? known.item : inferred ? null : set.item;
    const ability = known ? known.ability : inferred ? null : set.ability;
    const nature = known ? known.nature : inferred ? null : set.nature;
    const natures = training.evs && p?.natures?.length < Dex.natures.all().length ? p.natures : null;
    const possible = natures?.length > 6 ? `${natures.length} candidates` : natures?.join(' / ');
    const natureLine = nature ? `${named('natures', nature)} Nature`
      : natures?.length === 1 ? `${natures[0]} Nature (inferred)`
      : possible ? `Unknown Nature (${possible})` : 'Unknown Nature';
    const moves = known ? known.moves : inferred ? [] : set.moves;
    const initial = STAT_IDS.flatMap((s, i) => {
      const r = p?.initialStats?.[s];
      if (!r) return [];
      const total = r.count < r.max - r.min + 1 ? ` (${r.count} values)` : '';
      return [`${STAT_LABELS[i]} ${r.min === r.max ? r.min : r.min + '–' + r.max}${total}`];
    });
    const show = (table, field, choices) => {
      if (field != null) return named(table, field) || 'None';
      if (!choices?.length) return 'Unknown';
      const options = choices.length > 6 ? `${choices.length} candidates`
        : choices.map(v => named(table, v) || 'None').join(' / ');
      return choices.length === 1 ? `${options} (inferred)` : `Unknown (${options})`;
    };
    return [
      `${name} @ ${show('items', item, p?.items)}`,
      `Ability: ${show('abilities', ability, p?.abilities)}`, ...(set.shiny ? ['Shiny: Yes'] : []),
      ...(training.tera ? [`Tera Type: ${show('types', inferred ? known?.teraType : set.teraType, p?.teraTypes)}`] : []),
      `${training.evs ? 'EVs' : 'Stat Points'}: ${trainingLine()}`,
      ...(training.evs ? [`IVs: ${trainingLine(true)}`] : []),
      ...(initial.length ? [`Initial stats narrowed to ${initial.join(' / ')}`] : []),
      natureLine, ...Array.from({ length: 4 }, (_, j) => `- ${named('moves', moves?.[j]) || 'Unknown'}`),
    ].join('\n');
  }).join('\n\n'));
}

export function teamEditor(key, inference = null, evidence = null, read = null) {
  const s = session(key);
  const training = trainingFor(s.battle.format.id);
  // side.team retains the full six, including the two left at team preview.
  const teams = s.battle.sides.map(side => side.team);
  return {
    turn: s.battle.turn, players: s.battle.sides.map(side => side.name), formatid: s.battle.format.id,
    token: s.battle.inputLog.join('\n'), teams: teams.map(teamText),
    ...(inference?.source ? { sets: teams.map(team => team.map(set => teamText([set]))) } : {}),
    training, hiddenRoster: inference?.pokemon.some(p => p.species === null),
    evidence: evidence || evidenceText(s, teams, inference, read, training),
  };
}

/** Reject range syntax before Teams.import can silently truncate it with parseInt. */
function parseEditedTeam(text, original, side, replaceable = []) {
  // Teams.import splits a stat on one literal space and expects ': '. Give it
  // exactly that syntax after accepting user whitespace, never a lossy variant.
  const normalized = String(text).replace(/\r/g, '').split('\n').map(raw => {
    const line = raw.trim().replace(/^Stat Points:/, 'EVs:');
    const m = /^(EVs|IVs):[ \t]*(.*)$/.exec(line);
    return m ? `${m[1]}: ${m[2].split('/').map(s => s.trim().replace(/\s+/g, ' ')).join(' / ')}` : line;
  }).join('\n');
  for (const block of normalized.trim().split(/\n\s*\n/)) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    for (const line of lines.slice(1)) {
      if (/^(EVs|IVs):/.test(line)) {
        const stats = line.slice(line.indexOf(':') + 1).trim().split('/');
        if (stats.some(s => !/^\d+\s+(HP|Atk|Def|SpA|SpD|Spe)$/i.test(s.trim()))) {
          throw new Error(`${side}: enter exact Stat Points.`);
        }
      } else if (!/^((Ability|Pokeball|Hidden Power|Tera Type): .+|Level: \d+|Shiny: Yes|Happiness: \d+|[A-Za-z]+ Nature|- .+)$/.test(line)) {
        throw new Error(`${side}: unrecognised team line: ${line}`);
      }
      if (/^(Ability: Unknown|Unknown Nature|- Unknown)$/i.test(line)) {
        throw new Error(`${side}: replace Unknown with a concrete choice before importing.`);
      }
    }
    if (!lines.some(l => /^[A-Za-z]+ Nature$/.test(l)) || !lines.some(l => l.startsWith('Ability: '))) {
      throw new Error(`${side}: include an ability and a nature for each Pokémon.`);
    }
  }
  const team = Teams.import(normalized);
  if (!team || team.length !== original.length || team.some((set, i) =>
    !replaceable.includes(`${side}:${i}`) && (set.species !== original[i].species ||
      (set.name || set.species) !== (original[i].name || original[i].species)))) {
    throw new Error(`${side}: keep the same Pokémon, nicknames and team order; edit their sets.`);
  }
  return team;
}

function editedTeam(text, original, formatid, side, replaceable) {
  const team = parseEditedTeam(text, original, side, replaceable);
  const problems = new TeamValidator(formatid).validateTeam(team);
  if (problems?.length) throw new Error(`${side}: ${problems.join('\n')}`);
  return Teams.pack(team);
}

export async function conditionReplay(inference, { id, evs, text }, { threads = 2, maxProbes = 4000 } = {}) {
  const { source } = inference;
  const entry = inference.pokemon.find(p => p.id === id);
  if (!source || !entry?.knowledge) throw new Error('This analysis has no replay inputs for that Pokémon.');
  const side = entry.side;
  const s = Number(side[1]) - 1;
  const i = Number(id.split(':')[1]);
  const original = source.sets[s][i];
  const { formatid } = source;
  const training = trainingFor(formatid);
  const contradicted = message => ({ status: 'contradicted', message });
  let sets = source.sets;
  let nature = null;
  let ivs = null;
  if (text !== undefined) {
    const [set] = parseEditedTeam(text, [original], side, original.boxes?.species === 'assumed' ? [`${side}:0`] : []);
    const problems = new TeamValidator(formatid).validateSet(set, {});
    if (problems?.length) throw new Error(problems.join('\n'));
    evs = fullEvs(set.evs);
    nature = training.evs ? set.nature : canonicalNatureName(set.nature);
    ivs = set.ivs;
    const boxes = original.boxes;
    const certainMoves = original.moves.filter(m => ![...(boxes?.standIns || []), ...(boxes?.assumedMoves || [])].some(x => Dex.toID(x) === Dex.toID(m)));
    const dex = Dex.forFormat(formatid);
    const moveId = m => dex.moves.get(m).id || Dex.toID(m);
    const moves = new Set(set.moves.map(moveId));
    const differs = stat => Dex.toID(set[stat]) !== Dex.toID(original[stat]);
    if (((!boxes || boxes.item === 'read') && differs('item')) ||
      ((!boxes || boxes.ability !== 'assumed') && differs('ability')) ||
      (boxes?.teraType === 'read' && differs('teraType')) ||
      (original.nature && nature !== canonicalNatureName(original.nature)) ||
      certainMoves.some(m => !moves.has(moveId(m))) || (!boxes && moves.size !== certainMoves.length)) {
      return contradicted('The set conflicts with the original team evidence.');
    }
    const fixed = sets[s].filter((other, j) => i !== j && other.boxes?.item !== 'assumed');
    const itemProblems = itemClauseProblems(formatid, [...fixed, set]);
    if (itemProblems?.length) return contradicted(itemProblems.join(' '));
    sets = sets.map((team, t) => t === s ? team.map((other, j) => j === i ? set : other) : team);
  }
  if (training.evs ? !acceptsEVs(evKnowledge(training), evs, nature, ivs) : !legalSpread(evs)) {
    throw new Error(`Choose whole numbers from 0 to ${training.cap} with at most ${training.budget} ${training.evs ? 'EVs' : 'Stat Points'} total.`);
  }
  if (inference.complete && !(training.evs ? acceptsEVs(entry.knowledge, evs, nature, ivs)
    : containsSpread(unpackKnowledge(entry.knowledge), evs, nature))) {
    return contradicted('This spread is outside the original analysis’s kept possibilities.');
  }

  const started = Date.now();
  const pin = { id, evs };
  if (training.evs && text === undefined) pin.seeds = evSeeds(entry.knowledge, evs, entry.used.nature, entry.usedIVs);
  const originals = new Map(inference.pokemon.map(p => [p.id, p]));
  const dex = Dex.forFormat(formatid);
  const pinStart = !training.evs && text === undefined && maxProbes > 0 && inference.complete && !inference.combined &&
    sets.every((team, s) => team.every((m, i) => {
      const p = originals.get(`p${s + 1}:${i}`);
      return m.nature && !m.boxes && !couldDisguise(dex, m) && (source.known[s] || (p?.knowledge && legalSpread(p.used)));
    })) ? originals : null;
  const result = await inferSpreads({
    ...source, sets, ...searchOptions(sets, threads), pinStart, pin, maxProbes, deadline: started + INFER_MS,
  });
  if (!result.complete) {
    if (result.stop === 'impossible' && result.pokemon.some(p => !p.spreads)) {
      return contradicted('The simulator’s evidence rules out this pin.');
    }
    return { status: 'unverified', message: `No replay witness found. The search stopped at ${result.stop}.` };
  }
  if (!sameSpread(result.picks[s][i], evs)) throw new Error('The replay witness did not keep the pinned spread.');
  const pokemon = result.pokemon.filter(p => p.id !== id).map(p => {
    const kn = result.knowledge.get(p.id);
    const original = originals.get(p.id)?.knowledge;
    if (training.evs) {
      if (original && inference.complete) intersectEVs(kn, original);
      return { id: p.id, ranges: kn.known ? Object.fromEntries(STAT_IDS.map(stat =>
        [stat, { min: p.used[stat], max: p.used[stat] }])) : evSummary(kn).stats, knowledge: kn };
    }
    if (original && inference.complete) {
      const base = unpackKnowledge(original);
      intersectKnowledge(kn, maskKeys(base.keys), base.dom, base.ties, base.natures);
    }
    return { id: p.id, ranges: rangesOfValues(valuesOfKnowledge(kn).values), knowledge: packKnowledge(kn) };
  });
  if (pokemon.some(p => STAT_IDS.some(stat => !p.ranges[stat]))) {
    return contradicted('This pin leaves no spread consistent with the original evidence for another Pokémon.');
  }
  return { status: 'witnessed', pokemon };
}

// A changed team sheet is expected; every battle event still has to match.
const historyLines = log => battleLines(log).filter(l => !l.startsWith('|showteam|'));

// The previous play supplies the positions. Ask the same evidence reader
// used for inference which rolls fit the new stats, holding all other sets
// fixed. Keep the simulator cache only while editing this exact branch.
let lastEdit;
async function repairRolls({ token, edited, observed, packedTeams, originalTeams, formatid }) {
  // An EV has several values for one stat, and its evidence is read elsewhere.
  if (trainingFor(formatid).evs) return null;
  const dex = Dex.forFormat(formatid);
  const knowledge = new Map();
  // Use the simulator's normalized names, including formes.
  const old = unpackTeams(originalTeams);
  for (const [s, team] of unpackTeams(packedTeams).entries()) {
    for (const [i, set] of team.entries()) {
      const original = old[s][i];
      // Showdown's validator fills a species' fixed gender on import.
      original.gender ||= dex.species.get(original.species).gender;
      if (couldDisguise(dex, set) || Teams.pack([{ ...set, evs: original.evs }]) !== Teams.pack([original])) return null;
      const same = sameSpread(fullEvs(set.evs), fullEvs(original.evs));
      const kn = freshKnowledge(set, same);
      if (!same) pinKnowledge(kn, set.evs);
      knowledge.set(`p${s + 1}:${i}`, kn);
    }
  }
  if (lastEdit?.token !== token) lastEdit = { token, simCache: new Map() };
  const pass = await evidencePass({
    inputLog: token, observed, channel: 0, knowledge, exact: true, cache: new Map(), simCache: lastEdit.simCache,
  });
  if (!pass.cutoff && pass.recs.some(r => !r.keys.length || FLAT.some(stat => !r.flat[stat].includes(1)))) {
    return { report: { complete: false, stop: 'incompatible with the other fixed sets' } };
  }
  if (!pass.rolls?.size) return null;
  const lines = inputLogLines(edited);
  lines.splice(lines.findIndex(l => l.startsWith('>player ')), 0, rng.atLine(Object.fromEntries(pass.rolls)));
  return { proposal: lines };
}

export async function rebuildEdit(options) {
  if (options.edited && options.maxProbes > 0) {
    const repaired = await repairRolls(options);
    if (repaired) return repaired;
  }
  const { inputLog, report } = await reconstruct(options);
  return { inputLog, report };
}

// A proposed dice repair gets exactly the same history check as the
// original dice. Only a verified session can become a playable branch.
async function tryEdit(inputLog, battle, target, checkCurrent) {
  const probe = new Session();
  // Count every request, but only the last for each player will be sent.
  // Any rejected choice goes back through the ordinary branch checks.
  probe.pendingRequests = {};
  let retained = false;
  try {
    const lines = inputLogLines(inputLog);
    let at = 0;
    for (const line of lines) {
      await probe.stream.write(line);
      at++;
      if (probe.battle?.turn >= battle.turn) break;
    }
    const matches = !probe.crash && probe.battle?.turn === battle.turn &&
      !firstDivergence(target, historyLines(extractChannelMessages(probe.log.join('\n'), [0])[0]));
    if (!matches) return null;
    // This is already a live branch at the cut. Replay again only when
    // truncation would rewrite the prefix or has errors to diagnose.
    const first = lines.findIndex(l => /^>p[1-4] /.test(l));
    if (!probe.invalid && first >= 0 && !probe.battle.ended &&
        probe.battle.sides.every(side => side.requestState === 'move' && !side.isChoiceDone()) &&
        !lines.some(l => /^>p[1-4] .*\bdefault\b/.test(l)) &&
        trimPins(lines.slice(0, at), rng.snapshot(probe.battle).draws).join('\n') === lines.slice(0, at).join('\n')) {
      for (const [side, { line, rqid }] of Object.entries(probe.pendingRequests)) probe.receiveRequest(side, line, rqid);
      probe.pendingRequests = null;
      const seed = freshSeed();
      await probe.stream.write(`>reseed ${seed}`);
      checkCurrent();
      const opened = register(probe);
      retained = true;
      return { ...opened, from: { turn: battle.turn, seed, kept: at - first } };
    }
  } finally {
    if (!retained) probe.stream.destroy();
  }
  return branch(inputLog, battle.turn);
}

/**
 * Creates a new analysis branch; never edits the source session or its evidence.
 * First try its recorded dice. If they no longer fit, ask the existing rebuild
 * to settle dice against the public history. An incomplete search proves nothing.
 */
export async function editTeams(key, texts, token, { threads = 2, maxProbes = 4000, replaceable = [] } = {}, search = rebuildEdit) {
  const s = session(key);
  const battle = s.battle;
  const unchanged = () => sessions.get(key) === s && !battle.ended && battle.inputLog.join('\n') === token;
  if (!unchanged()) throw new Error('The battle changed. Close the editor and reopen it at the current turn.');
  const ready = () => battle.sides.every(side => side.requestState === 'move' && !side.isChoiceDone());
  if (!ready()) {
    throw new Error('Cancel pending choices on both sides, then edit at the start of a turn.');
  }
  if (!Array.isArray(texts) || texts.length !== 2) throw new Error('Both teams are required.');
  const original = battle.sides.map(side => side.team);
  const flexible = battle.ruleTable.has('teampreview') ? [] : replaceable;
  // A slider usually changes only one side. Remember one validated
  // export per side, scoped to this exact branch and turn.
  if (s.editCache?.token !== token) s.editCache = { token, teams: [], original: original.map(teamText) };
  const cache = s.editCache;
  const rosters = JSON.stringify(flexible);
  const packedTeams = texts.map((text, i) => {
    if (cache.teams[i]?.text === text && cache.teams[i].flexible === rosters && typeof text === 'string') return cache.teams[i].packed;
    const packed = editedTeam(text, original[i], rulesOf(battle), `p${i + 1}`, flexible);
    cache.teams[i] = { text, flexible: rosters, packed, changed: teamText(Teams.unpack(packed)) !== cache.original[i] };
    return packed;
  });
  const changed = cache.teams.some(team => team.changed);
  const edited = inputLogLines(token).map(line => {
    const m = /^>player (p[12]) (\{.*\})$/.exec(line);
    if (!m) return line;
    const options = JSON.parse(m[2]);
    if (options.team !== undefined) options.team = packedTeams[Number(m[1][1]) - 1];
    return `>player ${m[1]} ${JSON.stringify(options)}`;
  }).join('\n');
  // Reseeding the branch prints a room message after the last |turn|.
  // Planning it as another turn would require an unplayed choice.
  const target = historyLines(extractChannelMessages(s.log.join('\n'), [0])[0]);
  const checkCurrent = () => {
    if (!unchanged() || !ready()) throw new Error('The battle advanced while rebuilding. Reopen the editor before applying edits.');
  };
  let opened = await tryEdit(edited, battle, target, checkCurrent);
  if (!opened) {
    if (battle.turn < 2) return { ok: false, message: 'The edited teams did not reproduce team preview and the opening position. The original branch is unchanged.' };
    const options = {
      formatid: rulesOf(battle), packedTeams, playerNames: battle.sides.map(side => side.name),
      observed: target, channel: 0, threads, maxProbes,
    };
    // A replacement on the bench can shift the draw indices before the
    // opening. Prefer the exact HP already on this branch when repairing
    // those dice. A failed exact search says nothing about the public log.
    const replaced = flexible.length && unpackTeams(packedTeams).some((team, side) =>
      team.some((set, i) => set.species !== original[side][i].species));
    let built;
    if (replaced) {
      const exact = historyLines(extractChannelMessages(s.log.join('\n'), [-1])[-1]);
      built = await search({ ...options, observed: exact, channel: -1 });
      checkCurrent();
    }
    if (!built?.report.complete) {
      built = await search({ ...options, token, edited, originalTeams: original.map(team => Teams.pack(team)) });
      checkCurrent();
    }
    if (built.proposal) {
      opened = await tryEdit(built.proposal, battle, target, checkCurrent);
      if (!opened) {
        built = await search(options);
        checkCurrent();
      }
    }
    if (!opened) {
      if (!built.report.complete) return {
        ok: false, message: `Could not verify the edited teams through turn ${battle.turn - 1} (search stopped: ${built.report.stop}). ` +
          'This does not rule out the teams. The original branch is unchanged.',
      };
      opened = await branch(built.inputLog, battle.turn);
    }
  }
  if (!unchanged() || !ready()) {
    await close(opened.key);
    throw new Error('The battle advanced while rebuilding. Reopen the editor before applying edits.');
  }
  return { ok: true, changed, opened };
}

async function championsBattle(options) {
  const { recording, log } = simulate(options);
  checkLog(recording.inputLog);
  const replay = await resimulateViews(recording.inputLog);
  const channel = options.layout === 'broadcast' ? 0 : 1;
  const played = replay.channels[channel];
  if (firstDivergence(battleLines(log), battleLines(played)) ||
      firstDivergence(battleLines(recording.log), battleLines(replay.omniscient))) {
    throw new Error('The saved choices do not play back consistently. Check targets and switches.');
  }
  return { recording, log: played };
}

export const methods = {
  championsBattle, cardsToTeam, interpret,
  workspaceView, workspacePlay, resim, open, branch, choose, undo, forfeit, view, exportLog, close, reconstructReplay, rngCommand,
  combineSet, spreadPanel, spreadMove, spreadPanelClose,
  teamEditor, editTeams, conditionReplay, draftModel, draftImport, draftExport, draftCheck, draftScan, draftSuggest, applyDraft,
};

// The editor runs in its own worker. Only the verified input log crosses back
// to the live simulator. The original observation and fork never move on Apply.
const slotId = (s, i) => 'p' + (s + 1) + ':' + i;
const slot = (teams, id) => teams[+id[1] - 1][+id.slice(3)];
const atDecision = s => !s.crash && !s.battle.ended && s.battle.sides.every((side, i) =>
  side.requestState === 'move' && !side.isChoiceDone() && s.players[SIDES[i]].isWait === false);
const visible = (s, channel) => historyLines(extractChannelMessages(s.log.join('\n'), [channel])[channel]);
const pending = message => ({ state: 'pending', message });

function editable(team) {
  return team.map(set => ({
    ...set, nature: Dex.natures.get(set.nature || 'Serious').name || set.nature, evs: fullEvs(set.evs),
    moves: set.moves.map(m => Dex.moves.get(m).name || m),
    item: Dex.items.get(set.item).name || '', ability: Dex.abilities.get(set.ability).name || '',
  }));
}

export function draftModel(key) {
  const s = session(key);
  if (!atDecision(s)) throw new Error('Cancel pending choices on both sides or finish the turn before editing.');
  const { battle } = s;
  const teams = battle.sides.map(side => editable(Teams.unpack(Teams.pack(side.team))));
  const natures = battle.dex.natures.all().map(({ name, plus, minus }) => ({ name, plus, minus }));
  const tables = teams.map(team => team.map(set => {
    const species = battle.dex.species.get(set.species);
    const ivs = Object.fromEntries(STAT_IDS.map(stat => [stat, 31]));
    return Object.fromEntries(natures.map(({ name }) => [name, Object.fromEntries(STAT_IDS.map(stat =>
      [stat, Array.from({ length: SPAN }, (_, value) => battle.statModify(species.baseStats,
        { ...set, ivs, nature: name, evs: { ...set.evs, [stat]: value } }, stat))]))]));
  }));
  return { teams, tables, natures, turn: battle.turn, token: battle.inputLog.join('\n'), formatid: battle.format.id };
}

export function draftImport(text, original, side) {
  const team = parseEditedTeam(text, original, side);
  for (const set of team) {
    if (!legalSpread(fullEvs(set.evs)) || Object.values(set.ivs || {}).some(v => v !== 31)) {
      throw new Error('Use 0–32 per stat, 66 total at most and 31 IVs.');
    }
    if (!Dex.natures.get(set.nature).exists) throw new Error('Unknown nature.');
  }
  return editable(team);
}

export function draftExport(team) { return teamText(team); }

function packDraft(teams, formatid) {
  return teams.map((team, i) => {
    for (const set of team) {
      if (!legalSpread(set.evs) || Object.values(set.ivs || {}).some(v => v !== 31)) throw new Error('Invalid stats for ' + set.species);
    }
    const copy = structuredClone(team);
    const problems = new TeamValidator(formatid).validateTeam(copy);
    if (problems?.length) throw new Error('P' + (i + 1) + ' · ' + problems.join(' '));
    return Teams.pack(copy);
  });
}

// A no-sheet search carries extra possible moves for invisible choices.
// Project them once for play, keeping shown and actually submitted moves.
// The inference record itself must keep every original assumption.
async function playableClosed(inputLog, source) {
  if (!source?.sets.some(team => team.some(set => set.boxes))) return { inputLog };
  // The EV formats' search already guesses whole legal teams.
  if (trainingFor(source.formatid).evs) return { inputLog, placeholders: 'Unshown fields are guesses' };
  const lines = inputLogLines(inputLog);
  const teams = SIDES.map((side, s) => {
    const player = lines.find(line => line.startsWith('>player ' + side + ' '));
    const team = Teams.unpack(JSON.parse(player.slice(player.indexOf('{'))).team);
    const chosen = new Set(lines.filter(line => line.startsWith('>' + side + ' '))
      .flatMap(line => [...line.matchAll(/\bmove ([a-z0-9]+)/g)].map(m => m[1])));
    return team.map((set, i) => {
      const boxes = source.sets[s][i].boxes;
      if (!boxes) return set;
      const extras = new Set((boxes.standIns || []).map(Dex.toID));
      const keep = set.moves.filter(m => !extras.has(Dex.toID(m)));
      const spare = set.moves.filter(m => extras.has(Dex.toID(m)));
      spare.sort((a, b) => Number(chosen.has(Dex.toID(b))) - Number(chosen.has(Dex.toID(a))));
      return { ...set, evs: fullEvs(set.evs), moves: [...keep, ...spare.slice(0, Math.max(0, 4 - keep.length))], dynamaxLevel: undefined };
    });
  });
  const a = new Session(), b = new Session();
  try {
    const packed = packDraft(teams, source.formatid);
    const projected = lines.map(line => replaceTeams(line, packed));
    if (await playLines(a, lines) && await playLines(b, projected) &&
        !firstDivergence(visible(a, -1), visible(b, -1))) {
      return { inputLog: projected.join('\n'), placeholders: 'Unshown fields are guesses' };
    }
  } catch {
    // An assumption the validator rejects is still a possible search input.
    // The editor will expose the actual errors and refuse an illegal Apply.
  } finally { a.stream.destroy(); b.stream.destroy(); }
  return { inputLog, placeholders: 'Search placeholders · check sets before play' };
}

function replaceTeams(line, packed) {
  const m = /^>player (p[12]) (.*)$/.exec(line);
  if (!m) return line;
  const data = JSON.parse(m[2]);
  if (data.team) data.team = packed[+m[1][1] - 1];
  return '>player ' + m[1] + ' ' + JSON.stringify(data);
}

async function playLines(s, lines, until = Infinity) {
  for (const line of lines) {
    const frames = await s.write(line);
    if (s.crash || SIDES.some(side => frames[side].some(l => l.startsWith('|error|')))) return false;
    if (s.battle?.turn === until) return true;
  }
  return until === Infinity;
}

// Ignore only numerical condition tokens. A faint, status, action order,
// trigger or even an unrecognised line stays observable on the continuation.
const gameplay = line => line.replace(/(\|p[12][a-d]: [^|]+(?:\|[^|]*)?\|)\d+\/\d+(?= |\||$)/g, '$1#');
// Mark where dice were thrown relative to public output. A later draw may
// differ because of a faint, but a prior unexplained mismatch is ambiguous.
function watchDice(s) {
  const trace = rng.traceOn(s.battle);
  const offset = s.battle.log.length;
  trace.push = function (draw) {
    draw.at = s.battle.log.length - offset;
    return Array.prototype.push.call(this, draw);
  };
  return trace;
}
const shiftedPin = (line, delta) => line.startsWith('>rng at ') ?
  line.replace(/ (\d+)=/g, (_, i) => ' ' + (+i + delta) + '=') : line;

async function reference(context) {
  const { token, start, origin, inference } = context;
  const s = new Session();
  const channel = inference?.source?.channel ?? 0;
  try {
    const lines = inputLogLines(token);
    const groups = [];
    let draws;
    for (const line of lines) {
      const t = s.battle?.turn;
      if (t >= start) {
        draws ??= rng.snapshot(s.battle).draws;
        if (groups.at(-1)?.turn !== t) groups.push({ turn: t, commands: [], offset: s.log.length, trace: watchDice(s) });
        groups.at(-1).commands.push(line);
      }
      if (!await playLines(s, [line])) throw new Error('Could not replay the current branch.');
      if (t >= start) groups.at(-1).log = historyLines(extractChannelMessages(s.log.slice(groups.at(-1).offset).join('\n'), [-1])[-1]);
    }
    if (!atDecision(s)) throw new Error('The saved branch did not reach a decision.');
    const full = !!(origin && inference?.complete && inference.source);
    const raw = full ? inputLogLines(origin) : inputLogLines((await truncateAtTurn(origin || token, start)).inputLog);
    const original = new Session();
    try {
      if (!await playLines(original, raw, full ? Infinity : start)) throw new Error('Original battle unavailable.');
      const target = visible(original, channel);
      const knowledge = new Map((inference?.pokemon || []).filter(p => p.knowledge && inference.complete)
        .map(p => [p.id, unpackKnowledge(p.knowledge)]));
      return { ...context, groups, target, raw, full, channel, knowledge, draws: draws ?? rng.snapshot(s.battle).draws,
        players: s.battle.sides.map(side => side.name), formatid: rulesOf(s.battle), turn: s.battle.turn };
    } finally { original.stream.destroy(); }
  } finally { s.stream.destroy(); }
}

// A spread proof is conditional on the supplied team and published sheets.
// Hypothetical edits to them must earn a fresh replay, even when changing
// a teammate could make a previously excluded spread work.
function originalBounds(ctx, teams) {
  const source = ctx.inference?.source;
  return !!source && ctx.inference.complete && teams.every((team, s) => team.every((set, i) => {
    const ref = source.sets[s][i];
    if (ref.boxes) return true;
    return ['item', 'ability'].every(k => Dex.toID(set[k]) === Dex.toID(ref[k])) &&
      (!ref.nature || canonicalNatureName(set.nature) === canonicalNatureName(ref.nature)) &&
      (!source.known[s] || sameSpread(fullEvs(ref.evs), set.evs)) &&
      set.moves.map(Dex.toID).sort().join() === ref.moves.map(Dex.toID).sort().join();
  }));
}

function evidenceConflict(ctx, teams) {
  const cut = ctx.inference?.equipmentCut;
  const useBounds = originalBounds(ctx, teams);
  for (const [s, team] of teams.entries()) for (const [i, set] of team.entries()) {
    const allowed = cut?.teams[s]?.[i];
    if (allowed && (!allowed.items.includes(Dex.toID(set.item)) || !allowed.abilities.includes(Dex.toID(set.ability)))) {
      return pending(set.species + ' is outside the saved equipment pool.');
    }
    const kn = ctx.knowledge.get(slotId(s, i));
    if (useBounds && kn && !containsSpread(kn, set.evs, set.nature)) {
      return { state: 'excluded', id: slotId(s, i), message: set.species + ' · original evidence excludes this combination.' };
    }
  }
}

// Presentation only. Compare the original lines before shortening the
// difference for the editor, since two events can share a display name.
function branchChange(before, after) {
  function describe(line) {
    if (!line) return 'End of turn';
    const [, kind, actor, value, target] = line.split('|');
    const name = field => field?.replace(/^p[12][a-d]?: /, '');
    const who = name(actor);
    if (kind === 'move') return who + ' used ' + value + (target ? ' on ' + name(target) : '');
    if (kind === 'faint') return who + ' fainted';
    if (kind === 'turn') return 'Turn ' + actor;
    const health = ['switch', 'drag', 'replace'].includes(kind) ? target : value;
    if (/^0 fnt$/.test(health)) return who + ' fainted';
    if (/^\d+\/\d+/.test(health)) return who + ' at ' + health.split(' ')[0] + ' HP';
    return [who, kind.replace(/^-/, ''), value].filter(Boolean).join(' · ');
  }
  const a = describe(before), b = describe(after);
  return a === b ? 'Changed event · ' + a : a + ' → ' + b;
}

async function continuation(ctx, s) {
  const delta = rng.snapshot(s.battle).draws - ctx.draws;
  const fit = turn => ({ state: 'fit', turn, inputLog: s.battle.inputLog.join('\n') });
  const uncertain = () => pending('The recorded dice no longer align. No rewind verified.');
  let hp = null;
  for (const group of ctx.groups) {
    const { turn, commands, log } = group;
    if (s.battle.turn !== turn || !atDecision(s)) return uncertain();
    const trace = watchDice(s);
    const offset = s.log.length;
    const rawOffset = s.battle.log.length;
    let before;
    let refused = '';
    for (const line of commands) {
      if (/^>p[12] /.test(line)) before ??= fit(turn);
      if (!await playLines(s, [shiftedPin(line, delta)])) {
        if (s.crash || !/^>p[12] /.test(line)) return uncertain();
        refused = line;
        break;
      }
    }
    const actual = historyLines(extractChannelMessages(s.log.slice(offset).join('\n'), [-1])[-1]);
    const diff = firstDivergence(log.map(gameplay), actual.map(gameplay));
    // The branch reseed and its force rules are commands in the log. A
    // different draw sequence alone cannot prove a gameplay conflict.
    const mismatch = trace.findIndex((draw, i) => {
      const ref = group.trace[i];
      return !ref || ['from', 'to', 'value', 'chance', 'chanceNum'].some(field => draw[field] !== ref[field]);
    });
    if (refused || diff) {
      if (!before) return uncertain();
      if (mismatch >= 0) {
        const earlier = historyLines(extractChannelMessages(s.battle.log.slice(rawOffset, rawOffset + trace[mismatch].at).join('\n'), [-1])[-1]);
        if (!diff || diff.index >= earlier.length) return uncertain();
      }
      // A refused replacement can be the consequence of an earlier KO or
      // action-order change. Show the first changed event in that case.
      const reason = refused && (!diff || !actual[diff.index]) ? ctx.players[Number(refused[2]) - 1] + ' must choose again.' :
        branchChange(log[diff.index], actual[diff.index]);
      return { ...before, state: 'rewind', message: reason };
    }
    if (mismatch >= 0 || trace.length !== group.trace.length) return uncertain();
    const changed = firstDivergence(log, actual);
    if (!hp && changed) hp = { turn, ...changed, message: branchChange(changed.expected, changed.actual) };
  }
  if (s.battle.turn !== ctx.turn || !atDecision(s)) return uncertain();
  return { ...fit(ctx.turn), hp };
}

async function verify(ctx, teams, search = true) {
  const packedTeams = packDraft(teams, ctx.formatid);
  const conflict = evidenceConflict(ctx, teams);
  if (conflict) return conflict;
  let lines = ctx.raw.map(line => replaceTeams(line, packedTeams));
  for (let attempt = 0; attempt < 2; attempt++) {
    const s = new Session();
    try {
      if (await playLines(s, lines, ctx.full ? Infinity : ctx.start) && !firstDivergence(ctx.target, visible(s, ctx.channel))) {
        if (!ctx.full) return await continuation(ctx, s);
        // Original dice after the fork must never spill into a hypothetical turn.
        const cut = await truncateAtTurn(lines, ctx.start);
        const fork = new Session();
        try {
          if (cut.errors.length || !await playLines(fork, inputLogLines(cut.inputLog))) break;
          return await continuation(ctx, fork);
        } finally { fork.stream.destroy(); }
      }
    } finally { s.stream.destroy(); }
    if (attempt || !search) break;
    const built = await reconstruct({ formatid: ctx.formatid, packedTeams, playerNames: ctx.players,
      observed: ctx.target, channel: ctx.channel, threads: 1, maxProbes: 600 });
    if (!built.report.complete) break;
    lines = inputLogLines(built.inputLog);
  }
  return pending('No matching replay found within the search budget. This draft is still unverified.');
}

export async function draftCheck(context, teams, search = true) {
  const ctx = await reference(context);
  const result = await verify(ctx, teams, search);
  result.originalBounds = originalBounds(ctx, teams);
  if (result.state !== 'rewind') return result;
  // Attribute a rewind to a particular slider only if undoing just that
  // point change replays to the current turn. Otherwise show a draft-level
  // conflict and keep the individual thumbs neutral.
  const causes = [];
  for (const [s, team] of teams.entries()) {
    const line = inputLogLines(context.token).find(l => l.startsWith('>player ' + SIDES[s] + ' '));
    const original = Teams.unpack(JSON.parse(line.slice(line.indexOf('{'))).team);
    for (const [i, set] of team.entries()) for (const stat of STAT_IDS) {
      const was = original[i].evs?.[stat] || 0;
      if (was === set.evs[stat]) continue;
      const next = structuredClone(teams);
      next[s][i].evs[stat] = was;
      if (legalSpread(next[s][i].evs) && (await verify(ctx, next, false)).state === 'fit') {
        causes.push(slotId(s, i) + stat);
      }
    }
  }
  return { ...result, causes };
}

export async function draftScan(context, teams, id, stat) {
  const ctx = await reference(context);
  const set = slot(teams, id);
  const original = set.evs[stat];
  const states = [];
  const turns = new Map();
  for (let value = 0; value < SPAN; value++) {
    set.evs[stat] = value;
    if (!legalSpread(set.evs)) continue;
    // A combination rejected with the other five points held fixed is
    // not proof that this slider value is impossible across all spreads.
    if (evidenceConflict(ctx, teams)) continue;
    const result = await verify(ctx, teams, false);
    if (result.state === 'fit' || result.state === 'rewind') states[value] = result.state;
    if (result.state === 'rewind' && !turns.has(result.turn)) {
      turns.set(result.turn, { value, turn: result.turn, message: result.message });
    }
  }
  set.evs[stat] = original;
  return { states, turns: [...turns.values()] };
}

export async function applyDraft(key, token, result) {
  const current = session(key);
  const fresh = () => atDecision(current) && current.battle.inputLog.join('\n') === token;
  if (!fresh()) throw new Error('Battle changed. Reopen the editor.');
  const opened = await open(result.inputLog);
  if (!fresh() || !atDecision(session(opened.key)) || opened.turn !== result.turn) {
    await close(opened.key);
    throw new Error('Could not restore the verified decision. Reopen the editor.');
  }
  return opened;
}

// Autocomplete ranks suggestions, never exclusions. Keep manual locks at the
// simulator's displayed value even when an unknown nature can change.
async function completeSet(ctx, teams, id, locks, table, revealed) {
  const set = slot(teams,id);
  const dex = Dex.forFormat(ctx.formatid);
  const kn = originalBounds(ctx,teams) && ctx.knowledge.get(id);
  const keys = locks[id] || [];
  const hidden = revealed && revealed.nature == null && table;
  const rows = usualSpreads(usage.spreads,dex,hidden ? { ...set,nature:null } : set);
  const byBudget = (a,b) => Number(legalSpread(b.evs,true)) - Number(legalSpread(a.evs,true));
  const options = [], blocked = [];
  for (const row of rows.sort(byBudget)) {
    const nature = row.nature || set.nature;
    if (sameSpread(set.evs,row.evs) && nature === set.nature) continue;
    if (!legalSpread(row.evs) || (kn && !containsSpread(kn,row.evs,nature))) continue;
    const conflicts = keys.filter(k => {
      if (k === 'nature') return nature !== set.nature;
      if (!STAT_IDS.includes(k)) return false;
      if (!table) return set.evs[k] !== row.evs[k];
      return table[set.nature][k][set.evs[k]] !== table[nature][k][row.evs[k]];
    });
    const candidate = { change:{ evs:row.evs,nature }, conflict:conflicts[0] };
    if (!conflicts.length) options.push(candidate);
    else if (conflicts.length === 1) blocked.push(candidate);
  }
  // With uncommon locks, try spending the remaining points in usage order
  // on a free stat. Never reduce another field to make an increase fit.
  const remaining = BUDGET - STAT_IDS.reduce((sum,k) => sum + set.evs[k],0);
  if (remaining > 0) {
    const free = STAT_IDS.filter(k => !keys.includes(k));
    for (const first of free) {
      let left = remaining;
      const evs = { ...set.evs };
      for (const k of [first,...free.filter(k => k !== first)]) {
        const add = Math.min(SPAN-1-evs[k],left);
        evs[k] += add;
        left -= add;
      }
      if (!left && (!kn || containsSpread(kn,evs,set.nature))) options.push({ change:{evs} });
    }
  }
  const equipment = ctx.inference?.equipmentCut?.teams[+id[1]-1]?.[+id.slice(3)];
  const alternatives = [];
  for (const [k,pool,lookup] of [['item',equipment?.items,dex.items],['ability',equipment?.abilities,dex.abilities]]) {
    if (!revealed || revealed[k] != null || !pool) continue;
    for (const v of pool) {
      if (Dex.toID(set[k]) === v) continue;
      const candidate = { change:{ [k]:lookup.get(v).name || '' }, conflict:keys.includes(k) ? k : undefined };
      (candidate.conflict ? blocked : alternatives).push(candidate);
    }
  }
  const original = ctx.inference?.source?.sets[+id[1]-1]?.[+id.slice(3)];
  const unseen = [...(original?.boxes?.standIns || []), ...(original?.boxes?.assumedMoves || [])];
  for (const move of unseen) {
    if (set.moves.some(m => Dex.toID(m) === Dex.toID(move))) continue;
    for (let i=0; i<Math.min(4,set.moves.length+1); i++) {
      if (!revealed || revealed.moves.some(m => Dex.toID(m) === Dex.toID(set.moves[i]))) continue;
      const moves = [...set.moves];
      moves[i] = dex.moves.get(move).name;
      const key = 'move' + i;
      const candidate = { change:{moves}, conflict:keys.includes(key) ? key : undefined };
      (candidate.conflict ? blocked : alternatives).push(candidate);
    }
  }
  const trials = [...options.slice(0,10), ...alternatives.slice(0,8), ...blocked.slice(0,6)];
  for (const [i,{change,conflict}] of trials.entries()) {
    const next = structuredClone(teams);
    Object.assign(slot(next,id),change);
    // A speculative item or move can fail the format validator.
    try { packDraft(next,ctx.formatid); } catch { continue; }
    const result = await verify(ctx,next,i < 2);
    if (!['fit','rewind'].includes(result.state)) continue;
    result.originalBounds = originalBounds(ctx,next);
    const proposal = { teams:next,result };
    return conflict ? { blocked:{ id,key:conflict,proposal } } : { proposal };
  }
  return {};
}

// A failed replay is never a conflict. For a linked explanation require both
// an exclusion under a completed pin and a verified whole-team replacement.
export async function draftSuggest(context, teams, id, locks, autocomplete = false, table, revealed, skipLinks = false) {
  const ctx = await reference(context);
  const { inference } = ctx;
  const source = inference?.source;
  const dex = Dex.forFormat(ctx.formatid);
  const fits = (pid, evs) => legalSpread(evs) && (locks[pid] || []).every(k => !STAT_IDS.includes(k) || slot(teams, pid).evs[k] === (evs[k] || 0));
  const options = (pid, kn) => {
    const set = slot(teams, pid);
    return usualSpreads(usage.spreads, dex, set).filter(({ evs }) => fits(pid, evs) &&
      (!kn || containsSpread(kn, evs, set.nature))).sort((a,b) => Number(legalSpread(b.evs,true)) - Number(legalSpread(a.evs,true))).slice(0, 10).map(row => row.evs);
  };
  const propose = async (changes, search) => {
    const next = structuredClone(teams);
    for (const [pid, evs] of changes) slot(next, pid).evs = fullEvs(evs);
    const result = await verify(ctx, next, search);
    if (result.state === 'fit' || (autocomplete && result.state === 'rewind')) {
      result.originalBounds = originalBounds(ctx, next);
      return { teams: next, result };
    }
  };
  const current = slot(teams, id);
  if (autocomplete) {
    const found = await completeSet(ctx, teams, id, locks, table, revealed);
    if (skipLinks || found.proposal || found.blocked) return found;
  }
  if (!source || !inference.complete || !ctx.knowledge.has(id)) return {};
  // The condition must describe this exact hypothesis. Do not infer a
  // conflict about an edited item or ability from the original equipment.
  if (!originalBounds(ctx, teams) || source.sets.some(team => team.some(set => set.boxes))) return {};
  const pinned = await inferSpreads({ ...source, usage: usage.spreads, threads: 1, maxProbes: 600,
    pin: { id, evs: { ...current.evs, nature: current.nature } }, sources: true });
  if (!pinned.complete || !sameSpread(slot(pinned.picks, id), current.evs)) return {};
  const dependencies = [];
  for (const [pid, kn] of pinned.knowledge) {
    if (pid === id || !ctx.knowledge.has(pid)) continue;
    const set = slot(teams, pid);
    if (containsSpread(kn, set.evs, set.nature)) continue;
    if (!containsSpread(ctx.knowledge.get(pid), set.evs, set.nature)) return {};
    const choices = options(pid, kn);
    const witness = fullEvs(slot(pinned.picks, pid));
    if (fits(pid, witness)) choices.push(witness);
    if (!choices.length) return {};
    dependencies.push({ pid, choices, kn });
  }
  if (!dependencies.length) return {};
  const fixes = [];
  // Vary one partner at a time around the highest-usage joint candidate,
  // then try the conditional witness. A cap only leaves the draft pending.
  const trials = [dependencies.map(d => d.choices[0])];
  for (const [j, d] of dependencies.entries()) {
    for (const evs of d.choices.slice(1, 4)) trials.push(trials[0].map((v, i) => i === j ? evs : v));
  }
  trials.push(dependencies.map(d => d.choices.at(-1)));
  for (const trial of trials) {
    const proposal = await propose(trial.map((evs, i) => [dependencies[i].pid, evs]), !fixes.length);
    if (proposal) fixes.push(proposal);
    if (fixes.length === 4) break;
  }
  if (!fixes.length) return {};
  const links = dependencies.map(({ pid, kn }) => {
    const set = slot(teams, pid);
    // Keep only stats whose reversion breaks this conditional proof. Extra
    // changes made for budget or usage appear in the review, never as causes.
    const stats = STAT_IDS.filter(stat => fixes.some(f => {
      const replacement = slot(f.teams, pid).evs;
      const reverted = { ...replacement, [stat]: set.evs[stat] };
      return legalSpread(reverted) && !containsSpread(kn, reverted, set.nature);
    }));
    const values = valuesOfKnowledge(kn).values;
    for (const stat of STAT_IDS) if (!values[stat][set.evs[stat]] && !stats.includes(stat)) stats.push(stat);
    const evidence = pinned.events.filter(e => e.who?.some(w => w.id === id) && e.cuts.some(c => c.id === pid &&
      c.narrowed.some(stat => stats.includes(stat)))).map(e => ({ turn: e.turn, what: e.what }));
    return { id: pid, stats, evidence };
  });
  return { links, proposal: fixes[0] };
}
