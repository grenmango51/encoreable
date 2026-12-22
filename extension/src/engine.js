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

import { simRequire, SIM_ENTRY, RNG_COMMAND } from './cjs.js';
import fs from './node/fs.js';
import { freshSeed, trimPins, truncateAtTurn, inputLogLines } from '../../scripts/lib/truncate.mjs';
import { battleLines, firstDivergence } from '../../scripts/lib/protocol.mjs';
import { evidencePass } from '../../scripts/lib/inference/evidence.mjs';
import { couldDisguise, reconstruct, suppliedHpProblems, unpackTeams, verifiedReplay } from '../../scripts/lib/reconstruct.mjs';
import { combineGames, inferSpreads, inferenceRecord, itemClauseProblems } from '../../scripts/lib/inference/infer.mjs';
import usage from '../../scripts/fixtures/usage-spreads.json' with { type: 'json' };
import {
  FLAT, STAT_IDS, freshKnowledge, pinKnowledge, canonicalNatureName, containsSpread, fullEvs, intersectKnowledge, legalSpread, maskKeys, packKnowledge, rangesOfValues, sameSpread,
  spreadAt, spreadReachable, typicalSpread, unpackKnowledge, valuesOfKnowledge,
} from '../../scripts/lib/inference/knowledge.mjs';
import { trainingFor } from '../../scripts/lib/replay-teams.mjs';
import { acceptsEVs, evKnowledge, evReach, evSeeds, evSummary, evValues, intersectEVs, moveEV } from '../../scripts/lib/inference/evs.mjs';
import {
  alignedTeam, bestOfFromLog, crossCheckLog, crossCheckSheet, loadSource, maxHpFromLog, setsFromLog, setsFromSheet,
  playerOptionsFromInputLog, teamEvidence, teamsForSides, withLogIdentity,
} from '../../scripts/lib/replay-source.mjs';

const { BattleStream, Dex, Teams, TeamValidator, extractChannelMessages } = simRequire(SIM_ENTRY);
const rng = simRequire(RNG_COMMAND);

rng.teachStream(BattleStream);

const SIDES = ['p1', 'p2'];
const CHANNEL = { p1: 1, p2: 2 };
// How long the page waits before showing the furthest rebuild so far.
// A rebuild that stops short says so in the banner.
const INFER_MS = 180000;

