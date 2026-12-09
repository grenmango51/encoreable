import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { battleLines, firstDivergence } from './protocol.mjs';

const require = createRequire(import.meta.url);
const { BattleStream, Dex } = require('pokemon-showdown');
const { DexText } = require('pokemon-showdown/dist/sim/dex-text.js');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

// The startup proof was reviewed on 7aa073f. Include the package entry
// point, code, data, and the dependencies loaded by the simulator and its formats.
const reviewedFingerprint = '42de5f788b5d6019bf8f56ba19e6649daf9baaacd8a82800871bbbb211d01b5e';
const sourceHashes = new Map();
const simulatorRoot = dirname(require.resolve('pokemon-showdown/package.json'));
const inSimulator = file => file.startsWith(simulatorRoot + sep);
let loadedFormats;

function preloadSimulator() {
  const dist = join(simulatorRoot, 'dist');
  const example = join(dist, 'sim', 'examples') + sep;
  for (const dir of ['sim', 'data']) {
    const files = readdirSync(join(dist, dir), { recursive: true, withFileTypes: true });
    for (const file of files) {
      const path = join(file.parentPath, file.name);
      // The example is an executable that starts a demonstration battle on import.
      if (!path.startsWith(example) && file.isFile() && /\.(?:js|json)$/.test(file.name)) require(path);
    }
  }
  // Use the simulator's loader for formats and their custom config and helpers.
  Dex.loadAliases();
  DexText.loadRawTextData();
  for (const format of Dex.formats.all()) {
    if (format.mod.startsWith('champions')) Dex.forFormat(format);
  }
}

function simulatorSources() {
  const files = new Set();
  const add = mod => {
    if (files.has(mod.filename) || require.cache[mod.filename] !== mod) return;
    files.add(mod.filename);
    for (const child of mod.children) add(child);
  };
  for (const file of Object.keys(require.cache)) {
    if (inSimulator(file)) add(require.cache[file]);
  }
  return [...files].sort();
}

export function simulatorAuditIdentity() {
  let simulatorFingerprint = null;
  try {
    if (loadedFormats === undefined) {
      loadedFormats = false;
      preloadSimulator();
      loadedFormats = true;
    }
    if (!loadedFormats) return { simulatorFingerprint, previewMode: 'full' };
    const sources = simulatorSources().map(file => {
      const { dev, ino, size, mtimeMs, ctimeMs } = statSync(file);
      const stamp = `${dev}:${ino}:${size}:${mtimeMs}:${ctimeMs}`;
      let saved = sourceHashes.get(file);
      if (saved?.stamp !== stamp) {
        saved = { stamp, hash: createHash('sha256').update(readFileSync(file)).digest('hex') };
        sourceHashes.set(file, saved);
      }
      return [relative(simulatorRoot, file).split(sep).join('/'), saved.hash];
    });
    simulatorFingerprint = createHash('sha256').update(JSON.stringify(sources)).digest('hex');
  } catch {} // An unreadable source keeps preview screening off.
  return { simulatorFingerprint, previewMode: simulatorFingerprint === reviewedFingerprint ? 'reviewed' : 'full' };
}

const lateModules = [];
let auditIdentity;
let diagnostic = false;
let injected;

export function startSimulatorAudit() {
  if (auditIdentity) return auditIdentity;
  auditIdentity = simulatorAuditIdentity();
  registerHooks({
    load(url, context, nextLoad) {
      if (url.startsWith('file:')) {
        const file = fileURLToPath(url);
        const name = inSimulator(file) ? relative(simulatorRoot, file) : file;
        if (diagnostic) throw new DiagnosticModuleLoad(`diagnostic needs an unloaded Showdown module: ${name}`);
        if (injected?.file === file) injected.loads.push(name);
        else {
          lateModules.push(name);
          process.exitCode = 1;
        }
      }
      return nextLoad(url, context);
    },
  });
  process.once('exit', () => {
    if (!lateModules.length) return;
    process.exitCode = 1;
    console.error(`Unexpected late simulator module loads (${lateModules.length}): ${[...new Set(lateModules)].join(', ')}`);
  });
  return auditIdentity;
}

export const simulatorLoadCount = () => lateModules.length + (injected?.loads.length ?? 0);

export function simulatorLoadReport() {
  return simulatorLoadCount()
    ? { lateLoads: simulatorLoadCount(), lateModules: [...lateModules, ...(injected?.loads ?? [])] }
    : { lateLoads: 0 };
}

// Only this file is exempt during a regression that deliberately injects a load.
export function withInjectedSimulatorLoad(file, run) {
  injected = { file, loads: [] };
  try {
    const result = run();
    if (typeof result?.then === 'function') return result.finally(() => { injected = undefined; });
    injected = undefined;
    return result;
  } catch (error) {
    injected = undefined;
    throw error;
  }
}

export async function replayWithLoadCheck(run, matches) {
  const started = simulatorLoadCount();
  const output = await run();
  let matched = matches(output);
  if (matched && simulatorLoadCount() !== started) {
    const before = simulatorLoadCount();
    matched = matches(await run()) && simulatorLoadCount() === before;
  }
  return { output, matched };
}

export class DiagnosticModuleLoad extends Error {}

// Isolate synchronous diagnostics from modules outside the warmed simulator.
export function withSimulatorDiagnostic(run) {
  const prior = diagnostic;
  diagnostic = true;
  try {
    return run();
  } finally {
    diagnostic = prior;
  }
}

// Keep player updates as landmarks for the external commands in choicePlan.
export const channelLines = (raw, channel) =>
  battleLines(extractChannelMessages(raw.join('\n'), [channel])[channel], { keepPlayerMetadata: true });

