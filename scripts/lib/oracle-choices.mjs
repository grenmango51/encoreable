import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, sep } from 'node:path';

import { battleLines } from './protocol.mjs';

const require = createRequire(import.meta.url);
const { Dex } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

// The startup proof was reviewed on 7aa073f. Include the package entry
// point, loaders, and every module the installed simulator actually loaded.
const reviewedFingerprint = 'aa0d43b3ce6a0ea90db1eb73c540c2ef02d2272f1172ead9978e33ea8d04c4bc';
const sourceHashes = new Map();
let simulatorRoot;
let loadedFormats = false;

export function simulatorAuditIdentity() {
  let simulatorFingerprint = null;
  try {
    simulatorRoot ??= dirname(require.resolve('pokemon-showdown/package.json')) + sep;
    if (!loadedFormats) {
      // Load every Champions format's mod before taking the fingerprint, so
      // recordings in different Champions formats share a resume identity.
      for (const format of Dex.formats.all()) {
        if (format.mod.startsWith('champions')) Dex.forFormat(format);
      }
      loadedFormats = true;
    }
    const files = Object.keys(require.cache).filter(file => file.startsWith(simulatorRoot)).sort();
    const sources = files.map(file => {
      const { dev, ino, size, mtimeMs, ctimeMs } = statSync(file);
      const stamp = `${dev}:${ino}:${size}:${mtimeMs}:${ctimeMs}`;
      let saved = sourceHashes.get(file);
      if (saved?.stamp !== stamp) {
        saved = { stamp, hash: createHash('sha256').update(readFileSync(file)).digest('hex') };
        sourceHashes.set(file, saved);
      }
      return [file.slice(simulatorRoot.length).split(sep).join('/'), saved.hash];
    });
    simulatorFingerprint = createHash('sha256').update(JSON.stringify(sources)).digest('hex');
  } catch {} // An unreadable source keeps preview screening off.
  return { simulatorFingerprint, previewMode: simulatorFingerprint === reviewedFingerprint ? 'reviewed' : 'full' };
}

export const channelLines = (raw, channel) => battleLines(extractChannelMessages(raw.join('\n'), [channel])[channel]);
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
  const move = log[lastMoveLine];
  if (!move.startsWith('|move|')) return;
  const identity = move.split('|', 4).join('|') + '|';
  if (!observed[prefix.length]?.startsWith(identity)) {
    recordMismatch?.(prefix.length, move);
    throw diverged;
  }
  check(channelLines(log.slice(lastMoveLine + 1), channel), prefix.length + 1);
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
  const locations = Array.from({ length: battle.activePerHalf }, (_, i) => i + 1).flatMap(loc => [-loc, loc]);
  const actions = ['move']; // Showdown's Fight button may select a move with an automatic target.
  const add = (base, target, suffix = '') => {
    const targets = battle.actions.targetTypeChoices(target)
      ? locations.filter(loc => battle.validTargetLoc(loc, actor, target)) : [0];
    for (const loc of targets) actions.push(base + (loc ? ` ${loc}` : '') + suffix);
  };
  for (const [i, move] of slot.moves.entries()) {
    const base = `move ${i + 1}`;
    const max = slot.maxMoves?.maxMoves[i];
    // An already Dynamaxed actor's numeric move uses the Max Move target.
    add(base, max && !slot.canDynamax ? max.target : move.target);
    // Showdown's name parser defaults a missing request target to 'normal'.
    if (!move.target) add(`move ${move.id}`, 'normal');
    for (const [field, mode] of Object.entries(modes)) {
      if (!slot[field]) continue;
      const option = mode === 'zmove' ? slot.canZMove[i] : mode === 'dynamax' ? max : move;
      if (!option) continue;
      add(base, option.target, ` ${mode}`);
      if (!move.target && option === move) add(`move ${move.id}`, 'normal', ` ${mode}`);
    }
  }
  return actions;
}

const fainted = pokemon => pokemon.condition.endsWith(' fnt');

function sideChoices(side) {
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
    if (!slot || (!request.forceSwitch && (actor.commanding || fainted(actor)))) return ['pass'];
    const actions = request.forceSwitch && side.choice.forcedPassesLeft ? ['pass'] : [];
    for (const [j, target] of pokemon.entries()) {
      if (actor.reviving ? fainted(target) : !target.active && !fainted(target)) actions.push(`switch ${j + 1}`);
    }
    // A hidden lock or disabled move can change the eventual action.
    // Leave even reported disabled moves to Showdown's choice parser.
    if (request.active) actions.push(...moveOptions(side, slot, side.active[i]));
    return actions;
  });
  return first.flatMap(a => second.map(b => `${a}, ${b}`));
}

