import { createHash } from 'node:crypto';
import { createRequire } from 'module';

import { battleLines, firstDivergence } from './protocol.mjs';
import { inputLogLines } from './truncate.mjs';
import { BUDGET, SPAN, STAT_IDS, canonicalNatureName, cloneKnowledge, containsSpread, fullEvs } from './inference/knowledge.mjs';
import { maskKeys, rangesOf } from './inference/knowledge.mjs';
import { evidencePass } from './inference/evidence.mjs';
import { inferSpreads } from './inference/infer.mjs';
import { indexJoints, linksAllow } from './inference/joints.mjs';
import { usageSpreads } from './mimic.mjs';
import { setsFromLog } from './replay-source.mjs';
import { spreadAt } from './inference/knowledge.mjs';
import { firstDivergence as firstFuzzDivergence } from './protocol.mjs';

const require = createRequire(import.meta.url);
const { Battle, Dex, PRNG, Teams, TeamValidator, toID } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const fixtures = require('../fixtures/false.js');
const defaultFormat = 'gen9championsvgc2026regmc';
const playerNames = ['Player 1', 'Player 2'];
const seed = '1,2,3,4';
const preview = ['team 1234', 'team 1234'];

const channelLines = (raw, channel) => battleLines(extractChannelMessages(raw.join('\n'), [channel])[channel]);
const disagrees = (lines, observed, offset = 0) => lines.some((line, i) => line !== observed[offset + i]);

export const traceOracle = process.env.ENCOREABLE_ORACLE_TRACE === '1';

