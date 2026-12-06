import { createHash } from 'node:crypto';
import { createRequire } from 'module';

import { battleLines, firstDivergence } from './protocol.mjs';
import { inputLogLines } from './truncate.mjs';
import { BUDGET, SPAN, STAT_IDS, canonicalNatureName, cloneKnowledge, containsSpread, fullEvs } from './inference/knowledge.mjs';
import { evidencePass } from './inference/evidence.mjs';
import { inferSpreads } from './inference/infer.mjs';
import { indexJoints, linksAllow } from './inference/joints.mjs';

const require = createRequire(import.meta.url);
const { Battle, Dex, PRNG, Teams, TeamValidator, toID } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const fixtures = require('../fixtures/false.js');
const defaultFormat = 'gen9championsvgc2026regmc';
const playerNames = ['Player 1', 'Player 2'];
const seed = '1,2,3,4';

const channelLines = (raw, channel) => battleLines(extractChannelMessages(raw.join('\n'), [channel])[channel]);
const disagrees = (lines, observed, offset = 0) => lines.some((line, i) => line !== observed[offset + i]);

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
function visibleChoices(battle, choices, id) {
  const fail = why => { throw new Error(`${id}: turn ${battle.turn} does not prove its choices (${why})`); };
  return choices.flatMap((choice, side) => {
    const { active, activeRequest } = battle.sides[side];
    const moves = choice.split(',').map(part => /^move (\d+)(?: ([+-]?\d+))?$/.exec(part.trim()));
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
        throw new Error(`${id}: turn ${this.turn} has an ambiguous choice (${event})`);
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
  if (!allVisible || changedMons) throw new Error(`${id}: turn ${turn} does not prove every actor's move and target`);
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
      throw new Error(`${id}: turn ${battle.turn} does not prove its replacement choice`);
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
      battle.setPlayer(`p${s + 1}`, { name: playerNames[s], team });
    }
  }
  return battle;
}