// Start an open sheet where the scorer and the Node replay reader start it.
// The table only orders guesses. Keep it out of saved recordings and use the
// same order when the player pins a spread and runs the inference again.
function searchOptions(sets, threads) {
  if (!sets.every(team => team.every(set => set.nature && !set.boxes))) return { usage: null, threads };
  // Every probe worker loads its own simulator. Short open-sheet searches
  // often finish before a large pool is ready, especially on cold startup.
  return { usage: usage.spreads, threads: Math.min(threads ?? globalThis.navigator?.hardwareConcurrency ?? 4, 4) };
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
export async function branch(inputLog, turn, { seed = true } = {}) {
  const cut = await truncateAtTurn(inputLog, Number(turn), { reseed: seed });
  if (cut.turn !== Number(turn)) throw new Error(`the recording does not reach turn ${turn}`);
  if (cut.ended) throw new Error(`the battle ended before turn ${turn} (it lasted ${cut.turn} turns)`);
  if (!cut.awaitingChoice) throw new Error(`turn ${turn} does not start with both sides choosing a move`);
  if (cut.errors.length) throw new Error(`the recording does not replay cleanly: ${cut.errors[0]}`);
  const result = await open(cut.inputLog);
  return { ...result, from: { turn: cut.turn, seed: cut.seed, kept: cut.kept } };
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
export async function reconstructReplay({ source: input, teams = [null, null], explicitSides = false, infer = null, sampleSeed = 1, maxProbes = 4000, threads } = {}) {
  const name = String(input.name || 'replay').replace(/[\\/]/g, '_').replace(/(\.html)?$/i, '.html');
  const file = `/sources/${name}`;
  fs.writeFileSync(file, input.html ?? replayPage(input.log));
  try {
    const source = loadSource(file);
    const inferred = infer === 'both' ? ['p1', 'p2'] : infer ? [infer] : [];
    const observed = source.lines;
    const exactSides = new Set([...maxHpFromLog(observed).keys()].map(key => key.slice(0, 2)));
    const channel = !exactSides.size ? 0 : exactSides.size === 1 && exactSides.has('p2') ? 2 : 1;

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
      inference = await inferSpreads({ ...inferenceSource, ...searchOptions(sets, threads), maxProbes, deadline: started + INFER_MS });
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
        format: source.formatid,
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
 * What the Stat Point sliders of a branch show, for every Pokemon of both
 * teams in team order: its stats at each Stat Point for each forme it can
 * take, the spread its battle uses, and - for one whose Stat Points were
 * inferred - each stat's possible values, the spread the sliders open on, how
 * far each slider goes from there with nothing else moving, and whether the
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
        const values = evValues(kn);
        panels.set(`${handle}|${id}`, { kn, values });
        const usedFits = acceptsEVs(kn, used, nature.name, set.ivs);
        // The six marginal minima need not share a nature.
        const spread = usedFits ? used : moveEV(kn, values, used, 'hp', values.hp[0])?.spread || used;
        Object.assign(entry, {
          inferred: true, spreads: p.spreads, ranges: p.stats, ivRanges: p.ivs, values,
          spread, reach: evReach(kn, values, spread), usedFits,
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
 * One slider moved: `stat` to `value`, the others kept where `current` has
 * them if that spread survives, and otherwise moved to the nearest one that
 * does.
 */
export function spreadMove(handle, id, stat, value, current) {
  const panel = panels.get(`${handle}|${id}`);
  if (!panel) throw new Error(`no Stat Point panel for ${id}`);
  if (panel.kn.kind === 'evs') return moveEV(panel.kn, panel.values, current, stat, Number(value));
  const wanted = { ...current, [stat]: Number(value) };
  const kn = current.nature ? panel.named : panel.kn;
  const found = containsSpread(kn, wanted) ? wanted : spreadAt(kn, stat, Number(value), current, panel.values);
  if (!found) return null;
  const spread = Object.fromEntries(STAT_IDS.map(s => [s, found[s]]));
  return { spread, reach: spreadReachable(panel.kn, panel.values, spread) };
}

/** The reach of a spread already chosen, as when the sliders go back to where they opened. */
export function spreadReach(handle, id, spread) {
  const panel = panels.get(`${handle}|${id}`);
  if (!panel) throw new Error(`no Stat Point panel for ${id}`);
  const reach = panel.kn.kind === 'evs' ? evReach : spreadReachable;
  return { spread, reach: reach(panel.kn, panel.values, spread) };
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
          throw new Error(`${side}: choose exact stat values in Sets to test. Ranges belong in Replay evidence.`);
        }
      } else if (!/^((Ability|Pokeball|Hidden Power|Tera Type): .+|Level: \d+|Shiny: Yes|Happiness: \d+|[A-Za-z]+ Nature|- .+)$/.test(line)) {
        throw new Error(`${side}: unrecognised team line: ${line}`);
      }
      if (/^(Ability: Unknown|Unknown Nature|- Unknown)$/i.test(line)) {
        throw new Error(`${side}: replace Unknown with a concrete choice in Sets to test.`);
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
    const packed = editedTeam(text, original[i], battle.format.id, `p${i + 1}`, flexible);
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
      formatid: battle.format.id, packedTeams, playerNames: battle.sides.map(side => side.name),
      observed: target, channel: 0, threads, maxProbes,
    };
    let built = await search({ ...options, token, edited, originalTeams: original.map(team => Teams.pack(team)) });
    checkCurrent();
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

export const methods = {
  resim, open, branch, choose, undo, forfeit, view, exportLog, close, reconstructReplay, rngCommand,
  combineSet, spreadPanel, spreadMove, spreadReach, spreadPanelClose,
  teamEditor, editTeams, conditionReplay,
};