function drawSite() {
  const { stack } = new Error();
  const frames = stack.split('\n').slice(1).map(frame => frame.trim());
  const site = frames.find(frame => !/false-oracle\.mjs|(?:Battle|PRNG)\.(?:random(?:Chance)?|shuffle|sample|sampleNoReplace)\b/.test(frame))
    ?.replace(/^at (?:new )?/, '').replace(/ \(.*/, '') || 'unknown';
  let source = 'other';
  if (frames.some(frame => /\.randomizer\b/.test(frame))) source = 'damage roll';
  else if (/\.speedSort$/.test(site)) source = 'speed tie';
  else if (/\.getDamage$/.test(site) && stack.includes('.randomChance ')) source = 'crit';
  else if (/\.hitStepAccuracy$/.test(site) || (/\.hitStepMoveHitLoop$/.test(site) && stack.includes('.randomChance '))) source = 'accuracy';
  else if (/\.(?:secondaries|selfDrops)$/.test(site)) source = 'secondary';
  return { source, site };
}

class OracleTrace {
  constructor(channel) {
    this.channel = channel;
    this.forks = [];
    this.outcomes = {};
    this.replayed = { choice: 0, draw: 0, commands: 0 };
    this.rewinds = { protocol: {}, invalidChoice: {} };
    this.states = new Set();
    this.hashed = 0;
    this.unserialized = 0;
  }

  observe(battle, step) {
    if (!battle) return null;
    const position = { turn: battle.turn, line: channelLines(battle.log, this.channel).length, step };
    try {
      // Input spelling does not change the battle. Keep the emitted log and
      // limit comparisons to the same point in the search.
      const { prng, prngSeed, inputLog, ...state } = battle.toJSON();
      const hash = createHash('sha256').update(JSON.stringify(state)).digest('hex');
      return { position, hash };
    } catch {
      // The pinned serializer need not support a state inside a simulator call.
      return { position };
    }
  }

  fork(need, parent, depth, position) {
    const kind = need instanceof NeedChoice ? 'choice' : 'draw';
    const id = this.forks.length;
    this.forks.push({
      id, parent: parent?.id ?? null, depth, ...position, kind,
      ...(kind === 'draw' ? { count: need.count, ...need.site } : need.site),
      children: 0, generated: 0, hashed: 0, states: new Set(), outcomes: {},
    });
    return this.forks[id];
  }

  end(observation, parent, outcome, depth, next, mismatch) {
    const position = observation?.position;
    if (parent) {
      parent.children++;
      parent.outcomes[outcome] = (parent.outcomes[outcome] || 0) + 1;
    }
    const key = parent?.kind || 'root';
    const outcomes = this.outcomes[key] ??= {};
    outcomes[outcome] = (outcomes[outcome] || 0) + 1;
    if (observation?.hash && outcome !== 'invalidChoice') {
      const state = JSON.stringify([position.step, outcome, next?.kind, next?.site, next?.count, observation.hash]);
      this.states.add(state);
      this.hashed++;
      if (parent) {
        parent.states.add(state);
        parent.hashed++;
      }
    } else if (position && outcome !== 'invalidChoice') this.unserialized++;
    this.last = { ...position, depth, outcome, mismatch, fork: next?.id, parent: parent?.id };
    if (mismatch !== undefined) this.bestMismatch = Math.max(this.bestMismatch ?? 0, mismatch);
  }

  backtrack(distance) {
    const rewinds = this.rewinds[this.last?.outcome];
    if (rewinds) rewinds[distance] = (rewinds[distance] || 0) + 1;
  }

  report(next) {
    return {
      forks: this.forks.map(({ states, ...fork }) => ({ ...fork, distinct: states.size })),
      outcomes: this.outcomes, replayed: this.replayed, rewinds: this.rewinds,
      hashed: this.hashed, distinct: this.states.size, unserialized: this.unserialized,
      last: this.last, bestMismatch: this.bestMismatch,
      next: next && { fork: next.id, turn: next.turn, line: next.line, step: next.step, depth: next.depth },
    };
  }
}

class NeedDraw {
  constructor(count, preferred = 0) {
    this.count = count;
    this.preferred = Number.isInteger(preferred) && preferred >= 0 && preferred < count ? preferred : 0;
  }
}
const unsupported = Symbol('unsupported random draw');
const diverged = Symbol('immutable protocol differs');
const rejectRandom = () => { throw unsupported; };

// In the pinned simulator, addMove sets the only index attrLastMove and
// retargetLastMove can edit. attrLastMove can delete an animation, but a
// |move| line stays one visible line in every channel. A raw split block
// projects to its own channel before any offsets are compared.
function checkPrefix(battle, observed, channel, recordMismatch) {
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
  // Showdown only edits the target and attributes of this line.
  const identity = move.split('|', 4).join('|') + '|';
  if (!observed[prefix.length]?.startsWith(identity)) {
    recordMismatch?.(prefix.length, move);
    throw diverged;
  }
  check(channelLines(log.slice(lastMoveLine + 1), channel), prefix.length + 1);
}

// A fixture proof uses plain move choices, with each actor and each explicit
// target visible in the selected channel. Check the request that Showdown
// actually offered and the log it emitted, including actors forced to skip.
class AmbiguousChoices extends Error {}

function visibleChoices(battle, choices, id) {
  const fail = why => { throw new AmbiguousChoices(`${id}: turn ${battle.turn} does not prove its choices (${why})`); };
  return choices.flatMap((choice, side) => {
    const { active, activeRequest } = battle.sides[side];
    const moves = choice?.split(',').map(part => /^move (\d+)(?: ([+-]?\d+))?$/.exec(part.trim())) || [];
    if (moves.length !== active.length) fail('missing active Pokémon');
    return active.map((pokemon, slot) => {
      const match = moves[slot];
      const offered = activeRequest?.active?.[slot]?.moves;
      const requested = match && offered?.[Number(match[1]) - 1];
      if (!requested || pokemon.fainted || pokemon.illusion) {
        fail('non-visible move selection');
      }
      const move = battle.dex.moves.get(requested.id);
      if (move.id === 'struggle' || move.smartTarget || offered.some(({ id: moveid, disabled }) => {
        if (disabled) return false;
        const option = battle.dex.moves.get(moveid);
        return option.onModifyTarget || option.onModifyMove;
      })) fail('move or target can be substituted');
      const target = match[2] ? pokemon.getAtLoc(Number(match[2])) : null;
      if (match[2] && (!target || target.fainted)) fail('unavailable target');
      return { actor: pokemon.toString(), move: move.id, target: target?.toString() };
    });
  });
}

function guardChoiceEvents(battle, id) {
  const runEvent = battle.runEvent;
  battle.runEvent = function (event, actor, source, move, ...rest) {
    // Look up targeting callbacks on the live field, including ones an
    // earlier move created this turn. A callback can hide a different input
    // behind the same displayed move or target, even when it did nothing here.
    if (['LockMove', 'SemiLockMove', 'OverrideAction', 'RedirectTarget'].includes(event)
      || ((event === 'ModifyTarget' || event === 'ModifyMove') && this.actions.targetTypeChoices(move?.target))) {
      const sources = this.actions.targetTypeChoices(move?.target)
        ? this.getAllActive().filter(other => this.validTargetLoc(actor.getLocOf(other), actor, move.target))
        : [source];
      if (this.findEventHandlers(actor, event, source).length
        || sources.some(other => other !== source && this.findEventHandlers(actor, event, other).length)) {
        throw new AmbiguousChoices(`${id}: turn ${this.turn} has an ambiguous choice (${event})`);
      }
    }
    return runEvent.call(this, event, actor, source, move, ...rest);
  };
}

function checkVisibleMoves(lines, expected, id, turn) {
  const moves = lines.filter(line => line.startsWith('|move|')).map(line => line.split('|'));
  const allVisible = moves.length === expected.length && expected.every(({ actor, move, target }) => {
    const matching = moves.filter(parts => parts[2] === actor);
    if (matching.length !== 1) return false;
    const [, , , name, shown, ...attrs] = matching[0];
    return toID(name) === move && (!target || shown === target) && !attrs.some(a => a.startsWith('[from]'));
  });
  const changedMons = lines.some(line => /^\|(switch|drag|replace|swap|faint)\|/.test(line));
  if (!allVisible || changedMons) throw new AmbiguousChoices(`${id}: turn ${turn} does not prove every actor's move and target`);
}

function visibleReplacements(battle, choices, id) {
  return choices.flatMap((choice, i) => {
    const side = battle.sides[i];
    if (choice === null && side.activeRequest?.wait) return [];
    const slots = side.activeRequest?.forceSwitch || [];
    const match = /^switch (\d+)$/.exec(choice);
    const slot = slots.indexOf(true);
    const entrant = match && side.pokemon[Number(match[1]) - 1];
    if (slot < 0 || slot !== slots.lastIndexOf(true) || !entrant || entrant.isActive || entrant.fainted
      || side.pokemon.filter(p => p.name === entrant.name).length !== 1) {
      throw new AmbiguousChoices(`${id}: turn ${battle.turn} does not prove its replacement choice`);
    }
    return [`|switch|${side.active[slot].getSlot()}: ${entrant.name}|`];
  });
}

function createBattle(fixture, packedTeams, { setupPrng, proveChoices, snapshot } = {}) {
  const { formatid, seed, id, start = { formatid, seed } } = fixture;
  const prng = setupPrng && new PRNG(seed);
  if (prng) {
    // Constructor-time randomness would also be outside the draw search.
    prng.random = rejectRandom;
    prng.randomChance = rejectRandom;
    prng.rng.next = rejectRandom;
    prng.setSeed = rejectRandom;
    prng.clone = rejectRandom;
  }
  const battle = snapshot ? Battle.fromJSON(JSON.parse(snapshot)) : new Battle({ ...start, prng });
  if (proveChoices) guardChoiceEvents(battle, id);
  if (prng) {
    battle.resetRNG = rejectRandom;
    Object.defineProperty(battle, 'prng', { get: () => prng, set: rejectRandom });
    setupPrng(prng, battle);
  }
  if (!snapshot) {
    for (const [s, team] of packedTeams.entries()) {
      battle.setPlayer(`p${s + 1}`, { name: (fixture.names || playerNames)[s], team });
    }
  }
  return battle;
}

function teamPreviewSnapshot(fixture, packedTeams) {
  const { channel } = fixture;
  const battle = createBattle(fixture, packedTeams, { setupPrng: () => {} });
  try {
    for (const [s, choice] of (fixture.preview || preview).entries()) {
      if (!battle.sides[s].activeRequest || !battle.choose(`p${s + 1}`, choice)) return null;
    }
    return { snapshot: JSON.stringify(battle.toJSON()), startLog: channelLines(battle.log, channel) };
  } catch (error) {
    if (error === unsupported) return null;
    throw error;
  } finally {
    battle.destroy();
  }
}

function play(fixture, packedTeams, { setupPrng, observed, proveChoices, guardChoices = proveChoices, snapshot, recordMismatch, inspect } = {}) {
  const { turns, channel, id } = fixture;
  const battle = createBattle(fixture, packedTeams, { setupPrng, proveChoices: guardChoices, snapshot });
  const check = () => { if (observed) checkPrefix(battle, observed, channel, recordMismatch); };
  try {
    const startTurns = snapshot ? turns : [fixture.preview || preview, ...turns];
    for (const [step, choices] of startTurns.entries()) {
      if (inspect) inspect.step = step;
      const turn = battle.turn;
      const at = battle.log.length;
      const replacing = battle.requestState === 'switch';
      const expected = guardChoices && turn
        ? (replacing ? visibleReplacements(battle, choices, id) : visibleChoices(battle, choices, id)) : null;
      for (const [s, choice] of choices.entries()) {
        const request = battle.sides[s].activeRequest;
        if (choice === null ? !request?.wait : !request || !battle.choose(`p${s + 1}`, choice)) {
          if (guardChoices) throw new AmbiguousChoices(`${id}: turn ${turn} cannot replay ${choice}`);
          return null;
        }
      }
      if (proveChoices && expected) {
        const lines = channelLines(battle.log.slice(at), channel);
        if (replacing) {
          const seen = lines.filter(line => /^\|(switch|drag|replace|swap|faint|move)\|/.test(line));
          if (seen.length !== expected.length || !expected.every(prefix => seen.some(line => line.startsWith(prefix)))) {
            throw new AmbiguousChoices(`${id}: turn ${turn} does not show every selected replacement`);
          }
        } else {
          checkVisibleMoves(lines, expected, id, turn);
        }
      }
      check();
    }
    return channelLines(battle.log, channel);
  } catch (error) {
    if (error instanceof AmbiguousChoices) check();
    throw error;
  } finally {
    inspect?.battle(battle, inspect.step);
    battle.destroy();
  }
}

const randomizer = Battle.prototype.randomizer;
const trunc = Dex.trunc;
const sourceHash = fn => createHash('sha256').update(String(fn)).digest('hex');
const pureRandomizer = sourceHash(randomizer) === 'bc1443ef7180b16baa5b4a812929e3b05ac9b0671d0256ee0d5b6cac920e9a12'
  && sourceHash(trunc) === 'dc0bc4573ac2d542717802f206ba27abc776f9292c522caab697455483ac91d3';
const rollLadders = new Map();

// The pinned randomizer only returns a number from the input, truncation
// and one draw. Enumerate it directly and branch on distinct return values.
// A changed or overridden implementation falls back to individual draws.
function groupDamageRolls(battle, next, prefer) {
  if (!pureRandomizer || battle.randomizer !== randomizer || battle.trunc !== trunc) return;
  battle.randomizer = baseDamage => {
    let outcomes = rollLadders.get(baseDamage);
    if (!outcomes) {
      let count;
      let roll = 0;
      const draw = { trunc, random(n) { count = n; return roll; } };
      const unique = new Set([randomizer.call(draw, baseDamage)]);
      for (roll = 1; roll < count; roll++) unique.add(randomizer.call(draw, baseDamage));
      outcomes = [...unique];
      rollLadders.set(baseDamage, outcomes);
    }
    const preferred = prefer && outcomes.indexOf(randomizer.call({ trunc, random: n => prefer.random(n) }, baseDamage));
    return outcomes[next(outcomes.length, preferred)];
  };
}

function enumerateDraws(prng, battle, next, prune = true, prefer) {
  if (prune) groupDamageRolls(battle, next, prefer);
  prng.random = (from, to) => {
    if (!Number.isSafeInteger(from) || (to !== undefined && !Number.isSafeInteger(to))) throw unsupported;
    const offset = to ? from : 0;
    const preferred = prefer ? prefer.random(from, to) - offset : undefined;
    return offset + next(to ? to - from : from, preferred);
  };
  prng.randomChance = (numerator, denominator) => {
    if (!Number.isFinite(numerator) || !Number.isSafeInteger(denominator)
      || denominator <= 0 || denominator > 2 ** 32) throw unsupported;
    const preferred = prefer ? Number(!prefer.randomChance(numerator, denominator)) : undefined;
    if (numerator <= 0) return false;
    if (numerator > denominator - 1) return true;
    return next(2, preferred) === 0;
  };
}

// Explore a superset of Showdown's RNG streams, giving each draw any
// outcome independently. Unknown draws or limits do not prove exclusions.
function classify(fixture, packedTeams, observed, prune = true, choices = null) {
  const { channel, drawLimit: limit = 512 } = fixture;
  let divergence;
  // Of the disproved branches, show the first difference on one with the
  // longest matching prefix. At the same index, prefer the same kind of line
  // so a spurious crit does not mask a damage mismatch on a noncritical roll.
  const kind = line => line?.split('|')[1];
  const recordMismatch = choices && ((index, actual) => {
    const expected = observed[index] ?? null;
    if (!divergence || index > divergence.index
      || (index === divergence.index && kind(expected) === kind(actual) && kind(expected) !== kind(divergence.actual))) {
      divergence = { index, expected, actual: actual ?? null };
    }
  });
  const excluded = runs => ({ oracle: 'excluded', runs, ...(choices ? { divergence } : {}) });
  try {
    const got = play(fixture, packedTeams, { observed });
    if (got?.length === observed.length && !disagrees(got, observed)) return { oracle: 'matched', runs: 1 };
  } catch (error) {
    if (error !== diverged) throw error;
  }
  if (choices?.unproved) return { oracle: 'unresolved', runs: 1, reason: choices.unproved };
  const snapped = prune ? teamPreviewSnapshot(fixture, packedTeams) : null;
  if (snapped && disagrees(snapped.startLog, observed)) {
    if (recordMismatch) {
      const { index, actual } = firstDivergence(observed, snapped.startLog);
      recordMismatch(index, actual);
    }
    return excluded(1);
  }
  const snapshot = snapped?.snapshot || null;
  const pending = [[]];
  const trace = traceOracle ? new OracleTrace(channel) : null;
  const parents = trace && new WeakMap();
  let previous;
  let runs = 1;
  let unknown;
  while (pending.length && runs <= limit) {
    const draws = pending.pop();
    const parent = parents?.get(draws);
    if (trace && previous) {
      const difference = previous.findIndex((draw, i) => draw !== draws[i]);
      if (difference >= 0) trace.backtrack(previous.length - difference - 1);
    }
    previous = draws;
    runs++;
    let at = 0;
    let observation;
    let mismatch;
    let fork;
    let outcome = 'protocol';
    const record = trace ? (index, actual) => {
      mismatch = index;
      recordMismatch?.(index, actual);
    } : recordMismatch;
    const setup = (prng, battle) => {
      const next = count => {
        if (!Number.isSafeInteger(count) || count < 1 || count > limit) throw unsupported;
        if (count === 1) return 0;
        if (at === draws.length) {
          if (prune) checkPrefix(battle, observed, channel, record);
          const need = new NeedDraw(count);
          if (trace) need.site = drawSite();
          throw need;
        }
        if (trace) trace.replayed.draw++;
        return draws[at++];
      };
      enumerateDraws(prng, battle, next, prune);
    };
    try {
      const inspect = trace && { battle: (battle, step) => { observation = trace.observe(battle, step); } };
      const got = play(fixture, packedTeams, { setupPrng: setup, observed, snapshot, guardChoices: !!choices, recordMismatch: record, inspect });
      if (got?.length === observed.length && !disagrees(got, observed)) {
        outcome = 'witness';
        return { oracle: 'matched', runs };
      }
      if (!got) outcome = 'invalidChoice';
      if (got && record) {
        const { index, actual } = firstDivergence(observed, got);
        record(index, actual);
      }
    } catch (error) {
      if (error === diverged) continue;
      if (error === unsupported || error instanceof AmbiguousChoices) {
        unknown = error === unsupported ? 'unsupported draw' : error.message;
        outcome = unknown;
        continue;
      }
      if (!(error instanceof NeedDraw)) throw error;
      outcome = 'fork';
      fork = trace?.fork(error, parent, at, observation?.position);
      for (let i = error.count - 1; i >= 0; i--) {
        const child = [...draws, i];
        pending.push(child);
        if (fork) {
          parents.set(child, fork);
          fork.generated++;
        }
      }
    } finally {
      trace?.end(observation, parent, outcome, at, fork, mismatch);
    }
  }
  if (pending.length || unknown) return {
    oracle: 'unresolved', runs, reason: pending.length ? 'draw limit' : unknown,
    ...(trace && { trace: trace.report(parents.get(pending.at(-1))) }),
  };
  return { ...excluded(runs), ...(trace && { trace: trace.report() }) };
}

class NeedChoice {
  constructor(options) { this.options = options; }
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

// Keep even disabled moves and unavailable switches in this list. Showdown
// checks the choice against its live state, including hidden locks and traps.
function choiceOptions(side, recorded) {
  const request = side.activeRequest;
  const slots = request.side.pokemon.map((_, i) => i + 1);
  if (request.teamPreview) {
    const size = side.pickedTeamSize();
    return (function* () {
      yield recorded;
      yield* previewChoices(slots, size);
    })();
  }
  const switches = slots.map(i => `switch ${i}`);
  const actions = (request.active || request.forceSwitch).map((slot, i) => {
    if (!slot) return ['pass'];
    const options = ['pass', ...switches];
    if (request.forceSwitch) return options;
    const actor = side.active[i];
    if (!actor || actor.fainted) return ['pass'];
    options.push('move'); // The simulator may supply the target for an automatic selection.
    const modes = [''];
    if (slot.canMegaEvo) modes.push(' mega');
    if (slot.canMegaEvoX) modes.push(' megax');
    if (slot.canMegaEvoY) modes.push(' megay');
    if (slot.canUltraBurst) modes.push(' ultra');
    if (slot.canTerastallize) modes.push(' terastallize');
    for (const [j, move] of slot.moves.entries()) {
      const { battle } = side;
      const base = `move ${j + 1}`;
      const targets = battle.actions.targetTypeChoices(move.target)
        ? [-2, -1, 1, 2].filter(loc => battle.validTargetLoc(loc, actor, move.target))
        : [0];
      for (const loc of targets) for (const mode of modes) options.push(base + (loc ? ` ${loc}` : '') + mode);
      if (!move.target && battle.actions.targetTypeChoices('normal')) {
        for (const loc of [-2, -1, 1, 2].filter(loc => battle.validTargetLoc(loc, actor, 'normal'))) {
          for (const mode of modes) options.push(`move ${move.id} ${loc}${mode}`);
        }
      }
    }
    return options;
  });
  return (function* () {
    yield recorded;
    for (const a of actions[0]) for (const b of actions[1]) {
      const choice = `${a}, ${b}`;
      if (choice !== recorded) yield choice;
    }
  })();
}

const unknownInput = 'unsupported input log command';
const unknownChoice = 'unmodelled choice request';

/** Search a recorded game's choice windows, branching on Showdown requests and dice. */
export function replayOracle(inputLog, packedTeams, observed, channel, nodeLimit) {
  const [header, ...lines] = inputLogLines(inputLog);
  if (!header?.startsWith('>start ') || lines.some(line => !/^>(player|p[12]|rng|reseed|forcelose|forcewin|forcetie|chat|chat-inputlogonly)(?: |$)/.test(line))) {
    return { verdict: 'unresolved', runs: 0, reasons: [unknownInput] };
  }
  const start = JSON.parse(header.slice('>start '.length));
  // Teams given in the header would be played instead of the candidate's.
  if (start.p1 || start.p2) return { verdict: 'unresolved', runs: 0, reasons: [unknownInput] };
  const commands = lines.map(line => {
    const [, type, arg = ''] = /^>(\S+)(?: (.*))?$/.exec(line);
    if (type !== 'player') return { type, arg };
    const [, side, json] = /^(p[12]) (.*)$/.exec(arg);
    const player = JSON.parse(json);
    if (player.team) player.team = packedTeams[Number(side[1]) - 1];
    return { type, side, player };
  });
  const choices = [];
  const stack = [];
  const unknown = new Set();
  let runs = 0;
  let drawForks = 0;
  let choiceForks = 0;
  let divergence;
  let mismatch;
  const trace = traceOracle ? new OracleTrace(channel) : null;
  const forks = [];
  const recordMismatch = (index, actual) => {
    mismatch = index;
    if (!divergence || index > divergence.index) divergence = { index, expected: observed[index] ?? null, actual: actual ?? null };
  };
  do {
    runs++;
    let at = 0;
    let step = -1;
    let outcome = 'protocol';
    let fork;
    const parent = forks.at(-1);
    mismatch = undefined;
    // The recorded seed orders the branches. Every other outcome is queued
    // as well, even after a reseed or a different sequence of draws.
    const prefer = new PRNG(start.seed);
    const take = need => {
      if (at === choices.length) throw need;
      if (trace) trace.replayed.draw++;
      return choices[at++];
    };
    const setupPrng = (prng, battle) => enumerateDraws(prng, battle, (count, preferred) => {
      if (!Number.isSafeInteger(count) || count < 1 || count > 2 ** 32) throw unsupported;
      if (count === 1) return 0;
      const need = new NeedDraw(count, preferred);
      if (at === choices.length) {
        checkPrefix(battle, observed, channel, recordMismatch);
        if (trace) need.site = drawSite();
      }
      return take(need);
    }, true, prefer);
    let battle;
    try {
      battle = createBattle({ start, seed: start.seed }, [], { setupPrng });
      if (battle.gameType !== 'doubles' || !battle.format.mod.startsWith('champions')) throw unknownChoice;
      let following = new Set();
      for (const { type, arg, side, player } of commands) {
        step++;
        if (trace) trace.replayed.commands++;
        switch (type) {
        case 'player':
          battle.setPlayer(side, player);
          break;
        case 'rng':
          // Every ordinal can take every supported outcome in this search.
          break;
        case 'reseed':
          prefer.setSeed(arg);
          break;
        case 'p1':
        case 'p2': {
          const current = battle.sides[Number(type[1]) - 1];
          if (!following.size) following = new Set(battle.sides.filter(s => s.requestState).map(s => s.id));
          if (!following.delete(type) || arg === 'undo') throw unknownChoice;
          const req = current.activeRequest;
          if (!req?.side || (!req.teamPreview && (req.active || req.forceSwitch)?.length !== 2)
            || (req.teamPreview && battle.ruleTable.onChooseTeam?.length)
            || req.active?.some(slot => slot?.canDynamax || slot?.maxMoves || slot?.canZMove)) throw unknownChoice;
          if (at === choices.length) {
            const need = new NeedChoice(choiceOptions(current, arg));
            if (trace) need.site = { side: type, request: battle.requestState };
            throw need;
          }
          if (trace) trace.replayed.choice++;
          const choice = choices[at++];
          if (!battle.choose(type, choice)) {
            outcome = 'invalidChoice';
            throw diverged;
          }
          break;
        }
        case 'forcelose':
        case 'forcewin':
        case 'forcetie': {
          const prefix = channelLines(battle.log, channel);
          if (prefix.length !== observed.length - 1) throw unknownChoice;
          if (type === 'forcelose') battle.lose(arg);
          else battle.win(arg || null);
          break;
        }
        case 'chat':
        case 'chat-inputlogonly':
          break;
        }
        checkPrefix(battle, observed, channel, recordMismatch);
      }
      const got = channelLines(battle.log, channel);
      const diff = firstDivergence(observed, got);
      if (!diff) {
        outcome = 'witness';
        return { verdict: 'witness', runs, choiceForks, drawForks };
      }
      if (!battle.ended && got.length <= observed.length) throw unknownChoice;
      recordMismatch(diff.index, diff.actual);
      // A finished path that differs ends like one cut short: its last choice
      // gives way to the next, or the stack and the choices fall out of step.
      throw diverged;
    } catch (error) {
      const observation = trace?.observe(battle, step);
      if (error instanceof NeedDraw) {
        drawForks++;
        outcome = 'fork';
        fork = trace?.fork(error, parent, at, observation?.position);
        const { count, preferred } = error;
        stack.push((function* () {
          yield preferred;
          for (let i = 0; i < count; i++) if (i !== preferred) yield i;
        })());
      } else if (error instanceof NeedChoice) {
        choiceForks++;
        outcome = 'fork';
        fork = trace?.fork(error, parent, at, observation?.position);
        stack.push(error.options);
      } else {
        choices.pop();
        if (error === unsupported || error === unknownChoice) {
          outcome = error === unsupported ? 'unsupported draw' : error;
          unknown.add(outcome);
        } else if (error !== diverged) throw error;
      }
      trace?.end(observation, parent, outcome, at, fork, mismatch);
      if (fork) forks.push(fork);
    } finally {
      battle?.destroy();
    }
    let retreats = 0;
    while (stack.length) {
      const next = stack.at(-1).next();
      if (!next.done) {
        choices.push(next.value);
        if (trace) forks.at(-1).generated++;
        break;
      }
      stack.pop();
      choices.pop();
      if (trace) forks.pop();
      retreats++;
    }
    if (stack.length) trace?.backtrack(retreats);
  } while (stack.length && runs < nodeLimit);
  if (stack.length) unknown.add('node limit');
  const work = { runs, choiceForks, drawForks };
  if (unknown.size || !divergence) return {
    verdict: 'unresolved', ...work, reasons: unknown.size ? [...unknown] : [unknownChoice],
    ...(trace && { trace: trace.report(forks.at(-1)) }),
  };
  return { verdict: 'excluded', ...work, divergence };
}

export function ordersAllow(orders, spreads, knowledge) {
  return (orders || []).every(({ fast, slow, tf, ts, tfByNature, tsByNature, strict }) => {
    const a = spreads.get(fast);
    const b = spreads.get(slow);
    if (!a || !b || !tf || !ts) return true;
    const aNature = a.nature || knowledge.get(fast)?.nature;
    const bNature = b.nature || knowledge.get(slow)?.nature;
    const lhs = ((aNature && tfByNature?.[canonicalNatureName(aNature)]) || tf)[a.spe];
    const rhs = ((bNature && tsByNature?.[canonicalNatureName(bNature)]) || ts)[b.spe];
    return strict ? lhs > rhs : lhs >= rhs;
  });
}

const legalAllocation = evs => STAT_IDS.every(stat => Number.isInteger(evs[stat]) && evs[stat] >= 0 && evs[stat] < SPAN)
  && STAT_IDS.reduce((sum, stat) => sum + evs[stat], 0) <= BUDGET;

// Each axis lists its precise values, or null for all 33. Cross products
// include the declared corners. Only legal allocations enter the oracle.
function* sliceSpreads(base, axes, changes = {}) {
  const entries = Object.entries(axes).flatMap(([pid, stats]) => Object.entries(stats).map(([stat, values]) => {
    if (!base.has(pid) || !STAT_IDS.includes(stat)
      || (values !== null && (!Array.isArray(values) || !values.length || values.some(v => !Number.isInteger(v) || v < 0 || v >= SPAN)))) {
      throw new Error(`invalid oracle axis ${pid} ${stat}`);
    }
    return [pid, stat, values ? [...new Set(values)] : Array.from({ length: SPAN }, (_, i) => i)];
  }));
  const partial = Object.fromEntries([...new Set([...Object.keys(axes), ...Object.keys(changes)])]
    .map(pid => [pid, changes[pid] ? fullEvs(changes[pid]) : fullEvs(base.get(pid))]));
  function* visit(at) {
    if (at === entries.length) {
      if (Object.values(partial).every(legalAllocation)) {
        yield Object.fromEntries(Object.entries(partial).map(([pid, evs]) => [pid, { ...evs }]));
      }
      return;
    }
    const [pid, stat, values] = entries[at];
    for (const value of values) {
      partial[pid][stat] = value;
      yield* visit(at + 1);
    }
  }
  yield* visit(0);
}

function checkPartnerSlice(base, axes, changes, evaluate) {
  let checked = 0;
  let runs = 0;
  let unresolved = 0;
  for (const candidate of sliceSpreads(base, axes, changes)) {
    const check = evaluate(candidate);
    checked++;
    runs += check.runs;
    if (check.oracle === 'matched') return { oracle: 'matched', checked, runs, witness: candidate };
    if (check.oracle === 'unresolved') unresolved++;
  }
  if (!checked) throw new Error('empty partner slice');
  return { oracle: unresolved ? 'unresolved' : 'excluded', checked, runs, unresolved };
}

function checkAuditSlice(base, axes, probe) {
  const audit = { axes, checked: 0, runs: 0, matched: 0, rejected: 0, soundnessErrors: [], falsePositives: [], unresolved: [] };
  const coverage = Object.entries(axes).flatMap(([pid, stats]) =>
    Object.keys(stats).map(stat => ({ pid, stat, values: new Set() })));
  for (const changes of sliceSpreads(base, axes)) {
    for (const { pid, stat, values } of coverage) values.add(changes[pid][stat]);
    const row = probe(changes);
    audit.checked++;
    audit.runs += row.runs;
    if (row.oracle === 'unresolved') audit.unresolved.push(row);
    else if (row.oracle === 'matched' && !row.kept) audit.soundnessErrors.push(row);
    else if (row.oracle === 'excluded' && row.kept) audit.falsePositives.push(row);
    else if (row.oracle === 'matched') audit.matched++;
    else audit.rejected++;
  }
  if (!audit.checked) throw new Error('empty audit slice');
  for (const { pid, stat, values } of coverage) {
    if (values.size < 2) throw new Error(`audit axis ${pid} ${stat} has only one legal value`);
  }
  return audit;
}

// Keep one change at a time around the planted team, except that a range
// corner changes both the nature and the allocation. Include legal corners
// even if the inference's ties remove them.
function* closedCandidates(dex, team, side, observed, knowledge) {
  for (const [i, set] of team.entries()) {
    const pid = `${side}:${i}`;
    const ident = who => who?.slice(0, 2) === side && who.slice(5) === (set.name || set.species);
    if (!observed.some(line => line.startsWith('|switch|') && ident(line.split('|')[2]))) continue;
    const candidate = (field, patch) => ({ pid, field, patch });
    const species = dex.species.get(set.species);
    for (const ability of new Set(Object.values(species.abilities))) {
      if (toID(ability) !== toID(set.ability)) yield candidate('ability', { ability });
    }
    for (const item of ['', ...dex.items.all().filter(item => item.exists).map(item => item.name)]) {
      if (toID(item) !== toID(set.item)) yield candidate('item', { item });
    }
    for (const nature of dex.natures.all()) {
      if (nature.exists && nature.id !== toID(set.nature)) yield candidate('nature', { nature: nature.name });
    }
    const base = new Map([[pid, fullEvs(set.evs)]]);
    for (const [nature, kn] of knowledge.get(pid)?.natures || []) {
      const ranges = rangesOf(maskKeys(kn.keys), kn.dom, kn.spent, kn.ties);
      if (STAT_IDS.some(stat => !ranges[stat])) continue;
      const axes = Object.fromEntries(STAT_IDS.map(stat => [stat, [ranges[stat].min, ranges[stat].max]]));
      for (const corner of sliceSpreads(base, { [pid]: axes })) {
        yield candidate('corner', { nature, evs: corner[pid] });
      }
    }
    // Keep the observed moves in their request slots, adding a move or
    // replacing one unshown slot. The full team validator checks legality.
    const shown = new Set(observed.filter(line => line.startsWith('|move|')).map(line => line.split('|'))
      .filter(parts => ident(parts[2])).map(parts => toID(parts[3])));
    const slot = set.moves.length < 4 ? set.moves.length : set.moves.findIndex(move => !shown.has(toID(move)));
    if (slot < 0) continue;
    const have = new Set(set.moves.map(move => toID(move)));
    for (const move of dex.species.getMovePool(species.id)) {
      if (have.has(move)) continue;
      const moves = [...set.moves];
      moves[slot] = dex.moves.get(move).name;
      yield candidate('move', { moves });
    }
  }
}

function closedMembership(teams, unknown, read, inf, observed, joints) {
  const spreads = new Map();
  const missing = [];
  for (const [s, team] of teams.entries()) {
    const side = `p${s + 1}`;
    for (const [i, set] of team.entries()) {
      const pid = `${side}:${i}`;
      const evs = fullEvs(set.evs);
      const kn = inf.knowledge.get(pid);
      spreads.set(pid, { ...evs, nature: set.nature });
      if (!kn || !containsSpread(kn, evs, set.nature)) missing.push(`${pid} spread under ${set.nature}`);
      if (s !== unknown) continue;
      const asRead = read[i];
      for (const field of ['ability', 'item']) {
        if (['read', 'only'].includes(asRead.boxes[field]) && toID(asRead[field]) !== toID(set[field])) {
          missing.push(`${pid} ${field} ${set[field] || 'none'}`);
        }
      }
      const moves = new Set(set.moves.map(move => toID(move)));
      const have = new Set([...(inf.sets?.[s][i].moves || []), ...asRead.moves].map(move => toID(move)));
      const guesses = new Set([asRead.boxes.standIn, ...(asRead.boxes.assumedMoves || [])].map(move => toID(move)));
      for (const move of asRead.moves) {
        if (!guesses.has(toID(move)) && !moves.has(toID(move))) missing.push(`${pid} shown move ${move} absent from candidate`);
      }
      for (const line of observed) {
        if (!line.startsWith('|move|')) continue;
        const [, , actor, name, , ...tags] = line.split('|');
        if (actor.slice(0, 2) !== side || actor.slice(5) !== (set.name || set.species)
          || tags.some(tag => tag.startsWith('[from]') && tag !== '[from] lockedmove')) continue;
        if (moves.has(toID(name)) && !have.has(toID(name))) missing.push(`${pid} shown move ${name} absent from inference`);
      }
    }
  }
  if (!ordersAllow(inf.orders, spreads, inf.knowledge)) missing.push('speed order');
  if (!linksAllow(joints, spreads)) missing.push('joint');
  return [...new Set(missing)];
}

export async function* closedOracleCases({ only, views, audit }) {
  const fixtureList = [...fixtures, ...fixtures.closed, ...(audit ? fixtures.audit : [])];
  for (const fixture of fixtureList) {
    const { id, formatid = defaultFormat, seed: fixtureSeed = seed, turns } = fixture;
    if (only && !only.has(id)) continue;
    const dex = Dex.forFormat(formatid);
    const validator = TeamValidator.get(formatid);
    const copyTeam = team => team.map(set => ({
      ...set, evs: fullEvs(set.evs), moves: [...set.moves], ...(set.ivs ? { ivs: { ...set.ivs } } : {}),
    }));
    const teams = fixture.teams.map(copyTeam);
    for (const team of teams) {
      const problems = validator.validateTeam(team);
      if (problems) throw new Error(`${id}: ${problems.join(', ')}`);
    }
    const packed = teams.map(team => Teams.pack(team));
    for (const channel of [1, 2]) {
      const unknown = channel === 1 ? 1 : 0;
      const side = `p${unknown + 1}`;
      const view = `${side}@p${channel}/closed`;
      if (views && !views.has(view)) continue;
      const started = Date.now();
      const battle = { ...fixture, formatid, seed: fixtureSeed, channel };
      const observed = play(battle, packed);
      if (!observed?.includes(`|turn|${turns.length + 1}`)) throw new Error(`${id}: fixture did not finish its turns`);
      if (observed.some(line => line.startsWith('|showteam|'))) throw new Error(`${id}: fixture published a team sheet`);
      for (const required of fixture.shows || []) {
        if (!observed.some(line => required.test(line))) throw new Error(`${id}: missing expected protocol ${required}`);
      }
      const choices = {};
      try {
        play(battle, packed, { proveChoices: true });
      } catch (error) {
        if (!(error instanceof AmbiguousChoices)) throw error;
        choices.unproved = error.message;
      }
      const read = setsFromLog(observed, side, formatid, { standIn: true }).sets;
      const base = set => dex.species.get(set?.species).baseSpecies;
      if (read.length !== teams[unknown].length || read.some((set, i) => base(set) !== base(teams[unknown][i]))) {
        throw new Error(`${id} ${view}: closed sheet does not match preview order`);
      }
      const known = [channel === 1, channel === 2];
      const sets = teams.map((team, s) => known[s] ? team : read);
      const inf = await inferSpreads({
        formatid, sets, known, playerNames, observed, channel, sampleSeed: 1, threads: 1, usage: usageSpreads()?.spreads || null,
      });
      const inferenceMs = Date.now() - started;
      const joints = indexJoints(inf.joints);
      const result = {
        id, view, inferenceMs, complete: inf.complete, stop: inf.stop, checked: 0, runs: 0, matched: 0, rejected: 0,
        soundnessErrors: [], falsePositives: [], unresolved: [],
      };
      const seen = new Set();
      const candidates = closedCandidates(dex, teams[unknown], side, observed, inf.knowledge);
      for (const { pid, field, patch } of [{ field: 'truth' }, ...candidates]) {
        const changed = teams.slice();
        if (pid) {
          const i = Number(pid.split(':')[1]);
          changed[unknown] = copyTeam(teams[unknown].map((set, j) => i === j ? { ...set, ...patch } : set));
          if (validator.validateTeam(changed[unknown]) || changed[unknown][i].species !== teams[unknown][i].species) continue;
        }
        const candidate = packed.slice();
        candidate[unknown] = Teams.pack(changed[unknown]);
        if (seen.has(candidate[unknown])) continue;
        seen.add(candidate[unknown]);
        const verdict = classify(battle, candidate, observed, true, choices);
        if (!pid && verdict.oracle !== 'matched') throw new Error(`${id} ${view}: planted team did not match`);
        const missing = closedMembership(changed, unknown, read, inf, observed, joints);
        const probe = { field, pid, patch, ...verdict, ...(missing.length ? { missing } : {}) };
        result.checked++;
        result.runs += verdict.runs;
        if (verdict.oracle === 'unresolved') result.unresolved.push(probe);
        else if (verdict.oracle === 'matched' && missing.length) result.soundnessErrors.push(probe);
        else if (verdict.oracle === 'excluded' && !missing.length) result.falsePositives.push(probe);
        else if (verdict.oracle === 'matched') result.matched++;
        else result.rejected++;
      }
      yield { ...result, seconds: (Date.now() - started) / 1000 };
    }
  }
}

export async function* oracleCases({ only = null, audit = false, verifyPruning = false } = {}) {
  for (const fixture of audit ? [...fixtures, ...fixtures.audit] : fixtures) {
    const {
      id, formatid = defaultFormat, teams, turns, candidates = [], excludedProjection, jointMatch,
      cutoffLink, excludedPair, excludedBy = 'hp', excludedSpreads = [], partnerSlices = {}, auditPartnerSlices = {}, projectionSlice,
      auditSlice, known = [false, false], channel = 0, seed: fixtureSeed = seed,
    } = fixture;
    if (only && !only.has(id)) continue;
    const battle = { ...fixture, formatid, channel, seed: fixtureSeed };
    for (const team of teams) {
      const problems = TeamValidator.get(formatid).validateTeam(team.map(set => ({ ...set, evs: fullEvs(set.evs), moves: [...set.moves] })));
      if (problems) throw new Error(`${id}: ${problems.join(', ')}`);
    }
    const proveChoices = !!(excludedProjection || excludedPair || excludedSpreads.length || auditSlice);
    if (proveChoices && teams.flat().some(set => toID(set.ability) === 'illusion')) {
      throw new Error(`${id}: Illusion can hide the chosen actor`);
    }
    const observed = play(battle, teams.map(team => Teams.pack(team)), { proveChoices });
    for (const required of fixture.shows || []) {
      if (!observed?.some(line => required.test(line))) throw new Error(`${id}: missing expected protocol ${required}`);
    }
    const moveTurns = turns.filter(choices => choices.some(choice => choice?.startsWith('move '))).length;
    if (!observed?.includes(`|turn|${moveTurns + 1}`)) throw new Error(`${id}: fixture did not finish its turns`);
    const base = new Map(teams.flatMap((team, s) => team.map((set, i) => [
      `p${s + 1}:${i}`, { ...fullEvs(set.evs), nature: set.nature },
    ])));
    const sets = teams.map((team, s) => known[s] ? team : team.map(set => ({ ...set, evs: fullEvs() })));
    // The fixture's spread supplies a starting guess through the same prior
    // API as the usage data. The inferred domains still begin unconstrained.
    const usage = Object.fromEntries(teams.flatMap((team, s) => known[s] ? [] : team.map(set => [
      set.species, [[set.nature, STAT_IDS.map(stat => set.evs[stat] || 0).join('/'), 1]],
    ])));
    const options = { formatid, sets, known, playerNames, observed, channel, threads: 1, usage };
    const start = process.cpuUsage();
    const inf = await inferSpreads(options);
    const cpu = process.cpuUsage(start);
    const inferenceCpuMs = Math.round((cpu.user + cpu.system) / 1000);
    const joints = indexJoints(inf.joints);
    const cache = new Map();
    const parity = { checked: 0, prunedRuns: 0, unprunedRuns: 0 };
    const spreadsOf = changes => new Map([...base].map(([pid, evs]) => [
      pid, changes[pid] ? { ...fullEvs(changes[pid]), nature: evs.nature } : evs,
    ]));
    const evaluate = (changes, verify = false) => {
      for (const pid of Object.keys(changes)) {
        if (!base.has(pid) || known[Number(pid[1]) - 1]) throw new Error(`${id}: cannot vary ${pid}`);
        if (!legalAllocation(fullEvs(changes[pid]))) throw new Error(`${id}: illegal allocation for ${pid}`);
      }
      const spreads = spreadsOf(changes);
      const packed = teams.map((team, s) => Teams.pack(team.map((set, i) => ({ ...set, evs: spreads.get(`p${s + 1}:${i}`) }))));
      const key = packed.join('\n');
      if (!cache.has(key)) cache.set(key, classify(battle, packed, observed));
      const result = cache.get(key);
      if (verifyPruning && verify) {
        const reference = classify(battle, packed, observed, false);
        if (reference.oracle !== result.oracle) {
          throw new Error(`${id}: pruning changed ${JSON.stringify(changes)} from ${reference.oracle} to ${result.oracle}`);
        }
        parity.checked++;
        parity.prunedRuns += result.runs;
        parity.unprunedRuns += reference.runs;
      }
      return result;
    };
    const without = excludedPair && indexJoints(inf.joints.filter(j => j.stat !== excludedBy));
    const probe = (changes, verify = false) => {
      const spreads = spreadsOf(changes);
      const projected = [...spreads].every(([pid, evs]) => containsSpread(inf.knowledge.get(pid), evs, evs.nature));
      const ordered = ordersAllow(inf.orders, spreads, inf.knowledge);
      const linked = linksAllow(joints, spreads);
      const kept = projected && ordered && linked;
      const withoutLink = changes === excludedPair ? linksAllow(without, spreads) : undefined;
      return { changes, projected, ordered, linked, kept, withoutLink, ...evaluate(changes, verify) };
    };
    const probes = [{}, ...(jointMatch ? [jointMatch] : []), ...candidates, ...(excludedPair ? [excludedPair] : []), ...excludedSpreads];
    const played = probes.map(changes => probe(changes, true));
    let projection = null;
    if (excludedProjection) {
      const defender = fullEvs(excludedProjection['p2:0']);
      const unlinked = await inferSpreads({ ...options, joints: false });
      const axes = !audit && projectionSlice ? projectionSlice : { 'p1:0': { atk: null, spa: null } };
      projection = {
        axes,
        ...checkPartnerSlice(base, axes, excludedProjection, evaluate),
        unlinked: containsSpread(unlinked.knowledge.get('p2:0'), defender),
        linked: containsSpread(inf.knowledge.get('p2:0'), defender),
      };
    }
    const exclusions = excludedSpreads.map(changes => {
      const [pid] = Object.keys(changes);
      if (Object.keys(changes).length !== 1) throw new Error(`${id}: marginal exclusion needs exactly one spread`);
      const axes = (audit && auditPartnerSlices[pid]) || partnerSlices[pid];
      const opponent = pid.startsWith('p1:') ? 1 : 0;
      if (!axes && !known[opponent]) throw new Error(`${id}: marginal exclusion needs a partner slice`);
      if (axes?.[pid]) throw new Error(`${id}: partner slice varies the excluded spread`);
      return {
        changes, axes: axes || {},
        projected: containsSpread(inf.knowledge.get(pid), changes[pid], base.get(pid).nature),
        ...checkPartnerSlice(base, axes || {}, changes, evaluate),
      };
    });
    const sweep = auditSlice && checkAuditSlice(base, auditSlice, probe);
    const projectionRegression = !!projection && (!projection.unlinked || projection.linked || projection.oracle !== 'excluded');
    let cutoffRegression = false;
    if (cutoffLink) {
      // Keep the same Pokémon and HP token while changing the effect on the
      // display. A cutoff reading of that line cannot prove the link.
      const at = observed.findIndex(line => line.startsWith(`|${cutoffLink.kind}|`));
      if (at < 0 || !inf.complete) throw new Error(`${id}: fixture needs a verified display to test the cutoff`);
      const cutoff = observed.slice(0, at + 1);
      const matching = cutoff.slice();
      cutoff[at] = cutoff[at].split('|[from]')[0] + '|[from] Wish';
      const hasLink = rows => rows.some(j => j.stat === cutoffLink.stat);
      cutoffRegression = !hasLink(inf.joints);
      const turnStart = observed.findIndex(line => line === '|turn|1') + 1;
      const simCache = new Map();
      for (const partial of [cutoff, matching, observed.slice(0, turnStart)]) {
        const pass = await evidencePass({
          inputLog: inf.built.inputLog, observed: partial, channel, knowledge: cloneKnowledge(inf.knowledge),
          cache: new Map(), simCache, joints: true,
        });
        cutoffRegression ||= hasLink(pass.joints);
      }
    }
    const pair = excludedPair && played.find(probe => probe.changes === excludedPair);
    const excludedPairRegression = !!pair && !(pair.projected && pair.ordered && pair.withoutLink && !pair.kept && pair.oracle === 'excluded');
    const excludedSpreadRegression = exclusions.some(row => row.projected || row.oracle !== 'excluded');
    const jointMatchRegression = !!jointMatch && (played[1].oracle !== 'matched' || !played[1].kept);
    yield {
      id, channel, known, inferenceCpuMs, complete: inf.complete, stop: inf.stop, work: inf.work, played,
      projection, exclusions, audit: sweep, ...(verifyPruning ? { parity } : {}),
      projectionRegression, jointMatchRegression, cutoffRegression, excludedPairRegression, excludedSpreadRegression,
      pokemon: inf.pokemon.filter(p => p.seen).map(({ id, species, spreads }) => ({ id, species, spreads })),
    };
  }
}

// Probe complete assignments. A partner slice can show that a particular
// combination is impossible, while partners outside that slice may still
// complete the same individual spread.
function* fuzzCandidates(base, inf) {
  const seen = new Map(inf.pokemon.filter(p => p.seen && !p.known).map(p => [p.id, p]));
  yield {};
  for (const [pid, mon] of seen) {
    const evs = base.get(pid);
    const stats = STAT_IDS.filter(stat => mon.stats[stat]);
    for (const stat of stats) {
      const { min, max } = mon.stats[stat];
      for (const value of new Set([min, max])) {
        const corner = spreadAt(inf.knowledge.get(pid), stat, value, evs);
        if (corner) yield { [pid]: fullEvs(corner) };
      }
    }
    // Cross nearby values on the two most constrained axes, including
    // allocations just outside their surviving ranges.
    const width = stat => mon.stats[stat].max - mon.stats[stat].min;
    const axes = Object.fromEntries(stats.sort((a, b) => width(a) - width(b)).slice(0, 2).map(stat => [
      stat, [evs[stat], evs[stat] - 1, evs[stat] + 1].filter(value => value >= 0 && value < SPAN),
    ]));
    yield* sliceSpreads(base, { [pid]: axes });
  }
  for (const { attacker, defender, stat } of inf.joints) {
    if (attacker === defender || !seen.get(attacker)?.stats[stat] || !seen.get(defender)?.stats.hp) continue;
    const axis = (pid, field) => {
      const { min, max } = seen.get(pid).stats[field];
      return [...new Set([base.get(pid)[field], min, max])];
    };
    yield* sliceSpreads(base, { [attacker]: { [stat]: axis(attacker, stat) }, [defender]: { hp: axis(defender, 'hp') } });
  }
}

function fuzzDivergence(observed, actual) {
  const diff = firstFuzzDivergence(observed, actual || []);
  if (!diff) return null;
  const expected = diff.expected ?? null;
  const [, kind, , value] = (expected || diff.actual || '').split('|');
  const effect = (expected || '').split('|[from] ')[1]?.split('|')[0];
  const lastMove = observed.slice(0, diff.index).findLast(line => line.startsWith('|move|'))?.split('|')[3];
  const label = [kind, effect || (kind === 'move' ? value : lastMove)].map(toID).filter(Boolean).join('-');
  return { ...diff, expected, actual: diff.actual ?? null, label: label || 'protocol' };
}

async function probeFuzzFixture(fixture) {
  const { teams, names, formatid, known, channel } = fixture;
  const packed = teams.map(team => Teams.pack(team));
  const observed = play(fixture, packed);
  if (!observed) throw new Error(`${fixture.id}: the recorded choices do not replay`);
  const base = new Map(teams.flatMap((team, s) => team.map((set, i) => [
    `p${s + 1}:${i}`, { ...fullEvs(set.evs), nature: set.nature },
  ])));
  const sets = teams.map((team, s) => known[s] ? team : team.map(set => ({ ...set, evs: fullEvs() })));
  const usage = Object.fromEntries(teams.flatMap((team, s) => known[s] ? [] : team.map(set => [
    set.species, [[set.nature, STAT_IDS.map(stat => set.evs?.[stat] || 0).join('/'), 1]],
  ])));
  const inf = await inferSpreads({ formatid, sets, known, playerNames: names, observed, channel, threads: 1, usage });
  const joints = indexJoints(inf.joints);
  let choiceLimit;
  try {
    if (teams.flat().some(set => toID(set.ability) === 'illusion')) throw new AmbiguousChoices('Illusion can hide the chosen actor');
    play(fixture, packed, { proveChoices: true });
  } catch (error) {
    if (!(error instanceof AmbiguousChoices)) throw error;
    choiceLimit = error.message;
  }
  const seen = new Set();
  const counts = { matched: 0, rejected: 0, falsePositive: 0, soundnessFailure: 0, unresolved: 0 };
  const reasons = new Set();
  const findings = new Map();
  const unresolved = [];
  let runs = 0;
  for (const candidate of fixture.candidates || fuzzCandidates(base, inf)) {
    const changes = {};
    for (const pid of Object.keys(candidate).sort()) {
      const evs = fullEvs(candidate[pid]);
      if (!base.has(pid) || known[Number(pid[1]) - 1] || !legalAllocation(evs)) {
        throw new Error(`${fixture.id}: invalid candidate allocation for ${pid}`);
      }
      if (STAT_IDS.some(stat => evs[stat] !== base.get(pid)[stat])) changes[pid] = evs;
    }
    const key = JSON.stringify(changes);
    if (seen.has(key)) continue;
    seen.add(key);
    const spreads = new Map([...base].map(([pid, evs]) => [
      pid, changes[pid] ? { ...fullEvs(changes[pid]), nature: evs.nature } : evs,
    ]));
    const projected = [...spreads].every(([pid, evs]) => containsSpread(inf.knowledge.get(pid), evs, evs.nature));
    const linked = linksAllow(joints, spreads);
    const ordered = ordersAllow(inf.orders, spreads, inf.knowledge);
    const kept = projected && linked && ordered;
    const candidateTeams = teams.map((team, s) => Teams.pack(team.map((set, i) => ({ ...set, evs: spreads.get(`p${s + 1}:${i}`) }))));
    const got = play(fixture, candidateTeams);
    const diff = fuzzDivergence(observed, got);
    let result;
    if (!diff) result = { oracle: 'matched', runs: 1 };
    else if (kept && (choiceLimit || !inf.complete)) {
      result = { oracle: 'unresolved', runs: 1, reason: choiceLimit ? 'unproved choices' : 'inference incomplete' };
    } else result = classify(fixture, candidateTeams, observed);
    runs += result.runs;
    if (result.oracle === 'unresolved' || (result.oracle === 'excluded' && choiceLimit)) {
      counts.unresolved++;
      reasons.add(result.reason || 'unproved choices');
      if (traceOracle) unresolved.push({
        changes, kept, runs: result.runs, reason: result.reason || 'unproved choices', trueDiceAt: diff?.index, trace: result.trace,
      });
    } else if (result.oracle === 'matched' ? !kept : kept) {
      const outcome = kept ? 'falsePositive' : 'soundnessFailure';
      counts[outcome]++;
      const limit = [!projected && 'range', !linked && 'link', !ordered && 'order'].filter(Boolean).join('-');
      const mechanism = kept ? diff.label : `${limit}-${diff?.label || 'matching-replay'}`;
      const signature = `${outcome} ${mechanism}`;
      if (!findings.has(signature)) findings.set(signature, { outcome, mechanism, changes, diff, projected, linked, ordered });
    } else counts[result.oracle === 'matched' ? 'matched' : 'rejected']++;
  }
  if (!inf.complete) reasons.add('inference incomplete');
  return {
    counts, runs, findings: [...findings.values()], reasons: [...reasons],
    ...(traceOracle && { choiceGuard: choiceLimit, unresolved }),
  };
}

// Retain the recorded preview and any replacement requests. Only a prefix
// ending at a whole turn is considered during reduction.
export async function fuzzOracleBattle(id, played, views) {
  const playerLines = played.inputLog.filter(line => /^>player p[12] /.test(line));
  const players = playerLines.map(line => JSON.parse(line.slice(line.indexOf('{'))));
  const teams = players.map(player => Teams.unpack(player.team));
  const start = JSON.parse(played.inputLog.find(line => line.startsWith('>start ')).slice(7));
  const choicesByTurn = new Map();
  for (const { turn, side, raw } of played.choices) {
    if (!choicesByTurn.has(turn)) choicesByTurn.set(turn, []);
    const steps = choicesByTurn.get(turn);
    const s = Number(side[1]) - 1;
    if (!steps.length || steps.at(-1)[s] !== null || s === 0) steps.push([null, null]);
    steps.at(-1)[s] = raw;
  }
  const prefixes = [...choicesByTurn.values()].slice(1);
  const battle = { id, formatid: start.formatid, seed: start.seed, names: players.map(p => p.name), teams, preview: choicesByTurn.get(0)?.[0] };
  const original = { ...battle, turns: prefixes.flat() };
  const reproduced = play({ ...original, channel: 1 }, players.map(p => p.team));
  if (!reproduced || firstFuzzDivergence(battleLines(played.ch1), reproduced)) throw new Error(`${id}: the fuzz choices do not replay`);
  const result = {};
  for (const [view, { channel, infer }] of Object.entries(views)) {
    const fixture = { ...original, channel, known: [!infer.includes('p1'), !infer.includes('p2')] };
    const row = await probeFuzzFixture(fixture);
    let remaining = row.findings;
    for (let n = 0; n < prefixes.length && remaining.length; n++) {
      const turns = prefixes.slice(0, n).flat();
      const retry = await probeFuzzFixture({ ...fixture, turns, candidates: remaining.map(f => f.changes) });
      for (const finding of remaining) {
        const shorter = retry.findings.find(f => f.outcome === finding.outcome && f.mechanism === finding.mechanism);
        if (shorter) Object.assign(finding, shorter, { turns });
      }
      remaining = remaining.filter(f => !f.turns);
    }
    for (const finding of row.findings) {
      const { turns = fixture.turns, ...rest } = finding;
      finding.fixture = {
        ...fixture, turns, id: `${id.replace(':', '-')}-${view.replace('@', '-')}-${rest.mechanism}`,
        candidates: [rest.changes],
      };
      delete finding.turns;
    }
    result[view] = row;
  }
  return result;
}

export async function* fuzzOracleFixtures(only) {
  for (const fixture of fixtures.fuzz || []) {
    if (only.has(fixture.id)) yield { id: fixture.id, ...await probeFuzzFixture(fixture) };
  }
}