function teamPreviewSnapshot(fixture, packedTeams) {
  const { channel } = fixture;
  const battle = createBattle(fixture, packedTeams, { setupPrng: () => {} });
  try {
    for (const [s, choice] of ['team 1234', 'team 1234'].entries()) {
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

function play(fixture, packedTeams, { setupPrng, observed, proveChoices, snapshot } = {}) {
  const { turns, channel, id } = fixture;
  const battle = createBattle(fixture, packedTeams, { setupPrng, proveChoices, snapshot });
  try {
    const startTurns = snapshot ? turns : [['team 1234', 'team 1234'], ...turns];
    for (const choices of startTurns) {
      const turn = battle.turn;
      const at = battle.log.length;
      const replacing = battle.requestState === 'switch';
      const expected = proveChoices && turn
        ? (replacing ? visibleReplacements(battle, choices, id) : visibleChoices(battle, choices, id)) : null;
      for (const [s, choice] of choices.entries()) {
        const request = battle.sides[s].activeRequest;
        if (choice === null ? !request?.wait : !request || !battle.choose(`p${s + 1}`, choice)) return null;
      }
      if (expected) {
        const lines = channelLines(battle.log.slice(at), channel);
        if (replacing) {
          const seen = lines.filter(line => /^\|(switch|drag|replace|swap|faint|move)\|/.test(line));
          if (seen.length !== expected.length || !expected.every(prefix => seen.some(line => line.startsWith(prefix)))) {
            throw new Error(`${id}: turn ${turn} does not show every selected replacement`);
          }
        } else {
          checkVisibleMoves(lines, expected, id, turn);
        }
      }
      if (observed) checkPrefix(battle, observed, channel);
    }
    return channelLines(battle.log, channel);
  } finally {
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
function classify(fixture, packedTeams, observed, prune = true) {
  const { channel, drawLimit: limit = 512 } = fixture;
  try {
    const got = play(fixture, packedTeams, { observed });
    if (got?.length === observed.length && !disagrees(got, observed)) return { oracle: 'matched', runs: 1 };
  } catch (error) {
    if (error !== diverged) throw error;
  }
  const snapped = prune ? teamPreviewSnapshot(fixture, packedTeams) : null;
  if (snapped && disagrees(snapped.startLog, observed)) return { oracle: 'excluded', runs: 1 };
  const snapshot = snapped?.snapshot || null;
  const pending = [[]];
  let runs = 1;
  let unknown = false;
  while (pending.length && runs <= limit) {
    const draws = pending.pop();
    runs++;
    let at = 0;
    const setup = (prng, battle) => {
      const next = count => {
        if (!Number.isSafeInteger(count) || count < 1 || count > limit) throw unsupported;
        if (count === 1) return 0;
        if (at === draws.length) {
          if (prune) checkPrefix(battle, observed, channel);
          throw new NeedDraw(count);
        }
        return draws[at++];
      };
      enumerateDraws(prng, battle, next, prune);
    };
    try {
      const got = play(fixture, packedTeams, { setupPrng: setup, observed, snapshot });
      if (got?.length === observed.length && !disagrees(got, observed)) return { oracle: 'matched', runs };
    } catch (error) {
      if (error === diverged) continue;
      if (error === unsupported) {
        unknown = true;
        continue;
      }
      if (!(error instanceof NeedDraw)) throw error;
      for (let i = error.count - 1; i >= 0; i--) pending.push([...draws, i]);
    }
  }
  if (pending.length || unknown) return { oracle: 'unresolved', runs, reason: pending.length ? 'draw limit' : 'unsupported draw' };
  return { oracle: 'excluded', runs };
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
  const recordMismatch = (index, actual) => {
    if (!divergence || index > divergence.index) divergence = { index, expected: observed[index] ?? null, actual: actual ?? null };
  };
  do {
    runs++;
    let at = 0;
    // The recorded seed orders the branches. Every other outcome is queued
    // as well, even after a reseed or a different sequence of draws.
    const prefer = new PRNG(start.seed);
    const take = need => {
      if (at === choices.length) throw need;
      return choices[at++];
    };
    const setupPrng = (prng, battle) => enumerateDraws(prng, battle, (count, preferred) => {
      if (!Number.isSafeInteger(count) || count < 1 || count > 2 ** 32) throw unsupported;
      if (count === 1) return 0;
      if (at === choices.length) checkPrefix(battle, observed, channel, recordMismatch);
      return take(new NeedDraw(count, preferred));
    }, true, prefer);
    let battle;
    try {
      battle = createBattle({ start, seed: start.seed }, [], { setupPrng });
      if (battle.gameType !== 'doubles' || !battle.format.mod.startsWith('champions')) throw unknownChoice;
      let following = new Set();
      for (const { type, arg, side, player } of commands) {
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
          if (at === choices.length) throw new NeedChoice(choiceOptions(current, arg));
          const choice = choices[at++];
          if (!battle.choose(type, choice)) throw diverged;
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
      if (!diff) return { verdict: 'witness', runs, choiceForks, drawForks };
      if (!battle.ended && got.length <= observed.length) throw unknownChoice;
      recordMismatch(diff.index, diff.actual);
      // A finished path that differs ends like one cut short: its last choice
      // gives way to the next, or the stack and the choices fall out of step.
      throw diverged;
    } catch (error) {
      if (error instanceof NeedDraw) {
        drawForks++;
        const { count, preferred } = error;
        stack.push((function* () {
          yield preferred;
          for (let i = 0; i < count; i++) if (i !== preferred) yield i;
        })());
      } else if (error instanceof NeedChoice) {
        choiceForks++;
        stack.push(error.options);
      } else {
        choices.pop();
        if (error === unsupported) unknown.add('unsupported draw');
        else if (error === unknownChoice) unknown.add(error);
        else if (error !== diverged) throw error;
      }
    } finally {
      battle?.destroy();
    }
    while (stack.length) {
      const next = stack.at(-1).next();
      if (!next.done) {
        choices.push(next.value);
        break;
      }
      stack.pop();
      choices.pop();
    }
  } while (stack.length && runs < nodeLimit);
  if (stack.length) unknown.add('node limit');
  const work = { runs, choiceForks, drawForks };
  if (unknown.size || !divergence) return { verdict: 'unresolved', ...work, reasons: unknown.size ? [...unknown] : [unknownChoice] };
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