function* crossProduct(options) {
  const [left, right] = options;
  // Both recorded choices go first. If one must change, try alternatives
  // for both sides before running through either side's whole list.
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if (i < left.length) {
      for (let j = 0; j <= i && j < right.length; j++) yield [left[i], right[j]];
    }
    if (i < right.length) {
      for (let j = 0; j < i && j < left.length; j++) yield [left[j], right[i]];
    }
  }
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
    for (const input of inputs) {
      if (!side.choose(input)) continue;
      const order = side.choice.actions.map(action => action.pokemon.position);
      const leads = JSON.stringify(order.slice(0, side.active.length));
      if (!groups.has(leads)) groups.set(leads, []);
      groups.get(leads).push(input);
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
    const kept = [];
    for (const group of previewGroups(fork, side, inputs).values()) {
      if (!spend('previewProbes')) return null;
      const lines = initialSwitches(fork, side, group[0], channel);
      const mismatch = lines.length === 2 ? lines.findIndex((line, slot) => line !== expected[side][slot]) : -1;
      if (mismatch < 0) kept.push(...group);
      else recordMismatch?.(at + 3 + side * 2 + mismatch, lines[mismatch]);
    }
    if (!kept.length) return null;
    survivors.push(kept);
  }
  return survivors;
}

export function explicitHint(hint) {
  return hint && !/(?:^|,)\s*(?:auto|default)(?=\s|,|$)/.test(hint);
}

// State compares the simulator and live requests. Time stamps are room
// output, so strip their values while preserving all raw log positions.
export function choiceStateKey(battle) {
  const state = battle.toJSON();
  state.log = state.log.map(line => line.startsWith('|t:|') ? '|t:|' : line);
  return JSON.stringify([state, battle.sides.map(side => [side.activeRequest, side.team]), battle.deserialized]);
}