/** Replay an input log in a fresh simulator and return its views on success. */
export async function replayInputChannels(inputLog, channels = [-1, 0, 1, 2]) {
  const stream = new BattleStream({ keepAlive: true, noCatch: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })().catch(() => {});
  try {
    for (const line of inputLog) await stream.write(line);
    return extractChannelMessages(stream.battle.log.join('\n'), channels);
  } catch {
    return null;
  } finally {
    stream.destroy?.();
    await Promise.race([drain, Promise.resolve()]);
  }
}

export async function verifyRebuiltWitness(inputLog, observed, channel) {
  const replay = await replayWithLoadCheck(
    () => replayInputChannels(inputLog, [channel]),
    views => !!views && !firstDivergence(observed, battleLines(views[channel], { keepPlayerMetadata: true })),
  );
  return replay.matched;
}

export const diverged = Symbol('immutable protocol differs');
export const unknownChoice = 'unmodelled choice request';

// Showdown can edit the last move's target and attributes, or remove its
// animation. Everything outside that line is immutable. Project raw split
// blocks to the selected channel before comparing offsets.
export function checkPrefix(battle, observed, channel, recordMismatch) {
  const { lastMoveLine, log } = battle;
  const check = (lines, offset = 0) => {
    const i = lines.findIndex((line, at) => line !== observed[offset + at]);
    if (i < 0) return;
    recordMismatch?.(offset + i, lines[i]);
    throw diverged;
  };
  if (lastMoveLine < 0) {
    check(channelLines(log, channel));
    return;
  }
  const prefix = channelLines(log.slice(0, lastMoveLine), channel);
  check(prefix);
  const mutable = channelLines([log[lastMoveLine]], channel);
  const [line] = mutable;
  const isMove = line?.startsWith('|move|');
  if (isMove) {
    const identity = line.split('|', 4).join('|') + '|';
    if (!observed[prefix.length]?.startsWith(identity)) {
      recordMismatch?.(prefix.length, line);
      throw diverged;
    }
  }
  const suffix = channelLines(log.slice(lastMoveLine + 1), channel);
  // A mutable entry other than a move can disappear. Its removal shifts the
  // suffix, but the lines in that suffix still have to match.
  if (!isMove && mutable.length && suffix.every((line, at) => line === observed[prefix.length + at])) return;
  check(suffix, prefix.length + mutable.length);
}

const modes = {
  canMegaEvo: 'mega', canMegaEvoX: 'megax', canMegaEvoY: 'megay',
  canUltraBurst: 'ultra', canZMove: 'zmove', canDynamax: 'dynamax', canTerastallize: 'terastallize',
};

// Shape declarations in sim/side.ts are checked against these fields by
// local-check.mjs. Runtime checks also cover requests filled by a mod.
export const REQUEST_FIELDS = {
  SwitchRequest: ['wait', 'teamPreview', 'forceSwitch', 'side', 'noCancel', 'update'],
  TeamPreviewRequest: ['wait', 'teamPreview', 'forceSwitch', 'maxChosenTeamSize', 'side', 'noCancel'],
  MoveRequest: ['wait', 'teamPreview', 'forceSwitch', 'active', 'side', 'ally', 'noCancel', 'update'],
  WaitRequest: ['wait', 'teamPreview', 'forceSwitch', 'side', 'noCancel'],
  SideRequestData: ['name', 'id', 'pokemon', 'noCancel'],
  PokemonSwitchRequestData: [
    'ident', 'details', 'condition', 'active', 'stats', 'moves', 'baseAbility', 'item', 'pokeball',
    'ability', 'commanding', 'reviving', 'teraType', 'terastallized',
  ],
  PokemonMoveRequestData: ['moves', 'maybeDisabled', 'maybeLocked', 'trapped', 'maybeTrapped', ...Object.keys(modes), 'maxMoves'],
  MoveRequestData: ['move', 'id', 'pp', 'maxpp', 'target', 'disabled', 'disabledSource'],
  DynamaxOptions: ['maxMoves', 'gigantamax'],
};
export const NESTED_REQUEST_FIELDS = {
  stats: ['atk', 'def', 'spa', 'spd', 'spe'],
  'canZMove entry': ['move', 'target'],
  'maxMoves entry': ['move', 'target', 'disabled'],
};

// testfight can only accept an already locked move or Struggle, also
// reached by 'move'. auto/default, skip and move suffix aliases select the
// same actions as the explicit commands. Shift is only legal in triples.
export const CHOICE_COMMANDS = ['move', 'switch', 'shift', 'team', 'pass', 'skip', 'auto', 'default'];

function assertFields(type, value, fields = REQUEST_FIELDS[type]) {
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) throw new Error(`The oracle does not classify ${type}.${key}`);
  }
}

function assertRequest(request) {
  const type = request.wait ? 'WaitRequest' : request.teamPreview ? 'TeamPreviewRequest'
    : request.forceSwitch ? 'SwitchRequest' : 'MoveRequest';
  assertFields(type, request);
  assertFields('SideRequestData', request.side);
  for (const pokemon of request.side.pokemon) {
    // Display and team-sheet fields do not select actions. The slot index,
    // active/commanding status, health and revival flag are read below.
    assertFields('PokemonSwitchRequestData', pokemon);
    assertFields('stats', pokemon.stats, NESTED_REQUEST_FIELDS.stats);
  }
  // Ally requests are for multi battles. noCancel and update describe the
  // private request exchange and do not add a choice to a fresh request.
  if (request.ally) throw unknownChoice;
  for (const slot of request.active || []) {
    if (!slot) continue;
    assertFields('PokemonMoveRequestData', slot);
    for (const move of slot.moves) assertFields('MoveRequestData', move);
    for (const option of slot.canZMove || []) {
      if (option) assertFields('canZMove entry', option, NESTED_REQUEST_FIELDS['canZMove entry']);
    }
    if (slot.maxMoves) {
      assertFields('DynamaxOptions', slot.maxMoves);
      for (const option of slot.maxMoves.maxMoves) assertFields('maxMoves entry', option, NESTED_REQUEST_FIELDS['maxMoves entry']);
    }
  }
}

