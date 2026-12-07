import { createRequire } from 'node:module';

import { battleLines } from './protocol.mjs';

const require = createRequire(import.meta.url);
const { Battle } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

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
    assertFields('stats', pokemon.stats, ['atk', 'def', 'spa', 'spd', 'spe']);
  }
  // Ally requests are for multi battles. noCancel and update describe the
  // private request exchange and do not add a choice to a fresh request.
  if (request.ally) throw unknownChoice;
  for (const slot of request.active || []) {
    if (!slot) continue;
    assertFields('PokemonMoveRequestData', slot);
    for (const move of slot.moves) assertFields('MoveRequestData', move);
    for (const option of slot.canZMove || []) {
      if (option) assertFields('canZMove entry', option, ['move', 'target']);
    }
    if (slot.maxMoves) {
      assertFields('DynamaxOptions', slot.maxMoves);
      for (const option of slot.maxMoves.maxMoves) assertFields('maxMoves entry', option, ['move', 'target', 'disabled']);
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

function moveOptions(side, slot, actor, reference) {
  const { battle } = side;
  const locations = Array.from({ length: battle.activePerHalf }, (_, i) => i + 1).flatMap(loc => [-loc, loc]);
  const actions = ['move']; // Showdown's Fight button may select a move with an automatic target.
  const add = (base, target, suffix = '') => {
    const targets = reference ? [0, ...locations] : battle.actions.targetTypeChoices(target)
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

function sideChoices(side, reference = false) {
  const request = side.activeRequest;
  if (!request?.side) throw unknownChoice;
  assertRequest(request);
  if (side.isChoiceDone()) return [null];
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
    const actions = reference || (request.forceSwitch && side.choice.forcedPassesLeft) ? ['pass'] : [];
    for (const [j, target] of pokemon.entries()) {
      if (reference || (actor.reviving ? fainted(target) : !target.active && !fainted(target))) actions.push(`switch ${j + 1}`);
    }
    // A hidden lock or disabled move can change the eventual action.
    // Leave even reported disabled moves to Showdown's choice parser.
    if (request.active) actions.push(...moveOptions(side, slot, side.active[i], reference));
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
  for (const [i, choice] of choices.entries()) {
    if (choice === null || battle.choose(battle.sides[i].id, choice)) continue;
    rejected?.(i);
    return false;
  }
  return true;
}

const drawPending = Symbol('unsettled draw');

function forkAtRequest(battle) {
  const state = battle.toJSON();
  const requests = battle.sides.map(side => side.activeRequest);
  const originalTeams = battle.sides.map((side, i) => {
    // Showdown encodes team order with holes after preview omits a Pokémon.
    // Decode the selected team, then restore the original roster and exact
    // request. Rebuilding the request can rerun lock and trapping events.
    const entries = side.team.map(set => ({ slot: side.pokemon.findIndex(p => p.set === set), set }));
    const selected = entries.filter(({ slot }) => slot >= 0);
    if (selected.length !== side.pokemon.length || new Set(selected.map(({ slot }) => slot)).size !== selected.length) {
      throw unknownChoice;
    }
    state.sides[i].team = selected.map(({ slot }) => slot + 1).join(selected.length > 9 ? ',' : '');
    state.sides[i].activeRequest = null;
    return entries;
  });
  const snapshot = JSON.stringify({ state, requests, originalTeams });
  const { deserialized } = battle;
  return () => {
    const { state: saved, requests: offered, originalTeams: teams } = JSON.parse(snapshot);
    const trial = Battle.fromJSON(saved);
    trial.restart(() => {});
    trial.deserialized = deserialized;
    for (const [i, side] of trial.sides.entries()) {
      side.activeRequest = offered[i];
      side.team = teams[i].map(({ slot, set }) => slot < 0 ? set : side.pokemon[slot].set);
    }
    return trial;
  };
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
    return true;
  } catch (error) {
    if (error === drawPending) {
      try {
        checkPrefix(trial, observed, channel, recordMismatch);
        return true;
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

// Snapshot immediately: the search may consume these options after tearing
// down the live battle. A surviving option that reaches a draw still needs
// the caller's draw search before it can prove a match or exclusion.
export function jointChoices(battle, channel, observed, { preferred = [], spend = () => true, recordMismatch } = {}) {
  if (battle.gameType !== 'doubles' || !battle.format.mod.startsWith('champions')) throw unknownChoice;
  const options = battle.sides.map((side, i) => {
    const choices = sideChoices(side);
    return preferred[i] && choices[0] !== null ? [...new Set([preferred[i], ...choices])] : choices;
  });
  const fork = forkAtRequest(battle);
  return (function* () {
    const invalidFirst = new Set();
    for (const choices of crossProduct(options)) {
      if (invalidFirst.has(choices[0])) continue;
      if (!spend()) return;
      const rejected = i => {
        // The simulator rejected p1 before receiving p2's input or drawing
        // any dice. Every pair with this same first input fails identically.
        if (i === 0) invalidFirst.add(choices[0]);
      };
      if (simulate(fork, choices, observed, channel, recordMismatch, rejected)) yield choices;
    }
  })();
}

// Compare the frontier with a full product whose inputs also include
// rejected target locations and switches. A branch stopped at a draw
// stays in the reference too, since its next line is still undecided.
export function verifyJointChoices(battle, channel, observed, preferred) {
  const generated = new Set([...jointChoices(battle, channel, observed, { preferred })].map(choices => JSON.stringify(choices)));
  const options = battle.sides.map((side, i) => {
    const choices = sideChoices(side, true);
    return preferred[i] && choices[0] !== null ? [preferred[i], ...choices] : choices;
  });
  const fork = forkAtRequest(battle);
  if (!generated.has(JSON.stringify(preferred))) {
    throw new Error(`Turn ${battle.turn} ${battle.requestState}: choice generator lost the recorded choices ${JSON.stringify(preferred)}`);
  }
  for (const choices of crossProduct(options)) {
    if (!generated.has(JSON.stringify(choices)) && simulate(fork, choices, observed, channel)) {
      throw new Error(`Turn ${battle.turn} ${battle.requestState}: choice generator lost ${JSON.stringify(choices)}`);
    }
  }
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
      if (event.type === 'forcelose') battle.lose(event.arg);
      else battle.win(event.arg || null);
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
      if (side.isChoiceDone()) return null;
      const hint = plan.hints[cursor.action++];
      return hint?.type === side.id ? hint.arg : null;
    });
  }
}

export function playChoicePlan(battle, plan, observed, channel, prefer, nextChoice, recordMismatch) {
  for (const { side, player } of plan.players) battle.setPlayer(side, player);
  const cursor = { action: 0, external: 0, reseed: 0 };
  while (true) {
    const preferred = nextChoiceWindow(battle, plan, cursor, prefer, observed, channel, recordMismatch);
    if (!preferred) return;
    if (!applyJointChoice(battle, nextChoice(preferred))) throw diverged;
  }
}