function simulate(fork, choices, observed, channel, recordMismatch, rejected) {
  const trial = fork();
  trial.strictChoices = false;
  const stop = () => { throw drawPending; };
  trial.prng.random = trial.prng.randomChance = trial.prng.rng.next = stop;
  trial.prng.clone = trial.prng.setSeed = trial.resetRNG = stop;
  try {
    if (!applyJointChoice(trial, choices, rejected)) return false;
    checkPrefix(trial, observed, channel, recordMismatch);
    return choiceStateKey(trial);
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
export function jointChoices(battle, channel, observed, { preferred = [], spend = () => true, recordMismatch, merged, fork, preview }) {
  if (battle.gameType !== 'doubles' || !battle.format.mod.startsWith('champions')) throw unknownChoice;
  let options = battle.sides.map((side, i) => {
    const choices = sideChoices(side);
    return explicitHint(preferred[i]) && choices[0] !== null ? [...new Set([preferred[i], ...choices])] : choices;
  });
  if (preview && battle.requestState === 'teampreview'
    && simulatorAuditIdentity().previewMode === 'reviewed' && independentPreview(battle)) {
    const mismatches = [];
    const screened = screenPreview(battle, fork, options, observed, channel, spend, (...args) => mismatches.push(args));
    if (simulatorAuditIdentity().previewMode === 'reviewed') {
      options = screened;
      for (const mismatch of mismatches) recordMismatch?.(...mismatch);
    }
  }
  return (function* () {
    if (!options) return;
    const invalidFirst = new Set();
    const successors = new Map();
    for (const choices of crossProduct(options)) {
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
        if (successors.has(state)) {
          merged?.set(JSON.stringify(choices), successors.get(state));
          continue;
        }
        successors.set(state, choices);
      }
      yield choices;
    }
  })();
}

// The old per-slot choice product, kept independent of sideChoices and
// the preview planner. The reference leaves switch availability, passes
// and hidden move restrictions to the ordinary Showdown choice parser.
function referenceChoices(side, hint) {
  const { activeRequest: request, battle } = side;
  if (!request?.side) throw unknownChoice;
  if (request.wait) return [null];
  const slots = request.side.pokemon.map((_, i) => i + 1);
  const result = explicitHint(hint) ? [hint] : [];
  if (request.teamPreview) {
    const fill = (order, available) => {
      if (order.length === side.pickedTeamSize()) {
        result.push(`team [${order.join(',')}]`);
        return;
      }
      for (const slot of available) fill([...order, slot], available.filter(other => other !== slot));
    };
    if (battle.ruleTable.onChooseTeam?.length) result.push('team');
    fill([], slots);
  } else {
    const switches = slots.map(slot => `switch ${slot}`);
    const actions = (request.active || request.forceSwitch).map((slot, i) => {
      if (!slot) return ['pass'];
      const inputs = ['pass', ...switches];
      if (request.forceSwitch || !side.active[i]) return inputs;
      inputs.push('move');
      const add = (input, suffix = '') => {
        inputs.push(input + suffix);
        // These are the locations Side.choose can parse. Whether the move
        // can use one, or needs a target at all, is up to Showdown.
        for (const loc of [-3, -2, -1, 1, 2, 3]) inputs.push(`${input} ${loc}${suffix}`);
      };
      for (const [j, move] of slot.moves.entries()) {
        const base = `move ${j + 1}`;
        const max = slot.maxMoves?.maxMoves[j];
        add(base);
        if (!move.target) add(`move ${move.id}`);
        const flags = [
          [slot.canMegaEvo, 'mega'], [slot.canMegaEvoX, 'megax'], [slot.canMegaEvoY, 'megay'],
          [slot.canUltraBurst, 'ultra'], [slot.canTerastallize, 'terastallize'],
        ];
        for (const [offered, flag] of flags) {
          if (!offered) continue;
          add(base, ` ${flag}`);
          if (!move.target) add(`move ${move.id}`, ` ${flag}`);
        }
        if (slot.canDynamax && max) add(base, ' dynamax');
        if (slot.canZMove?.[j]) add(base, ' zmove');
      }
      return inputs;
    });
    for (const a of actions[0]) for (const b of actions[1]) result.push(`${a}, ${b}`);
  }
  return [...new Set(result)];
}

const firstRejected = Symbol('first input rejected');

function referenceStep(trial, choices, observed, channel) {
  for (const [i, side] of trial.sides.entries()) {
    const request = side.activeRequest;
    if (!request || (choices[i] === null) !== !!request.wait) return null;
  }
  for (const [i, input] of choices.entries()) {
    if (input !== null && !trial.choose(trial.sides[i].id, input)) return i === 0 ? firstRejected : null;
  }
  // Compare only after Showdown has completed the whole step, without the
  // generator's speculative prefix checks.
  const got = battleLines(extractChannelMessages(trial.log.join('\n'), [channel])[channel]);
  return got.every((line, i) => line === observed[i]) ? choiceStateKey(trial) : null;
}

export function verifyJointChoices(battle, channel, observed, preferred, { fresh, fork, searchDraws, limit, preview }) {
  let trials = 0;
  const reasons = new Set();
  const spend = () => {
    if (trials < limit) {
      trials++;
      return true;
    }
    reasons.add('choice verification step limit');
    return false;
  };
  const result = () => ({ trials, reasons: [...reasons] });
  const merged = new Map();
  const options = [...jointChoices(battle, channel, observed, { preferred, merged, spend, fork, preview })];
  if (reasons.size) return result();
  const generated = new Set(options.map(choices => JSON.stringify(choices)));
  const ref = fresh();
  let reference;
  try {
    if (ref.turn !== battle.turn || ref.requestState !== battle.requestState
      || JSON.stringify(ref.sides.map(side => side.activeRequest)) !== JSON.stringify(battle.sides.map(side => side.activeRequest))
      || JSON.stringify(channelLines(ref.log, channel)) !== JSON.stringify(channelLines(battle.log, channel))) {
      throw new Error('Fresh Showdown replay did not recover the oracle request');
    }
    reference = ref.sides.map((side, i) => referenceChoices(side, preferred[i]));
  } finally {
    ref.destroy();
  }
  const representatives = new Map();
  const rejected = new Set();
  for (const a of reference[0]) for (const b of reference[1]) {
    if (rejected.has(a)) continue;
    const choices = [a, b];
    const key = JSON.stringify(choices);
    if (generated.has(key)) continue;
    const kept = merged.get(key);
    if (kept && !representatives.has(kept)) {
      const states = new Set();
      const checked = searchDraws(spend, trial => {
        const state = referenceStep(trial, kept, observed, channel);
        if (typeof state === 'string') states.add(state);
        return null;
      });
      for (const reason of checked.reasons) reasons.add(reason);
      if (reasons.has('choice verification step limit')) return result();
      representatives.set(kept, checked.reasons.length ? null : states);
    }
    const equivalents = representatives.get(kept);
    if (equivalents === null) continue;
    const checked = searchDraws(spend, (trial, drew) => {
      const state = referenceStep(trial, choices, observed, channel);
      if (state === firstRejected) return drew ? null : firstRejected;
      return equivalents?.has(state) ? null : state;
    });
    if (checked.found === firstRejected) rejected.add(a);
    else if (checked.found) throw new Error(`Turn ${battle.turn} ${battle.requestState}: choice generator lost ${key}`);
    for (const reason of checked.reasons) reasons.add(reason);
    if (reasons.has('choice verification step limit')) return result();
  }
  return result();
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