function* previewChoices(pool, remaining, order = []) {
  if (!remaining) {
    yield `team [${order.join(',')}]`;
    return;
  }
  for (const slot of pool) {
    yield* previewChoices(pool.filter(other => other !== slot), remaining - 1, [...order, slot]);
  }
}

function moveOptions(side, slot, actor) {
  const { battle } = side;
  const slots = Array.from({ length: battle.activePerHalf }, (_, i) => i + 1);
  const locations = [...slots.map(loc => -loc).reverse(), ...slots];
  const actions = ['move']; // Showdown's Fight button may select a move with an automatic target.
  const add = (base, variants) => {
    const targets = variants.map(({ target }) => battle.actions.targetTypeChoices(target)
      ? locations.filter(loc => battle.validTargetLoc(loc, actor, target)) : [0]);
    // The replay tries each target before advancing to the next target.
    for (const loc of [0, ...locations]) {
      for (const [i, { suffix }] of variants.entries()) {
        if (targets[i].includes(loc)) actions.push(base + (loc ? ` ${loc}` : '') + suffix);
      }
    }
  };
  for (const [i, move] of slot.moves.entries()) {
    const max = slot.maxMoves?.maxMoves[i];
    // An already Dynamaxed actor's numeric move uses the Max Move target.
    const numeric = [{ target: max && !slot.canDynamax ? max.target : move.target, suffix: '' }];
    const named = [{ target: 'normal', suffix: '' }];
    for (const [field, mode] of Object.entries(modes)) {
      if (!slot[field]) continue;
      const option = mode === 'zmove' ? slot.canZMove[i] : mode === 'dynamax' ? max : move;
      if (!option) continue;
      numeric.push({ target: option.target, suffix: ` ${mode}` });
      if (option === move) named.push({ target: 'normal', suffix: ` ${mode}` });
    }
    add(`move ${i + 1}`, numeric);
    // Showdown's name parser defaults a missing request target to 'normal'.
    if (!move.target) add(`move ${move.id}`, named);
  }
  return actions;
}

const fainted = pokemon => pokemon.condition.endsWith(' fnt');

function sideChoices(side, screen = true) {
  const request = side.activeRequest;
  if (!request?.side) throw unknownChoice;
  assertRequest(request);
  if (request.wait) return [null];
  const pokemon = request.side.pokemon;
  if (request.teamPreview) {
    const orders = [...previewChoices(pokemon.map((_, i) => i + 1), side.pickedTeamSize())];
    // Formats can supply a special automatic order with onChooseTeam.
    return side.battle.ruleTable.onChooseTeam?.length ? ['team', ...orders] : orders;
  }
  const slots = request.active || request.forceSwitch;
  if (slots?.length !== 2) throw unknownChoice;
  const [first, second] = slots.map((slot, i) => {
    const actor = pokemon[i];
    if (!slot || (!request.forceSwitch && (fainted(actor) || (screen && actor.commanding)))) return ['pass'];
    const actions = !screen || (request.forceSwitch && side.choice.forcedPassesLeft) ? ['pass'] : [];
    for (const [j, target] of pokemon.entries()) {
      if (!screen || (actor.reviving ? fainted(target) : !target.active && !fainted(target))) actions.push(`switch ${j + 1}`);
    }
    // A hidden lock or disabled move can change the eventual action.
    // Leave even reported disabled moves to Showdown's choice parser.
    if (request.active) actions.push(...moveOptions(side, slot, side.active[i]));
    return actions;
  });
  return first.flatMap(a => second.map(b => `${a}, ${b}`));
}

function* previewProduct(options) {
  const [left, right] = options.map(inputs => inputs[Symbol.iterator]());
  const first = [];
  const second = [];
  // Keep the replay's interleaving by original rank. Compacting either
  // list after screening would change which pairs are reached first.
  let a = left.next();
  let b = right.next();
  while (!a.done || !b.done) {
    const i = a.done ? Infinity : a.value.rank;
    const j = b.done ? Infinity : b.value.rank;
    if (j <= i) second.push(b.value.input);
    if (i <= j) {
      for (const other of second) yield [a.value.input, other];
    }
    if (j <= i) {
      for (const other of first) yield [other, b.value.input];
    }
    if (i <= j) {
      first.push(a.value.input);
      a = left.next();
    }
    if (j <= i) b = right.next();
  }
}

// Keep p1 fixed while trying p2's alternatives, in replay order. Interleaving
// the sides can spend the probe allowance before reaching a p2 alternative
// the replay search reaches within its node budget.
function* orderedChoicePairs([left, right]) {
  for (const a of left) for (const b of right) yield [a, b];
}

export function applyJointChoice(battle, choices, rejected) {
  // Submitting the only owed choice can open the next request immediately.
  // Validate both sides against the same starting request before submitting.
  const requests = battle.sides.map(side => side.activeRequest);
  if (choices.length !== requests.length
    || requests.some((request, i) => !request || (choices[i] === null) !== !!request.wait)) return false;
  for (const [i, choice] of choices.entries()) {
    if (choice === null || battle.choose(battle.sides[i].id, choice)) continue;
    rejected?.(i);
    return false;
  }
  return true;
}

const drawPending = Symbol('unsettled draw');
const previewStarted = Symbol('preview start prefix');

// On this pin chooseTeam queues a complete order per command. The queue
// sorts team actions by their position priority before speed or ties.
// The position-zero actions reset only their own roster, then the remaining
// actions append to it. Start logs each roster's size before any callbacks.
// Thus the size measured by Showdown depends only on how many orders that
// side submitted, even when the resulting leads or bench order vary.
function comparablePreviewSizes(battle) {
  if (battle.turn !== 0 || battle.requestState !== 'teampreview'
    || !/^gen9championsvgc2026regm[cd](?:bo3)?$/.test(battle.format.id)
    || battle.format.customRules || battle.ruleTable.onChooseTeam?.length
    || battle.queue.list.length !== 1 || battle.queue.list[0].choice !== 'start') return false;
  return battle.sides.every(side => side.activeRequest?.teamPreview && side.active.every(pokemon => !pokemon)
    && side.pokemon.every(pokemon => !pokemon.isActive && !battle.findEventHandlers(pokemon, 'ModifyBoost').length
      && !battle.findEventHandlers(pokemon, 'ModifySpe').length));
}

function previewProtocol(trial, choices, channel) {
  const at = trial.log.length;
  const add = trial.add;
  trial.strictChoices = false;
  trial.add = function (kind, ...parts) {
    add.call(this, kind, ...parts);
    if (kind === 'start') throw previewStarted;
  };
  try {
    applyJointChoice(trial, choices);
    return null;
  } catch (error) {
    if (error !== previewStarted) throw error;
    return channelLines(trial.log.slice(at), channel);
  }
}

function previewSizeLines(lines) {
  return lines?.length === 3 && /^\|teamsize\|p1\|\d+$/.test(lines[0])
    && /^\|teamsize\|p2\|\d+$/.test(lines[1]) && lines[2] === '|start' ? lines : null;
}

function* previewComposites(slots, singles) {
  // Side.choose treats a leading 'team ' as a single command. With a
  // leading space it splits the commands first, then trims each one.
  // A comma inside either order would split it too. With ten or more
  // Pokémon the team parser requires commas for multiple positions, so
  // compound orders can only use an automatic order or supply one slot.
  const parts = slots < 10 ? [...new Set(['team', ...singles.map(input => input.replace(/[\[\],]/g, ''))])]
    : ['team', ...Array.from({ length: slots }, (_, i) => `team ${i + 1}`)];
  for (const a of parts) for (const b of parts) yield ` ${a}, ${b}`;
}

function splitPreviewChoice(input) {
  return input && !input.startsWith('team ') && input.includes(',');
}

// On this pin the team actions just install the ordered rosters. The start
// action switches in all leads before it runs any queued entry effects.
// Check every roster member and every callback reachable before those lines.
// A format or effect outside this proof keeps its whole joint request open.
function independentPreview(battle) {
  if (battle.turn !== 0 || battle.requestState !== 'teampreview'
    || !/^gen9championsvgc2026regm[cd](?:bo3)?$/.test(battle.format.id)
    || battle.format.customRules || battle.ruleTable.onChooseTeam?.length || battle.format.onBattleStart
    || battle.queue.list.length !== 1 || battle.queue.list[0].choice !== 'start') return false;
  for (const id of battle.ruleTable.keys()) {
    // On this pin Open Team Sheets only emits a room HTML update here.
    if (!'+*-!'.includes(id[0]) && id !== 'openteamsheets' && battle.dex.formats.get(id).onBattleStart) return false;
  }
  const callbacks = ['BeforeSwitchIn', 'ModifyBoost', 'ModifySpe'].flatMap(event =>
    ['', 'Any', 'Ally', 'Foe', 'Source'].map(scope => `on${scope}${event}`));
  if (callbacks.some(name => battle.findBattleEventHandlers(name).length || battle.findFieldEventHandlers(battle.field, name).length)) return false;
  return battle.sides.every(side => side.active.every(pokemon => !pokemon)
    && side.activeRequest?.teamPreview
    && !Object.keys(side.sideConditions).length && side.slotConditions.every(slot => !Object.keys(slot).length)
    && side.pokemon.every(pokemon => !pokemon.illusion && !pokemon.isActive && !pokemon.fainted
      && !battle.dex.conditions.getByID(pokemon.species.id).onBattleStart
      && !callbacks.some(name => battle.findPokemonEventHandlers(pokemon, name).length)));
}

function previewGroups(fork, index, inputs) {
  const trial = fork();
  try {
    const side = trial.sides[index];
    const groups = new Map();
    for (const entry of inputs) {
      const { input } = entry;
      if (!side.choose(input)) continue;
      const order = side.choice.actions.map(action => action.pokemon.position);
      const leads = JSON.stringify(order.slice(0, side.active.length));
      if (!groups.has(leads)) groups.set(leads, []);
      groups.get(leads).push(entry);
    }
    return groups;
  } finally {
    trial.destroy();
  }
}

function initialSwitches(fork, index, input, channel) {
  const trial = fork();
  try {
    const side = trial.sides[index];
    if (!side.choose(input)) throw new Error('Showdown rejected a previously accepted preview choice');
    for (const action of side.choice.actions) trial.runAction(action);
    const at = trial.log.length;
    // With no callbacks before the last lead enters, building the queue can
    // only schedule later work. The actual choice step still runs that queue.
    trial.queue.insertChoice = () => {};
    for (const [slot, pokemon] of side.pokemon.slice(0, side.active.length).entries()) {
      trial.actions.switchIn(pokemon, slot);
    }
    return channelLines(trial.log.slice(at), channel);
  } finally {
    trial.destroy();
  }
}

function screenPreview(battle, fork, options, observed, channel, spend, recordMismatch) {
  const at = channelLines(battle.log, channel).length;
  if (observed[at + 2] !== '|start') return options;
  const expected = options.map((_, side) => observed.slice(at + 3 + side * 2, at + 5 + side * 2));
  if (expected.some((lines, side) => lines.length !== 2
    || lines.some((line, slot) => !line.startsWith(`|switch|p${side + 1}${'ab'[slot]}:`)))) return options;
  const survivors = [];
  for (const [side, inputs] of options.entries()) {
    const kept = new Set();
    for (const group of previewGroups(fork, side, inputs).values()) {
      if (!spend('previewProbes')) return null;
      const lines = initialSwitches(fork, side, group[0].input, channel);
      const mismatch = lines.length === 2 ? lines.findIndex((line, slot) => line !== expected[side][slot]) : -1;
      if (mismatch < 0) {
        for (const entry of group) kept.add(entry);
      } else {
        recordMismatch?.(at + 3 + side * 2 + mismatch, lines[mismatch]);
      }
    }
    if (!kept.size) return null;
    survivors.push(inputs.filter(entry => kept.has(entry)));
  }
  return survivors;
}

const previewIsReviewed = () => simulatorAuditIdentity().previewMode === 'reviewed';

function previewOptions(battle, channel, observed, {
  preferred = [], spend, fork, recordMismatch, preview, previewCurrent = previewIsReviewed,
  singleOrders = battle.sides.map(side => sideChoices(side)),
}) {
  const options = (sizes = [], expected) => battle.sides.map((side, index) => {
    const singles = singleOrders[index];
    const hint = preferred[index];
    const slots = side.activeRequest.side.pokemon.length;
    const keepSingles = !sizes[0] || sizes[0][index] === expected[index];
    const keepComposites = side.active.length >= 2 && (!sizes[1] || sizes[1][index] === expected[index]);
    return (function* () {
      let rank = 0;
      if (explicitHint(hint)) yield { input: hint, rank: rank++ };
      for (const input of singles) {
        if (input === hint) continue;
        const entry = { input, rank: rank++ };
        if (keepSingles) yield entry;
      }
      if (keepComposites) for (const input of previewComposites(slots, singles)) {
        if (input !== hint) yield { input, rank: rank++ };
      }
    })();
  });
  if (!preview || !previewCurrent()) return options();

  let expected;
  const sizes = [];
  const mismatches = [];
  if (comparablePreviewSizes(battle)) {
    const at = channelLines(battle.log, channel).length;
    expected = previewSizeLines(observed.slice(at, at + 3));
    if (expected) for (const inputs of [['team', 'team'], ['team, team', 'team, team']]) {
      if (!spend('previewProbes')) break;
      let trial;
      try {
        trial = fork();
        sizes.push(previewSizeLines(previewProtocol(trial, inputs, channel)));
      } catch {
        // A failed size probe leaves the corresponding choices in the search.
        sizes.push(null);
      } finally {
        trial?.destroy();
      }
    }
    // Let an exclusion retain simulator evidence if both size classes fail.
    if (sizes[0] && sizes[1]) for (const [index, measured] of sizes[0].slice(0, 2).entries()) {
      if (measured !== expected[index] && sizes[1][index] !== expected[index]) {
        mismatches.push([at + index, measured]);
      }
    }
  }
  if (!previewCurrent()) return options();
  let candidates = options(sizes, expected);
  // The lead proof applies to single orders. Compounds can repeat roster
  // references and reorder leads, so only use it after both sizes rule them out.
  if (sizes[1] && sizes[1].slice(0, 2).every((line, i) => line !== expected[i])
    && !preferred.some(splitPreviewChoice) && independentPreview(battle)) {
    const singles = candidates.map(inputs => [...inputs]);
    candidates = screenPreview(battle, fork, singles, observed, channel, spend, (...args) => mismatches.push(args)) || [[], []];
    if (!previewCurrent()) return options();
  }
  for (const mismatch of mismatches) recordMismatch?.(...mismatch);
  return candidates;
}

function* uniquePreviewChoices(inputs, index, fork, spend) {
  const seen = new Set();
  for (const entry of inputs) {
    if (!spend('previewProbes')) return;
    const trial = fork();
    try {
      trial.strictChoices = false;
      const side = trial.sides[index];
      if (side.choose(entry.input) && side.isChoiceDone()) {
        const key = JSON.stringify(trial.toJSON().sides[index].choice);
        if (seen.has(key)) continue;
        seen.add(key);
      }
    } finally {
      trial.destroy();
    }
    yield entry;
  }
}

function previewChoicePairs(battle, channel, observed, options) {
  const { preferred = [], preview, previewCurrent = previewIsReviewed, fork, spend } = options;
  const product = (request, settings) => {
    let inputs = previewOptions(request, channel, observed, settings);
    // On the reviewed parser, without a format's team choice callback,
    // an accepted preview command only sets the side's pending choice.
    if (preview && !request.ruleTable.onChooseTeam?.length && previewCurrent()) {
      inputs = inputs.map((choices, i) => uniquePreviewChoices(choices, i, fork, spend));
    }
    return previewProduct(inputs);
  };
  if (!preview || preferred.length !== battle.sides.length || !preferred.every(explicitHint)) {
    return product(battle, options);
  }
  const singleOrders = battle.sides.map(side => sideChoices(side));
  return (function* () {
    // Keep screening work for the alternate rosters off the recorded path.
    yield preferred;
    const trial = fork();
    let remaining;
    try {
      remaining = product(trial, { ...options, singleOrders });
    } finally {
      trial.destroy();
    }
    for (const pair of remaining) {
      if (pair.some((input, i) => input !== preferred[i])) yield pair;
    }
  })();
}

function explicitHint(hint) {
  return hint && !/(?:^|,)\s*(?:auto|default)(?=\s|,|$)/.test(hint);
}

// State compares the simulator and live requests. Time stamps are room
// output, so strip their values while preserving all raw log positions.
export function choiceStateKey(battle, submittedSide) {
  const state = battle.toJSON();
  state.log = state.log.map(line => line.startsWith('|t:|') ? '|t:|' : line);
  if (submittedSide !== undefined) {
    // Side#getChoice reads this spelling only to write the input log.
    // Keep the entire action, its targets, and all parser side effects.
    for (const action of state.sides[submittedSide].choice.actions) delete action.originalChoice;
  }
  return JSON.stringify([state, battle.sides.map(side => [side.activeRequest, side.team]), battle.deserialized]);
}

function simulate(fork, choices, observed, channel, recordMismatch, rejected) {
  const trial = fork();
  const compoundPreview = trial.requestState === 'teampreview' && choices.some(splitPreviewChoice);
  trial.strictChoices = false;
  const stop = () => { throw drawPending; };
  trial.prng.random = trial.prng.randomChance = trial.prng.rng.next = stop;
  trial.prng.clone = trial.prng.setSeed = trial.resetRNG = stop;
  try {
    if (!applyJointChoice(trial, choices, rejected)) return false;
    checkPrefix(trial, observed, channel, recordMismatch);
    // A compound preview can leave repeated Pokémon references in a
    // roster. Keep the continuation instead of merging serialized states.
    return compoundPreview ? drawPending : choiceStateKey(trial);
  } catch (error) {
    if (error === drawPending) {
      try {
        checkPrefix(trial, observed, channel, recordMismatch);
        return drawPending;
      } catch (mismatch) {
        if (mismatch !== diverged) throw mismatch;
        return false;
      }
    }
    if (error !== diverged) throw error;
    return false;
  } finally {
    trial.destroy();
  }
}

// The fork factory owns the request state because the search may consume
// these options after destroying the live battle. A draw stops the probe
// and leaves the choice for the caller's draw search.
export function choicePairs(battle, channel, observed, {
  preferred = [], spend = () => true, recordMismatch, fork, preview, previewCurrent, screen = true,
} = {}) {
  if (battle.gameType !== 'doubles' || !battle.format.mod.startsWith('champions')) throw unknownChoice;
  return battle.requestState === 'teampreview'
    ? previewChoicePairs(battle, channel, observed, { preferred, spend, fork, recordMismatch, preview: screen && preview, previewCurrent })
    : orderedChoicePairs(battle.sides.map((side, i) => {
      const choices = sideChoices(side, screen);
      return explicitHint(preferred[i]) && choices[0] !== null ? [...new Set([preferred[i], ...choices])] : choices;
    }));
}

export function jointChoices(battle, channel, observed, { spend = () => true, recordMismatch, fork, ...options }) {
  const pairs = choicePairs(battle, channel, observed, { ...options, spend, recordMismatch, fork });
  return (function* () {
    const invalidFirst = new Set();
    const successors = new Set();
    for (const choices of pairs) {
      if (invalidFirst.has(choices[0])) continue;
      if (!spend('choiceProbes')) return;
      const rejected = i => {
        // The simulator rejected p1 before receiving p2's input or drawing
        // any dice. Every pair with this same first input fails identically.
        if (i === 0) invalidFirst.add(choices[0]);
      };
      const state = simulate(fork, choices, observed, channel, recordMismatch, rejected);
      if (!state) continue;
      // Only a completed step has a comparable state. A mid-draw fork
      // retains its original choice and every possible continuation.
      if (state !== drawPending) {
        if (successors.has(state)) continue;
        successors.add(state);
      }
      yield choices;
    }
  })();
}

// Spell the parser's inputs independently of sideChoices. Full team orders
// cover partial orders and other list spellings. Switch names map to a slot.
// The parser aliases skip to pass and auto to default.
function* referenceChoices(side, hint, acceptsPrefix) {
  const { activeRequest: request } = side;
  const slots = request.side.pokemon.map((_, i) => i + 1);
  if (hint) yield hint;
  yield 'default';
  if (request.teamPreview) {
    yield 'team';
    const size = side.pickedTeamSize();
    function* fill(order, available) {
      if (order.length === size) {
        yield `team [${order.join(',')}]`;
      } else {
        for (const slot of available) yield* fill([...order, slot], available.filter(other => other !== slot));
      }
    }
    yield* fill([], slots);
    return;
  }

  const switches = slots.map(slot => `switch ${slot}`);
  const actions = (request.active || request.forceSwitch).map(slot => {
    // Explicit passes also represent the slots Side.getChoiceIndex skips.
    if (!slot) return ['pass'];
    const inputs = ['pass', ...switches];
    if (request.forceSwitch) return [...inputs, 'switch'];
    inputs.push('move', 'testfight');
    const add = (input, suffix = '') => {
      inputs.push(input + suffix);
      // Side.choose parses locations -3 through 3, excluding zero.
      // Leave targeting and all restrictions to the parser.
      for (let loc = -3; loc <= 3; loc++) if (loc) inputs.push(`${input} ${loc}${suffix}`);
    };
    for (const [j, move] of slot.moves.entries()) {
      const base = `move ${j + 1}`;
      const flags = [
        [true, ''], [slot.canMegaEvo, ' mega'], [slot.canMegaEvoX, ' megax'], [slot.canMegaEvoY, ' megay'],
        [slot.canUltraBurst, ' ultra'], [slot.canTerastallize, ' terastallize'],
        [slot.canDynamax && slot.maxMoves?.maxMoves[j], ' dynamax'], [slot.canZMove?.[j], ' zmove'],
      ];
      for (const [offered, flag] of flags) {
        if (!offered) continue;
        add(base, flag);
        // A name defaults a missing target to normal. With a target, it
        // selects the same slot and target type as its numeric spelling.
        if (!move.target) add(`move ${move.id}`, flag);
      }
    }
    return inputs;
  });
  for (const a of actions[0]) {
    if (!acceptsPrefix(a)) continue;
    yield a;
    yield `${a}, default`;
    for (const b of actions[1]) yield `${a}, ${b}`;
  }
}

const trialLimit = Symbol('choice verification trial limit');
const restoreFailed = Symbol('choice verification restore failed');

function samplePreviewComposites(side, index, channel, trialFor, hint, generated, { preview, fork, charge }) {
  const slots = side.activeRequest.side.pokemon.length;
  const picked = side.pickedTeamSize();
  const lastOrder = slots < 10
    ? Array.from({ length: picked }, (_, i) => slots - i).join('')
    : String(slots);
  const protocol = input => trialFor(input, trial => {
    const at = trial.log.length;
    const choices = ['team', 'team'];
    choices[index] = input;
    trial.strictChoices = false;
    if (!applyJointChoice(trial, choices)) return null;
    if (!trial.ended && (!trial.requestState || trial.requestState === 'teampreview')) {
      throw new Error('preview probe did not reach the next request');
    }
    return channelLines(trial.log.slice(at), channel);
  });

  // Keep the opposing order and the starting PRNG the same for each trial.
  // Compare the entire projected step through the next request, including
  // leads and entry effects. The size-only production screen cannot certify
  // that two orders have the same continuation.
  const singleOutcomes = new Set();
  let single;
  for (const input of new Set(referenceChoices(side, null))) {
    const outcome = protocol(input);
    if (!outcome) continue;
    single ??= outcome;
    singleOutcomes.add(JSON.stringify(outcome));
  }
  const explicitOrder = `team ${lastOrder}`;
  const candidates = new Map([
    ['team, team', ' team, team'],
    [` ${explicitOrder}, ${explicitOrder}`, ` ${explicitOrder}, ${explicitOrder}`],
    [`default, ${explicitOrder}`, ` team, ${explicitOrder}`],
    [`team, ${explicitOrder}`, ` team, ${explicitOrder}`],
    [` ${explicitOrder}, team`, ` ${explicitOrder}, team`],
    ['team, default', 'team'],
  ]);
  if (hint && !candidates.has(hint)) candidates.set(hint, hint);
  const novel = new Map();
  let sampled = 0;
  for (const [input, likelyRepresentative] of candidates) {
    const outcome = protocol(input);
    if (!outcome) continue;
    sampled++;
    const key = JSON.stringify(outcome);
    if (!single || singleOutcomes.has(key)) continue;
    if (!novel.has(key)) novel.set(key, { input, outcome, single, representative: null, likely: new Set() });
    novel.get(key).likely.add(likelyRepresentative);
  }
  if (!novel.size) {
    const reason = single && sampled ? 'composites sampled, none new' : 'compound preview outcomes could not be compared';
    return { sampled, newOutcomes: [], reason };
  }

  const battle = side.battle;
  const prefix = channelLines(battle.log, channel);
  const singleOrders = battle.sides.map((player, i) => i === index ? generated : sideChoices(player));
  const protocols = new Map();
  const run = input => {
    if (!protocols.has(input)) protocols.set(input, JSON.stringify(protocol(input)));
    return protocols.get(input);
  };
  let incomplete = false;
  const missing = [];
  const newOutcomes = [];
  for (const [key, { likely, ...result }] of novel) {
    const options = previewOptions(battle, channel, [...prefix, ...result.outcome], {
      preview, singleOrders, fork, spend: charge,
    })[index];
    const fallback = [];
    let limited = false;
    // Test only choices the active production screen would keep for this
    // outcome. A different spelling may still reproduce the entire step.
    for (const { input } of options) {
      if (!splitPreviewChoice(input)) continue; // The single-order outcomes were already compared.
      if (likely.has(input)) {
        if (run(input) !== key) continue;
        result.representative = input;
        break;
      }
      if (fallback.length < 32) fallback.push(input);
      else limited = true;
    }
    result.representative ??= fallback.find(input => run(input) === key) ?? null;
    if (!result.representative) {
      if (limited) incomplete = true;
      else missing.push(result.input);
    }
    newOutcomes.push(result);
  }
  const reason = incomplete ? 'compound preview representative limit'
    : 'composites sampled, new outcomes covered';
  return { sampled, newOutcomes, reason, incomplete, missing };
}

// Equal parser states represent the same continuation for every opposing
// input, random continuation and observer. Stop before Showdown commits the
// choices for the parser audit. The preview sample runs to the next request.
export function verifySideChoices(side, hint, generated, { index, fork, spend, channel = 0, preview }) {
  let trials = 0;
  let probeInput;
  const charge = () => {
    if (!spend()) throw trialLimit;
    trials++;
    return true;
  };
  const trialFor = (input, inspect) => {
    charge();
    probeInput = input;
    const trial = fork();
    if (!trial) throw restoreFailed;
    try {
      return inspect(trial);
    } finally {
      trial.destroy();
    }
  };
  const probe = (input, prefix = false) => trialFor(input, trial => {
    trial.strictChoices = false;
    trial.commitChoices = () => {};
    const stop = () => { throw drawPending; };
    trial.prng.random = trial.prng.randomChance = trial.prng.rng.next = stop;
    trial.prng.clone = trial.prng.setSeed = trial.resetRNG = stop;
    const player = trial.sides[index];
    if (prefix) return player.choose(input);
    return trial.choose(player.id, input) ? choiceStateKey(trial, index) : null;
  });
  const report = (status, details) => ({ side: side.id, status, trials, ...details });
  try {
    if (side.activeRequest.wait) {
      return generated.includes(null) ? report('verified') : report('different', { missing: [null], unexplored: [null] });
    }
    const seen = new Set(generated);
    const novel = new Map();
    const compound = side.activeRequest.teamPreview && side.active.length > 1;
    const compoundHint = compound && splitPreviewChoice(hint) ? hint : null;
    let hintKey;
    for (const input of referenceChoices(side, compoundHint ? null : hint, input => probe(input, true))) {
      if (seen.has(input)) continue;
      seen.add(input);
      const key = probe(input);
      if (input === hint && explicitHint(hint)) hintKey = key;
      if (key !== null && !novel.has(key)) novel.set(key, input);
    }
    for (const input of generated) {
      if (!novel.size) break;
      novel.delete(probe(input));
    }
    const missing = [...novel.values()];
    // jointChoices also tries an explicit recorded hint even when the
    // generator did not produce it.
    novel.delete(hintKey);
    const unexplored = [...novel.values()];
    if (compound) {
      const { reason, incomplete, missing: missingCompounds = [], ...compoundCheck } =
        samplePreviewComposites(side, index, channel, trialFor, compoundHint, generated, { preview, fork, charge });
      for (const input of missingCompounds) {
        missing.push(input);
        if (input !== hint || !explicitHint(hint)) unexplored.push(input);
      }
      if (incomplete) return report('unverified', { reason, preview: compoundCheck });
      return missing.length ? report('different', { missing, unexplored, preview: compoundCheck })
        : report('unverified', { reason, preview: compoundCheck });
    }
    return missing.length ? report('different', { missing, unexplored }) : report('verified');
  } catch (error) {
    const reason = error === trialLimit ? 'choice verification trial limit'
      : error === drawPending ? 'randomness during choice parsing'
      : error === restoreFailed ? 'unrestorable choice request'
      : `choice verification probe failed: ${error instanceof Error ? error.message : String(error)}`;
    return report('unverified', { reason, input: probeInput });
  }
}

export function verifyChoiceWindow(battle, preferred, { fork, limit, channel, preview }) {
  let remaining = limit;
  const spend = () => remaining-- > 0;
  const reviewedPreview = preview && battle.requestState === 'teampreview';
  const changed = () => simulatorAuditIdentity().previewMode !== 'reviewed';
  return battle.sides.map((side, index) => {
    try {
      if (reviewedPreview && changed()) {
        return { side: side.id, status: 'unverified', trials: 0, reason: 'simulator modules changed before preview verification' };
      }
      const result = verifySideChoices(side, preferred[index], sideChoices(side), { index, fork, spend, channel, preview });
      if (reviewedPreview && changed()) {
        return { side: side.id, status: 'unverified', trials: result.trials, reason: 'simulator modules changed during preview verification' };
      }
      return result;
    } catch (error) {
      if (error !== unknownChoice) throw error;
      return { side: side.id, status: 'unverified', trials: 0, reason: error };
    }
  });
}

// Recorded actions and reseeds only order the search. In particular, a
// candidate whose actions open different replacement requests can continue
// from those requests. Player updates and forced endings are external inputs
// and are applied at their positions in the visible protocol.
export function choicePlan(commands) {
  const players = [];
  const hints = [];
  const external = [];
  const reseeds = [];
  for (const command of commands) {
    const { type, arg } = command;
    if (type === 'p1' || type === 'p2') {
      if (arg === 'undo') throw unknownChoice;
      hints.push(command);
    } else if (type === 'player' && !hints.length) {
      players.push(command);
    } else if (type === 'player' || type.startsWith('force')) {
      external.push(command);
    } else if (type === 'reseed') {
      reseeds.push({ after: hints.length, arg });
    }
  }
  return { players, hints, external, reseeds };
}

export function nextChoiceWindow(battle, plan, cursor, prefer, observed, channel, recordMismatch) {
  while (true) {
    checkPrefix(battle, observed, channel, recordMismatch);
    const got = channelLines(battle.log, channel);
    const [kind, field] = observed[got.length]?.split('|').slice(1) || [];
    const prefix = got.length <= observed.length && got.every((line, i) => line === observed[i]);
    const event = plan.external[cursor.external];
    if (prefix && event?.type === 'player' && kind === 'player' && event.side === field) {
      battle.setPlayer(event.side, event.player);
      cursor.external++;
      continue;
    }
    if (prefix && event?.type.startsWith('force') && got.length === observed.length - 1) {
      const method = event.type === 'forcelose' ? 'lose' : 'win';
      const arg = method === 'lose' ? event.arg : event.arg || null;
      battle[method](arg);
      cursor.external++;
      continue;
    }
    if (prefix && got.length === observed.length) return null;
    if (battle.ended) {
      const i = got.findIndex((line, at) => line !== observed[at]);
      recordMismatch?.(i < 0 ? got.length : i, got[i]);
      throw diverged;
    }
    if (!battle.requestState) throw unknownChoice;
    while (plan.reseeds[cursor.reseed]?.after <= cursor.action) prefer.setSeed(plan.reseeds[cursor.reseed++].arg);
    return battle.sides.map(side => {
      if (!side.activeRequest) throw unknownChoice;
      if (side.activeRequest.wait) return null;
      const hint = plan.hints[cursor.action++];
      return hint?.type === side.id ? hint.arg : null;
    });
  }
}

export function playChoicePlan(battle, plan, observed, channel, prefer, nextChoice, recordMismatch) {
  for (const { side, player } of plan.players) {
    battle.setPlayer(side, player);
  }
  const cursor = { action: 0, external: 0, reseed: 0 };
  while (true) {
    const preferred = nextChoiceWindow(battle, plan, cursor, prefer, observed, channel, recordMismatch);
    if (!preferred) return;
    if (!applyJointChoice(battle, nextChoice(preferred, cursor))) throw diverged;
  }
}
