import { deepEqual, equal, notEqual, throws } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { deserialize, serialize } from 'node:v8';

import { battleLines, firstDivergence } from './protocol.mjs';
import {
  applyJointChoice, channelLines, checkPrefix, choicePairs, choicePlan, choiceStateKey, diverged, jointChoices,
  DiagnosticModuleLoad, nextChoiceWindow, playChoicePlan, replayWithLoadCheck, simulatorAuditIdentity,
  simulatorLoadCount, simulatorLoadReport, startSimulatorAudit, unknownChoice, verifyChoiceWindow,
  verifyRebuiltWitness, withInjectedSimulatorLoad, withSimulatorDiagnostic,
} from './oracle-choices.mjs';
import { inputLogLines } from './truncate.mjs';
import { BUDGET, SPAN, STAT_IDS, canonicalNatureName, cloneKnowledge, containsSpread, fullEvs } from './inference/knowledge.mjs';
import { maskKeys, rangesOf } from './inference/knowledge.mjs';
import { evidencePass } from './inference/evidence.mjs';
import { inferSpreads, rebuildTeams } from './inference/infer.mjs';
import { indexJoints, linksAllow } from './inference/joints.mjs';
import { closedUsageFor, shownAbilities, withinUsageCut } from './inference/usage.mjs';
import { mimicRecipe, playMimic, usageSpreads } from './mimic.mjs';
import { loadSource, setsFromLog } from './replay-source.mjs';
import { spreadAt } from './inference/knowledge.mjs';
import { firstDivergence as firstFuzzDivergence } from './protocol.mjs';

const require = createRequire(import.meta.url);
const { Battle, Dex, PRNG, Side, Teams, TeamValidator, toID } = require('pokemon-showdown');
const fixtures = require('../fixtures/false.js');
const defaultFormat = 'gen9championsvgc2026regmc';
const playerNames = ['Player 1', 'Player 2'];
const seed = '1,2,3,4';
const preview = ['team 1234', 'team 1234'];

const disagrees = (lines, observed, offset = 0) => lines.some((line, i) => line !== observed[offset + i]);

class NeedDraw {
  constructor(count, preferred = 0) {
    this.count = count;
    this.preferred = Number.isInteger(preferred) && preferred >= 0 && preferred < count ? preferred : 0;
  }
}
function* drawOptions({ count, preferred }) {
  yield preferred;
  for (let i = 0; i < count; i++) if (i !== preferred) yield i;
}

const unsupported = Symbol('unsupported random draw');
const rejectRandom = () => { throw unsupported; };

// A fixture proof uses plain move choices, with each actor and each explicit
// target visible in the selected channel. Check the request that Showdown
// actually offered and the log it emitted, including actors forced to skip.
class AmbiguousChoices extends Error {}

function visibleChoices(battle, choices, id, looseSlots = null) {
  const fail = why => { throw new AmbiguousChoices(`${id}: turn ${battle.turn} does not prove its choices (${why})`); };
  return choices.flatMap((choice, side) => {
    const { active, activeRequest, pokemon: team } = battle.sides[side];
    const parts = choice?.split(',').map(part => part.trim()) || [];
    if (parts.length !== active.length) fail('missing active Pokémon');
    return active.flatMap((pokemon, slot) => {
      // A fainted slot passes: nothing of it shows, and nothing else can.
      if (parts[slot] === 'pass' && pokemon?.fainted) return [];
      // A switch shows the Pokémon it brings in by name, unless the name is
      // not its own: a side that could hold Illusion proves no switch.
      const switching = /^switch (\d+)$/.exec(parts[slot]);
      if (switching) {
        const entrant = team[Number(switching[1]) - 1];
        if (!entrant || entrant.isActive || entrant.fainted || pokemon.illusion
          || team.filter(p => p.name === entrant.name).length !== 1
          || team.some(p => Object.values(battle.dex.species.get(p.species.name).abilities)
            .some(ability => battle.dex.abilities.get(ability).id === 'illusion'))) fail('non-visible switch');
        return [{ switchLine: `|switch|${pokemon.getSlot()}: ${entrant.name}|` }];
      }
      const match = /^move (\d+)(?: ([+-]?\d+))?( mega)?$/.exec(parts[slot]);
      const offered = activeRequest?.active?.[slot]?.moves;
      const requested = match && offered?.[Number(match[1]) - 1];
      if (!requested || pokemon.fainted || pokemon.illusion) {
        fail('non-visible move selection');
      }
      // Only the chosen move runs: its own targeting callbacks can show
      // another target than the one chosen. Callbacks on the field are
      // caught as they run (guardChoiceEvents).
      const move = battle.dex.moves.get(requested.id);
      if (move.id === 'struggle' || move.smartTarget || move.onModifyTarget || move.onModifyMove) {
        fail('move or target can be substituted');
      }
      const target = match[2] ? pokemon.getAtLoc(Number(match[2])) : null;
      // A loose selection is tried, not read off the log: any target Showdown
      // takes, a fainted one too.
      if (match[2] && (!target || target.fainted) && !looseSlots?.has(`${side}:${slot}`)) fail('unavailable target');
      // A Mega Evolution, chosen or not, shows at the start of the turn.
      const megaShown = !!activeRequest?.active?.[slot]?.canMegaEvo;
      // Every selection this request offers the slot, with the same Mega
      // Evolution: what it could have chosen if its move never shows. Showdown
      // takes any target its position allows, a fainted one too.
      const alternatives = offered.flatMap(({ disabled, target: kind }, i) => {
        if (disabled) return [];
        const locs = battle.actions.targetTypeChoices(kind)
          ? [...active.keys()].flatMap(n => [n + 1, -(n + 1)]).filter(loc => battle.validTargetLoc(loc, pokemon, kind))
          : [null];
        return locs.map(loc => `move ${i + 1}${loc === null ? '' : ` ${loc}`}${match[3] || ''}`);
      });
      return [{
        actor: pokemon.toString(), move: move.id, target: target?.getSlot(), ...(megaShown ? { mega: !!match[3] } : {}),
        side, slot, recorded: parts[slot], alternatives,
      }];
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

function checkVisibleMoves(lines, expected, id, turn, loose = false) {
  // A target is compared by its slot: a switch before the move puts another
  // Pokémon there, and with no faint, swap or drag before the last move no
  // other slot's choice can land on it.
  const moves = lines.filter(line => line.startsWith('|move|')).map(line => line.split('|'));
  // With `loose`, an actor the turn shows only as unable to move (a flinch,
  // full paralysis, sleep) is returned instead: its selection is unproved,
  // and the caller tries every one its request offered.
  const unseen = loose ? expected.filter(entry => entry.move
    && !moves.some(parts => parts[2] === entry.actor)
    && lines.some(line => line.startsWith(`|cant|${entry.actor}|`))) : [];
  const acting = expected.filter(entry => entry.move && !unseen.includes(entry));
  const allVisible = moves.length === acting.length && acting.every(({ actor, move, target, mega }) => {
    const matching = moves.filter(parts => parts[2] === actor);
    if (matching.length !== 1) return false;
    const [, , , name, shown, ...attrs] = matching[0];
    if (mega !== undefined && lines.some(line => line.startsWith(`|-mega|${actor}|`)) !== mega) return false;
    return toID(name) === move && (!target || shown.split(':')[0] === target) && !attrs.some(a => a.startsWith('[from]'));
  });
  const switched = expected.filter(entry => entry.switchLine).every(({ switchLine }) => lines.some(line => line.startsWith(switchLine)));
  const lastMove = lines.findLastIndex(line => line.startsWith('|move|'));
  // A faint empties a slot, and a later move chosen at one target can be
  // turned onto the other: such a move proves no target after it. A move
  // with no chosen target (spread, self, side) is not turned.
  const firstFaint = lines.findIndex(line => line.startsWith('|faint|'));
  const changedMons = lines.slice(0, Math.max(lastMove, 0)).some(line => /^\|(drag|replace|swap)\|/.test(line))
    || (firstFaint >= 0 && lines.slice(firstFaint).some(line => {
      const parts = line.startsWith('|move|') && line.split('|');
      return parts && acting.some(({ actor, target }) => actor === parts[2] && target);
    }));
  if (!allVisible || !switched || changedMons) throw new AmbiguousChoices(`${id}: turn ${turn} does not prove every actor's move and target`);
  return unseen;
}

function visibleReplacements(battle, choices, id) {
  return choices.flatMap((choice, i) => {
    const side = battle.sides[i];
    if (choice === null && side.activeRequest?.wait) return [];
    const slots = side.activeRequest?.forceSwitch || [];
    const fail = () => { throw new AmbiguousChoices(`${id}: turn ${battle.turn} does not prove its replacement choice`); };
    // A doubles replacement names each slot: the one it refills by the
    // Pokémon brought in, shown by name, and the other as a pass. A side that
    // could hold Illusion proves no replacement.
    const parts = String(choice).split(',').map(part => part.trim());
    if (!slots.includes(true) || parts.length !== slots.length
      || side.pokemon.some(p => Object.values(battle.dex.species.get(p.species.name).abilities)
        .some(ability => battle.dex.abilities.get(ability).id === 'illusion'))) fail();
    const entrants = new Set();
    return slots.flatMap((must, slot) => {
      if (!must) {
        if (parts[slot] !== 'pass') fail();
        return [];
      }
      const match = /^switch (\d+)$/.exec(parts[slot]);
      const entrant = match && side.pokemon[Number(match[1]) - 1];
      if (!entrant || entrant.isActive || entrant.fainted || entrants.has(entrant)
        || side.pokemon.filter(p => p.name === entrant.name).length !== 1) fail();
      entrants.add(entrant);
      return [`|switch|${side.active[slot].getSlot()}: ${entrant.name}|`];
    });
  });
}

function searchPrng(seed) {
  const prng = new PRNG(seed);
  prng.random = rejectRandom;
  prng.randomChance = rejectRandom;
  prng.rng.next = rejectRandom;
  prng.setSeed = rejectRandom;
  prng.clone = rejectRandom;
  return prng;
}

function armBattle(battle, { id, proveChoices, prng, setupPrng }) {
  if (proveChoices) guardChoiceEvents(battle, id);
  if (prng) {
    battle.resetRNG = rejectRandom;
    Object.defineProperty(battle, 'prng', { get: () => prng, set: rejectRandom });
    setupPrng(prng, battle);
  }
}

function createBattle(fixture, packedTeams, { setupPrng, proveChoices, snapshot } = {}) {
  const { formatid, seed, id, start = { formatid, seed } } = fixture;
  // Constructor-time randomness would also be outside the draw search.
  const prng = setupPrng && searchPrng(seed);
  const battle = snapshot ? restoreSearchState(snapshot, prng) : new Battle({ ...start, prng });
  armBattle(battle, { id, proveChoices, prng, setupPrng });
  if (!snapshot) {
    for (const [s, team] of packedTeams.entries()) {
      battle.setPlayer(`p${s + 1}`, { name: (fixture.names || playerNames)[s], team });
    }
  }
  return battle;
}

// Showdown writes references as strings and decodes them without a type
// marker. A literal can then round-trip as a reference. The decoder strips
// the first and last characters if either one is a bracket on that end.
function hasReferenceText(value) {
  if (typeof value !== 'string') return !!value && typeof value === 'object' && Object.values(value).some(hasReferenceText);
  const text = value.trim();
  return (text.startsWith('[') || text.endsWith(']')) && /^[A-Za-z]+(?::.*)?$/s.test(text.slice(1, -1));
}

function fixtureHasReferenceText(fixture, packedTeams) {
  return hasReferenceText(fixture.start) || hasReferenceText(fixture.names)
    || packedTeams.some(team => hasReferenceText(Teams.unpack(team)));
}

function teamPreviewSnapshot(fixture, packedTeams) {
  if (fixtureHasReferenceText(fixture, packedTeams)) return null;
  const { channel } = fixture;
  const battle = createBattle(fixture, packedTeams, { setupPrng: () => {} });
  try {
    for (const [s, choice] of (fixture.preview || preview).entries()) {
      if (!battle.sides[s].activeRequest || !battle.choose(`p${s + 1}`, choice)) return null;
    }
    const snapshot = saveSearchState(battle);
    if (!snapshot) return null;
    const restored = restoreSearchState(snapshot, battle.prng);
    restored.destroy();
    return { snapshot, startLog: channelLines(battle.log, channel) };
  } catch (error) {
    if (error === unsupported || error === unrestorable) return null;
    throw error;
  } finally {
    battle.destroy();
  }
}

function play(fixture, packedTeams, { setupPrng, observed, proveChoices, guardChoices = proveChoices, snapshot, recordMismatch, checkChoices, loose } = {}) {
  const { turns, channel, id } = fixture;
  const battle = createBattle(fixture, packedTeams, { setupPrng, proveChoices: guardChoices, snapshot });
  const check = () => { if (observed) checkPrefix(battle, observed, channel, recordMismatch); };
  try {
    const startTurns = snapshot ? turns : [fixture.preview || preview, ...turns];
    // A turn's moves are read once the turn has played: a replacement in its
    // middle asks for a choice before the rest of its moves show.
    let pending = null;
    const settle = () => {
      if (!pending) return;
      const unseen = checkVisibleMoves(channelLines(battle.log.slice(pending.at), channel), pending.expected, id, pending.turn, !!loose);
      for (const { side, slot, recorded, alternatives } of unseen) {
        loose.push({ window: pending.window, turn: pending.turn, side, slot, recorded, alternatives });
      }
      pending = null;
    };
    for (const [k, choices] of startTurns.entries()) {
      if (pending && battle.turn !== pending.turn) settle();
      checkChoices?.(battle, choices);
      const turn = battle.turn;
      const at = battle.log.length;
      const replacing = battle.requestState === 'switch';
      const expected = guardChoices && turn
        ? (replacing ? visibleReplacements(battle, choices, id) : visibleChoices(battle, choices, id)) : null;
      // Capture the requests together: the last owed choice can immediately
      // advance the battle and replace the waiting side's request.
      const requests = battle.sides.map(side => side.activeRequest);
      for (const [s, choice] of choices.entries()) {
        const request = requests[s];
        if (!request || (choice === null ? !request.wait : request.wait || !battle.choose(`p${s + 1}`, choice))) {
          if (guardChoices) throw new AmbiguousChoices(`${id}: turn ${turn} cannot replay ${choice}`);
          return null;
        }
      }
      if (proveChoices && expected) {
        const lines = channelLines(battle.log.slice(at), channel);
        if (replacing) {
          // A replacement in the middle of a turn (a pivot move, an Eject
          // Button) is followed by the rest of the turn, whose moves the
          // turn's own check reads.
          const end = pending ? lines.findIndex(line => /^\|(move|turn|upkeep)(\||$)/.test(line)) : -1;
          const seen = (end < 0 ? lines : lines.slice(0, end)).filter(line => /^\|(switch|drag|replace|swap|faint|move)\|/.test(line));
          if (seen.length !== expected.length || !expected.every(prefix => seen.some(line => line.startsWith(prefix)))) {
            throw new AmbiguousChoices(`${id}: turn ${turn} does not show every selected replacement`);
          }
        } else {
          settle();
          pending = { expected, at, turn, window: snapshot ? k : k - 1 };
        }
      }
      check();
    }
    settle();
    return channelLines(battle.log, channel);
  } catch (error) {
    if (error instanceof AmbiguousChoices) check();
    throw error;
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
function classifyLegacy(fixture, packedTeams, observed, prune = true, choices = null) {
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
  let runs = 1;
  const reasons = new Set();
  while (pending.length && runs <= limit) {
    const draws = pending.pop();
    runs++;
    let at = 0;
    const setup = (prng, battle) => {
      const next = count => {
        if (!Number.isSafeInteger(count) || count < 1 || count > limit) throw unsupported;
        if (count === 1) return 0;
        if (at === draws.length) {
          if (prune) checkPrefix(battle, observed, channel, recordMismatch);
          throw new NeedDraw(count);
        }
        return draws[at++];
      };
      enumerateDraws(prng, battle, next, prune);
    };
    try {
      const got = play(fixture, packedTeams, { setupPrng: setup, observed, snapshot, guardChoices: !!choices, recordMismatch });
      if (got?.length === observed.length && !disagrees(got, observed)) return { oracle: 'matched', runs };
      if (got && recordMismatch) {
        const { index, actual } = firstDivergence(observed, got);
        recordMismatch(index, actual);
      }
    } catch (error) {
      if (error === diverged) continue;
      if (error === unsupported || error instanceof AmbiguousChoices) {
        reasons.add(error === unsupported ? 'unsupported draw' : error.message);
        continue;
      }
      if (!(error instanceof NeedDraw)) throw error;
      for (let i = error.count - 1; i >= 0; i--) pending.push([...draws, i]);
    }
  }
  if (pending.length) reasons.add('draw limit');
  if (reasons.size) return { oracle: 'unresolved', runs, reason: [...reasons].at(-1), reasons: [...reasons] };
  return excluded(runs);
}

class NeedChoice {
  constructor(options, resume) {
    this.options = options;
    this.resume = resume;
  }
}

// Exhaust the newest decision before advancing any ancestor. A visitor can
// prune a subtree or supply an iterator with screened entries removed.
function depthFirst(root, limit, visit, onDecision, loadCount = simulatorLoadCount) {
  const stack = [];
  const screened = [];
  let node = root;
  let depth = 0;
  for (let runs = 1; ; runs++) {
    const { matched, fork, branch, exhausted } = visit(node);
    if (matched) return { matched, runs };
    if (fork) {
      const draw = fork instanceof NeedDraw;
      stack.push({
        depth: depth + 1,
        kind: draw ? 'draw' : 'choice',
        options: draw ? drawOptions(fork) : fork.options,
        branch, exhausted, resume: fork.resume,
      });
    }
    while (stack.length || (loadCount() && screened.length)) {
      if (loadCount() && screened.length) {
        // Reopen previously screened forks in their original traversal order.
        stack.push(...screened.splice(0).reverse());
      }
      const frame = stack.at(-1);
      if (loadCount() && frame.resume) {
        frame.options = frame.resume();
        frame.resume = null;
      }
      const before = loadCount();
      const { done, value } = frame.options.next();
      // Discard the yielded pair as well as a screened iterator's rejections
      // when advancement loads code. The reopened iterator still owes that pair.
      if (frame.resume && before !== loadCount()) continue;
      if (!done) {
        if (runs >= limit) return { runs, limited: true };
        node = frame.branch(value, frame.kind);
        depth = frame.depth;
        onDecision?.({ depth, kind: frame.kind, value });
        break;
      }
      if (frame.resume) {
        const { depth, kind, branch, resume } = frame;
        screened.push({ depth, kind, branch, resume });
      }
      frame.exhausted?.();
      stack.pop();
    }
    if (!stack.length) return { runs };
  }
}

const unknownInput = 'unsupported input log command';
export const CHOICE_VERIFICATION_VERSION = 4;
// Bump when sampling or verdict search changes which samples can resolve.
export const SAMPLE_AUDIT_REVISION = 20;

export function choiceVerificationLimit() {
  if (process.env.ENCOREABLE_VERIFY_CHOICES !== '1') return null;
  const limit = Number(process.env.ENCOREABLE_VERIFY_CHOICES_LIMIT ?? 200_000);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('ENCOREABLE_VERIFY_CHOICES_LIMIT needs a positive integer');
  return limit;
}

export function summarizeChoiceVerification(checks) {
  const reports = checks.filter(Boolean);
  if (!reports.length) return;
  const requests = [];
  let legacyWindows = 0;
  const reasons = new Set();
  for (const report of reports) {
    if (report.version === CHOICE_VERIFICATION_VERSION && Array.isArray(report.requests)) {
      requests.push(...report.requests);
      legacyWindows += report.legacyWindows || 0;
    } else {
      legacyWindows += report.windows ?? report.requests?.length ?? 0;
      reasons.add('outdated choice verification report');
    }
    for (const reason of report.reasons || []) reasons.add(reason);
  }
  let verified = 0;
  let unverified = legacyWindows;
  let different = 0;
  let trials = 0;
  let previewRequests = 0;
  let previewRequestsWithNewOutcomes = 0;
  for (const { kind, sides } of requests) {
    if (kind === 'teampreview') {
      previewRequests++;
      if (sides.some(side => side.preview?.newOutcomes.length)) previewRequestsWithNewOutcomes++;
    }
    if (sides.some(side => side.status === 'different')) different++;
    else if (sides.every(side => side.status === 'verified')) verified++;
    else unverified++;
    for (const side of sides) {
      trials += side.trials;
      if (side.reason) reasons.add(side.reason);
    }
  }
  if (!requests.length && !legacyWindows) reasons.add('no choice requests reached');
  const status = different ? 'different' : unverified || reasons.size ? 'incomplete' : 'verified';
  return {
    version: CHOICE_VERIFICATION_VERSION, status, verified, unverified, different, trials,
    previewRequests, previewRequestsWithNewOutcomes,
    reasons: [...reasons], requests, ...(legacyWindows ? { legacyWindows } : {}),
  };
}

function choiceRequest(battle, channel) {
  return { turn: battle.turn, kind: battle.requestState, channel, at: channelLines(battle.log, channel).length };
}

function freshChoiceStep(start, plan, decisions, observed, channel, seed) {
  const trial = new Battle({ ...start, strictChoices: false });
  const originalRandomizer = trial.randomizer;
  const prefer = new PRNG(start.seed);
  const reachedRequest = Symbol('replayed request');
  let at = 0;
  try {
    const next = count => {
      if (count === 1) return 0;
      const drawn = decisions[at++];
      if (!Number.isSafeInteger(drawn) || drawn < 0 || drawn >= count) {
        throw new Error('Fresh Showdown replay changed an earlier draw');
      }
      return drawn;
    };
    replayDraws(trial.prng, trial, next, prefer);
    playChoicePlan(trial, plan, observed, channel, prefer, () => {
      if (at === decisions.length) throw reachedRequest;
      const choices = decisions[at++];
      if (!Array.isArray(choices)) throw new Error('Fresh Showdown replay changed an earlier choice window');
      return choices;
    });
    throw new Error('Fresh Showdown replay ended before the oracle request');
  } catch (error) {
    if (error !== reachedRequest) {
      trial.destroy();
      throw error;
    }
    trial.randomizer = originalRandomizer;
    trial.prng = new PRNG(seed);
    return trial;
  }
}

function replayProgram(inputLog, packedTeams) {
  const [header, ...lines] = inputLogLines(inputLog);
  if (!header?.startsWith('>start ') || lines.some(line => !/^>(player|p[12]|rng|reseed|forcelose|forcewin|forcetie|chat|chat-inputlogonly)(?: |$)/.test(line))) {
    return null;
  }
  const start = JSON.parse(header.slice('>start '.length));
  // Teams given in the header would be played instead of the candidate's.
  if (start.p1 || start.p2) return null;
  const commands = lines.map(line => {
    const [, type, arg = ''] = /^>(\S+)(?: (.*))?$/.exec(line);
    if (type !== 'player') return { type, arg };
    const [, side, json] = /^(p[12]) (.*)$/.exec(arg);
    const player = JSON.parse(json);
    if (player.team) player.team = packedTeams[Number(side[1]) - 1];
    return { type, side, player };
  });
  return { start, commands };
}

function replaySearchPlan(inputLog, packedTeams) {
  const program = replayProgram(inputLog, packedTeams);
  if (!program) return { reason: unknownInput };
  try {
    return { ...program, plan: choicePlan(program.commands) };
  } catch (error) {
    if (error !== unknownChoice) throw error;
    return { reason: error };
  }
}

function checkReplayFormat(battle) {
  if (battle.gameType !== 'doubles' || !battle.format.mod.startsWith('champions')) throw unknownChoice;
}

function requestChoices(battle, observed, channel, preferred, fresh, spend, recordMismatch, snapshot, { verify, preview }) {
  let saved = snapshot;
  const seed = battle.prng.getSeed();
  const fork = () => {
    if (saved) {
      try {
        return restoreSearchState(saved, new PRNG(seed));
      } catch (error) {
        if (error !== unrestorable) throw error;
        saved = null;
      }
    }
    return fresh();
  };
  if (verify) verify(battle, preferred, fork);
  const reviewed = preview && !simulatorLoadCount();
  const canResume = reviewed && battle.requestState === 'teampreview';
  const options = {
    preferred, recordMismatch, fork, preview: reviewed,
    previewCurrent: () => !simulatorLoadCount(),
    spend: canResume ? kind => !simulatorLoadCount() && spend(kind) : spend,
  };
  const resume = canResume && (() => {
    const trial = fork();
    try {
      // Start with every pair. A rejection under the old loaded code is
      // not evidence about the same input after a module has loaded.
      return jointChoices(trial, channel, observed, { ...options, preview: false, spend });
    } finally {
      trial.destroy();
    }
  });
  return new NeedChoice(jointChoices(battle, channel, observed, options), resume);
}

function searchProbes(limit, onLimit) {
  const probes = { previewProbes: 0, choiceProbes: 0 };
  return {
    probes,
    countProbe(kind) {
      // Bound the screening work even if none of its candidates reach a
      // search node. The caller charges one node when it walks a branch.
      if (probes[kind] >= limit) {
        onLimit();
        return false;
      }
      probes[kind]++;
      return true;
    },
  };
}

function replayLegacy({ start, plan }, observed, channel, nodeLimit, { parity = false, verify, preview, onDecision } = {}) {
  const unknown = new Set();
  const visited = new Set();
  let drawForks = 0;
  let choiceForks = 0;
  const { probes, countProbe } = searchProbes(nodeLimit, () => unknown.add('probe limit'));
  let divergence;
  const recordMismatch = (index, actual) => {
    if (!divergence || index > divergence.index) divergence = { index, expected: observed[index] ?? null, actual: actual ?? null };
  };
  const walk = trace => {
    const choices = decisionPath(trace).map(entry => entry.value);
    let at = 0;
    const prefer = new PRNG(start.seed);
    const take = need => {
      if (at === choices.length) throw need;
      return choices[at++];
    };
    const setupPrng = (prng, battle) => {
      const next = (count, preferred) => {
        if (!Number.isSafeInteger(count) || count < 1 || count > 2 ** 32) throw unsupported;
        if (count === 1) return 0;
        if (at === choices.length) checkPrefix(battle, observed, channel, recordMismatch);
        const value = take(new NeedDraw(count, preferred));
        if (!Number.isSafeInteger(value) || value < 0 || value >= count) throw unsupported;
        return value;
      };
      replayDraws(prng, battle, next, prefer);
    };
    let battle;
    try {
      battle = createBattle({ start, seed: start.seed }, [], { setupPrng });
      battle.strictChoices = false;
      checkReplayFormat(battle);
      playChoicePlan(battle, plan, observed, channel, prefer, (preferred, cursor) => {
        if (at < choices.length) return choices[at++];
        if (!simulatorLoadCount() && (!parity || battle.requestState === 'teampreview')) {
          const key = JSON.stringify(cursor) + choiceStateKey(battle);
          if (visited.has(key)) throw diverged;
          visited.add(key);
        }
        if (parity) throw new NeedChoice(choicePairs(battle, channel, observed, { preferred, screen: false }));
        const decisions = choices.slice();
        const seed = prefer.getSeed();
        const fresh = () => freshChoiceStep(start, plan, decisions, observed, channel, seed);
        throw requestChoices(battle, observed, channel, preferred, fresh, countProbe, recordMismatch, null, { verify, preview });
      }, recordMismatch);
      return { matched: true };
    } catch (error) {
      if (error instanceof NeedDraw) {
        drawForks++;
      } else if (error instanceof NeedChoice) {
        choiceForks++;
      } else {
        if (error === unsupported) unknown.add('unsupported draw');
        else if (error === unknownChoice) unknown.add(error);
        else if (error !== diverged) throw error;
        return {};
      }
      return { fork: error, branch: (value, kind) => ({ kind, value, previous: trace }) };
    } finally {
      battle?.destroy();
    }
  };
  const { matched, runs, limited } = depthFirst(null, nodeLimit, trace => {
    const before = simulatorLoadCount();
    const result = walk(trace);
    if (!result.matched || before === simulatorLoadCount()) return result;
    const loaded = simulatorLoadCount();
    if (walk(trace).matched && loaded === simulatorLoadCount()) return result;
    unknown.add('late load');
    return {};
  }, onDecision);
  const work = { runs, choiceForks, drawForks, ...probes };
  if (matched) return { verdict: 'witness', ...work };
  if (limited) unknown.add('node limit');
  if (unknown.size || !divergence) return { verdict: 'unresolved', ...work, reasons: unknown.size ? [...unknown] : [unknownChoice] };
  return { verdict: 'excluded', ...work, divergence };
}

const afterAction = Symbol('after simulator action');
const unrestorable = Symbol('unrestorable battle state');
const unknownState = 'unrestorable battle state';
const { turnLoop, commitChoices } = Battle.prototype;
// The continuation below uses the loop's two log writes on entry and
// commitChoices' sendUpdates on return. A changed simulator uses command
// checkpoints until those entry and exit paths have been read again.
const resumableLoop = sourceHash(turnLoop) === 'a1dab5373f854a4fb348c34bfd531789516ffc9eb5a14d4306fc754b3e961553'
  && sourceHash(commitChoices) === '21c26803b1d4db85389104c6569a01736a1bd9007fb8b8b249c839d2a038b2bd';

function installActionCheckpoints(battle) {
  if (!resumableLoop || battle.turnLoop !== turnLoop || battle.commitChoices !== commitChoices) return;
  const runAction = battle.runAction;
  battle.turnLoop = function () {
    this.runAction = function (action) {
      const result = runAction.call(this, action);
      // The preview's team actions briefly have Pokémon only in the queue.
      if (this.turn && this.midTurn && !this.requestState && !this.ended && !this.eventDepth) throw afterAction;
      return result;
    };
    try {
      return turnLoop.call(this);
    } finally {
      this.runAction = runAction;
    }
  };
}

function resumeTurnLoop(battle) {
  const add = battle.add;
  let preamble = 0;
  battle.add = function (kind) {
    if (kind !== ['', 't:'][preamble++]) throw unrestorable;
    if (preamble === 2) this.add = add;
  };
  try {
    battle.turnLoop();
  } finally {
    battle.add = add;
  }
  // Only choice commits enter an action checkpoint after turn zero.
  if (battle.log.length - battle.sentLogPos > 500) battle.sendUpdates();
}

function searchStateOf(battle) {
  if (!battle.sides.every(Boolean) || battle.eventDepth) return null;
  const state = battle.toJSON();
  delete state.prng;
  const { id, customRules } = battle.format;
  state.formatid = customRules?.length ? `${id}@@@${customRules.join(',')}` : id;
  const { onChooseTeam, checkCanLearn, ...rules } = battle.ruleTable;
  const ruleTable = {
    entries: [...battle.ruleTable],
    rules,
    onChooseTeam: onChooseTeam && [sourceHash(onChooseTeam[0]), onChooseTeam[1]],
    checkCanLearn: checkCanLearn && [sourceHash(checkCanLearn[0]), checkCanLearn[1]],
  };
  // Showdown's timestamps carry no battle state, and battleLines drops them.
  state.log = state.log.map(line => line.startsWith('|t:|') ? '|t:|' : line);
  const requests = battle.sides.map(side => side.activeRequest);
  const teams = battle.sides.map((side, i) => {
    // Keep the original roster too, including Pokémon omitted at preview.
    const entries = side.team.map(set => ({ slot: side.pokemon.findIndex(p => p.set === set), set }));
    const slots = entries.filter(({ slot }) => slot !== -1).map(({ slot }) => slot + 1);
    if (slots.length !== side.pokemon.length || new Set(slots).size !== slots.length) throw unrestorable;
    state.sides[i].team = slots.join(slots.length > 9 ? ',' : '');
    // fromJSON otherwise rebuilds requests and can mutate trapping state.
    state.sides[i].activeRequest = null;
    return entries.map(({ slot, set }) => slot === -1 ? { slot, set } : { slot });
  });
  return { state, ruleTable, requests, teams, deserialized: battle.deserialized };
}

function saveSearchState(battle) {
  try {
    const data = searchStateOf(battle);
    return data && serialize(data);
  } catch {
    return null;
  }
}

// V8 can encode equal snapshots differently, including packed and holey
// arrays with the same contents. Use their decoded values for memoization.
// Retain collection order, own properties and shared references.
function checkpointKey(bytes) {
  const seen = new Map();
  const encode = value => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') {
      if (Object.is(value, -0)) return ['number', '-0'];
      return Number.isFinite(value) ? value : ['number', String(value)];
    }
    if (value === undefined) return ['undefined'];
    if (typeof value === 'bigint') return ['bigint', String(value)];
    if (seen.has(value)) return ['ref', seen.get(value)];
    seen.set(value, seen.size);
    if (value instanceof Map) return ['map', [...value].map(([key, item]) => [encode(key), encode(item)])];
    if (value instanceof Set) return ['set', [...value].map(encode)];
    if (Array.isArray(value)) return ['array', value.length, Object.entries(value).map(([key, item]) => [key, encode(item)])];
    if (Object.getPrototypeOf(value) !== Object.prototype) throw unrestorable;
    return ['object', Object.entries(value).map(([key, item]) => [key, encode(item)])];
  };
  try {
    return JSON.stringify(encode(deserialize(bytes)));
  } catch {
    return null;
  }
}

function matchesSearchState(battle, bytes) {
  try {
    return isDeepStrictEqual(searchStateOf(battle), deserialize(bytes));
  } catch {
    return false;
  }
}

function restoreSearchState(bytes, prng) {
  let battle;
  try {
    const { state, requests, teams, deserialized } = deserialize(bytes);
    state.prng = prng.getSeed();
    battle = Battle.fromJSON(state);
    battle.restart(() => {});
    battle.deserialized = deserialized;
    for (const [i, side] of battle.sides.entries()) {
      side.activeRequest = requests[i];
      side.team = teams[i].map(({ slot, set }) => slot === -1 ? set : side.pokemon[slot].set);
    }
    // fromJSON can change constructor data in place. Compare against a
    // separate decode of the untouched snapshot, including the rule table.
    if (!matchesSearchState(battle, bytes)) throw unrestorable;
    return battle;
  } catch {
    battle?.destroy();
    throw unrestorable;
  }
}

function decisionPath(trace) {
  const path = [];
  for (let entry = trace; entry; entry = entry.previous) path.push(entry);
  return path.reverse();
}

// Equal sample values have the same continuation even before the next
// checkpoint. Fall back to the native sampler for a different implementation.
const sample = PRNG.prototype.sample;
const pureSample = sourceHash(sample) === '1d63e2ff232dee367888d70211e6cf1a09b3a99cf255da488bf450df48f2982a';
function groupSamples(prng, next, prefer) {
  if (!pureSample || prng.sample !== sample) return;
  prng.sample = function (items) {
    if (!Array.isArray(items) || items.length < 2) return sample.call(this, items);
    const unique = [];
    for (let i = 0; i < items.length; i++) {
      if (!Object.hasOwn(items, i)) return sample.call(this, items);
      if (!unique.some(value => Object.is(value, items[i]))) unique.push(items[i]);
    }
    if (unique.length === items.length) return sample.call(this, items);
    const samplePreference = prefer && sample.call(prefer, items);
    const preferred = prefer && unique.findIndex(value => Object.is(value, samplePreference));
    return unique[next(unique.length, preferred)];
  };
}

function replayDraws(prng, battle, next, prefer) {
  enumerateDraws(prng, battle, next, true, prefer);
  groupSamples(prng, next, prefer);
}

// A node tries one choice or draw in the current simulator step. The nearest
// serializable boundary is saved before that step. A draw inside runAction
// may still have locals on the JS stack, so its continuation is compared only
// once the simulator returns to a boundary, and only with the same cursor.
function snapshotSearch({
  initial, step, finish, length = Infinity, startCursor, seed, observed, channel, recordMismatch, limit,
  maxDraw = 2 ** 32, preferDraws = false, onDecision,
}) {
  const dead = new Set();
  const verified = new Set();
  const checkpointKeys = new WeakMap();
  const unknown = new Set();
  let states = 0;
  let transpositions = 0;
  let drawForks = 0;
  let choiceForks = 0;
  let restores = 0;
  let restarts = 0;
  let incomplete = 0;
  const { probes, countProbe } = searchProbes(limit, () => {
    incomplete++;
    unknown.add('probe limit');
  });
  const check = battle => checkPrefix(battle, observed, channel, recordMismatch);
  const remember = (cache, key) => {
    if (key === null) return;
    if (cache.size === 256) cache.delete(cache.values().next().value);
    cache.add(key);
  };
  // The saved raw log already fixes the position in every view.
  const keyOf = ({ steps, ...cursor }, state) => {
    let key = checkpointKeys.get(state);
    if (key === undefined) {
      key = checkpointKey(state);
      checkpointKeys.set(state, key);
    }
    return key === null ? null : JSON.stringify(cursor) + key;
  };
  const root = { cursor: { index: 0, steps: 0, inTurn: false, ...startCursor }, preferredSeed: seed, draws: [] };
  function walk(node, { witness, replay = node !== root && !node.state } = {}) {
    const keys = [];
    const origin = replay ? root : node;
    const cursor = { ...origin.cursor };
    const prefer = preferDraws ? new PRNG(origin.preferredSeed) : null;
    const decisions = witness || (replay && decisionPath(node.trace));
    let rebuilding = replay;
    let battle;
    let point;
    let drawAt = 0;
    let draws = node.draws;
    let selected = node.selected;
    let nextDecision = 0;
    let trace = node.trace;
    let arrivesFromFork = false;
    const decide = (kind, take) => {
      if (witness || rebuilding) {
        const entry = decisions[nextDecision++];
        if (entry?.kind !== kind) throw unrestorable;
        return entry.value;
      }
      const value = take();
      trace = { kind, value, previous: trace };
      return value;
    };
    try {
      if (replay) restarts++;
      try {
        battle = initial(() => {}, origin.state);
      } catch (error) {
        // Replay this branch's decisions on a fresh battle if its checkpoint
        // failed validation. The same node budget applies to its descendants.
        if (error === unrestorable && origin.state) return walk(node, { replay: true });
        throw error;
      }
      if (origin.state) {
        restores++;
        remember(verified, keyOf(cursor, origin.state));
      }
      const next = (count, preferred) => {
        if (!Number.isSafeInteger(count) || count < 1 || count > maxDraw) throw unsupported;
        if (count === 1) return 0;
        const value = decide('draw', () => {
          if (drawAt < draws.length) return draws[drawAt++];
          check(battle);
          throw new NeedDraw(count, preferred);
        });
        if (value >= count) throw unrestorable;
        return value;
      };
      replayDraws(battle.prng, battle, next, prefer);
      if (!witness) installActionCheckpoints(battle);
      const choose = options => decide('choice', () => {
        if (selected !== undefined) return selected;
        throw options(decisionPath(trace).map(entry => entry.value), countProbe);
      });
      while (cursor.index < length) {
        if (rebuilding && cursor.steps === node.cursor.steps) {
          if (nextDecision !== decisions.length || !isDeepStrictEqual(cursor, node.cursor)) throw unrestorable;
          if (node.state && !matchesSearchState(battle, node.state)) throw unrestorable;
          rebuilding = false;
        }
        if (!witness && !rebuilding) {
          const state = (point || !origin.state) ? saveSearchState(battle) : origin.state;
          if (arrivesFromFork && state) {
            const key = keyOf(cursor, state);
            // Dead-state entries from before a load are no longer proofs.
            if (!simulatorLoadCount() && dead.has(key) && verified.has(key)) {
              transpositions++;
              return { keys };
            }
            states++;
            if (key !== null) keys.push(key);
          }
          point = { state, cursor: { ...cursor }, preferredSeed: prefer?.getSeed(), draws, selected, trace };
        }
        try {
          if (cursor.inTurn) resumeTurnLoop(battle);
          else if (step(battle, cursor, prefer, choose) === false) break;
          cursor.index++;
          cursor.inTurn = false;
        } catch (error) {
          if (error !== afterAction) throw error;
          cursor.inTurn = true;
        }
        cursor.steps++;
        if (!witness) check(battle);
        if (rebuilding) continue;
        arrivesFromFork = draws.length > 0 || selected !== undefined;
        draws = [];
        drawAt = 0;
        selected = undefined;
      }
      const matched = finish(battle);
      if (rebuilding || (witness && (!matched || nextDecision !== witness.length))) throw unrestorable;
      return { matched, trace, keys };
    } catch (error) {
      if (witness) throw unrestorable;
      if (rebuilding && error === diverged) return { keys, reason: unknownState };
      if (error === diverged) return { keys };
      if (error instanceof NeedChoice || error instanceof NeedDraw) {
        if (!point) return { keys, reason: unknownState };
        return { point, fork: error, keys };
      }
      if (error instanceof AmbiguousChoices) {
        try {
          check(battle);
        } catch (mismatch) {
          if (mismatch !== diverged) throw mismatch;
          return rebuilding ? { keys, reason: unknownState } : { keys };
        }
        return { keys, reason: error.message };
      }
      if (error === unsupported) return { keys, reason: 'unsupported draw' };
      if (error === unknownChoice) return { keys, reason: unknownChoice };
      if (error === unrestorable) return { keys, reason: unknownState };
      throw error;
    } finally {
      battle?.destroy();
    }
  }

  const search = depthFirst(root, limit, node => {
    // Building the choice iterator can itself spend a preview probe.
    const started = incomplete;
    const { matched, trace, fork, point, keys, reason } = walk(node);
    if (matched) {
      // Check the concrete witness on a fresh simulator without checkpointing.
      const loaded = simulatorLoadCount();
      try {
        walk(root, { witness: decisionPath(trace) });
        if (loaded === simulatorLoadCount()) return { matched: true };
        incomplete++;
        unknown.add('late load');
      } catch (error) {
        if (error !== unrestorable) throw error;
        incomplete++;
        unknown.add(unknownState);
      }
    } else if (fork) {
      const draw = fork instanceof NeedDraw;
      if (draw) drawForks++;
      else choiceForks++;
      return {
        fork,
        branch: value => draw ? { ...point, draws: [...point.draws, value] } : { ...point, selected: value },
        exhausted() {
          if (started === incomplete && !simulatorLoadCount()) for (const key of keys) remember(dead, key);
        },
      };
    } else if (reason) {
      incomplete++;
      unknown.add(reason);
    } else if (started === incomplete && !simulatorLoadCount()) {
      for (const key of keys) remember(dead, key);
    }
    return {};
  }, onDecision);
  return { ...search, states, transpositions, drawForks, choiceForks, restores, restarts, ...probes, reasons: [...unknown] };
}

function verifySearch(label, result, old, verdict) {
  if (old[verdict] === result[verdict]) return;
  const reasons = old.reasons || (old.reason ? [old.reason] : []);
  const budgetOnly = reasons.length > 0 && reasons.every(reason => reason === 'node limit' || reason === 'draw limit');
  if (old[verdict] === 'unresolved' && (result[verdict] !== 'excluded' || budgetOnly)) return;
  throw new Error(`${label}: legacy search found ${old[verdict]} (${reasons.join(', ')}), snapshot search found ${result[verdict]} (${result.reasons || result.reason || ''})`);
}

function checkSearchParity(label, result, reference, verdict) {
  let old;
  try {
    old = withSimulatorDiagnostic(reference);
  } catch (error) {
    if (!(error instanceof DiagnosticModuleLoad)) throw error;
    return { status: 'incomplete', reason: error.message };
  }
  verifySearch(label, result, old, verdict);
}

export function summarizeParityVerification(checks) {
  const incomplete = checks.filter(check => check?.status === 'incomplete');
  if (incomplete.length) return {
    status: 'incomplete', incomplete: incomplete.reduce((sum, check) => sum + (check.incomplete ?? 1), 0),
    reasons: [...new Set(incomplete.flatMap(check => check.reasons ?? [check.reason]))],
  };
}

const searchWorkFields = ['states', 'transpositions', 'drawForks', 'choiceForks', 'restores', 'restarts', 'previewProbes', 'choiceProbes'];

function currentOracleVerdict(result, field = 'oracle') {
  if (!simulatorLoadCount() || result[field] === 'witness' || result[field] === 'matched') return result;
  const { divergence, ...work } = result;
  const reasons = result.reasons ?? (result.reason ? [result.reason] : []);
  return { ...work, [field]: 'unresolved', reasons: [...new Set(['late load', ...reasons])],
    ...(field === 'oracle' ? { reason: 'late load' } : {}) };
}

/** Search a recorded game's choice windows, branching on Showdown requests and dice. */
export function replayOracle(inputLog, packedTeams, observed, channel, nodeLimit = 512) {
  const initial = startSimulatorAudit();
  const limit = choiceVerificationLimit();
  const audits = limit === null ? null : [];
  const program = replaySearchPlan(inputLog, packedTeams);
  const preview = initial.previewMode === 'reviewed';
  const result = currentOracleVerdict(runReplayOracle(program, observed, channel, nodeLimit, preview, audits), 'verdict');
  const late = simulatorLoadCount();
  const identity = late ? { ...simulatorAuditIdentity(), previewMode: 'full-after-late-load' } : initial;
  if (!late && process.env.ENCOREABLE_VERIFY_ORACLE === '1') {
    // Compare the published verdict once, with the original budget and without
    // letting modules loaded for parity change the search identity.
    const parityVerification = program.reason
      ? { status: 'incomplete', reason: program.reason }
      : checkSearchParity('recorded replay', result, () => replayLegacy(program, observed, channel, nodeLimit, { parity: true }), 'verdict');
    if (parityVerification) result.parityVerification = parityVerification;
  }
  const report = { ...result, ...identity, ...simulatorLoadReport() };
  if (!audits || late) return report;

  // Defer diagnostics until the search has fixed the verdict and identity,
  // and stop a diagnostic-only module load from changing the next search.
  const requests = withSimulatorDiagnostic(() => audits.map(({ info, preferred, fork, sides }, i) => {
    let trial;
    try {
      trial = fork();
      sides = verifyChoiceWindow(trial, preferred, { fork, limit, channel, preview });
    } catch (error) {
      const reason = `choice verification request failed: ${error instanceof Error ? error.message : String(error)}`;
      sides = sides.map(side => ({ side, status: 'unverified', trials: 0, reason }));
    } finally {
      trial?.destroy();
    }
    return { ...info, request: i + 1, previewMode: preview ? 'reviewed' : 'full', sides };
  }));
  const reasons = result.verdict === 'unresolved' ? result.reasons : [];
  return {
    ...report,
    choiceVerification: summarizeChoiceVerification([{ version: CHOICE_VERIFICATION_VERSION, requests, reasons }]),
  };
}

function runReplayOracle({ start, commands, plan, reason }, observed, channel, nodeLimit, preview, audits, onDecision) {
  if (reason) return { verdict: 'unresolved', runs: 0, reasons: [reason] };
  const verify = !audits ? null : (battle, preferred, fork) => {
    audits.push({ info: choiceRequest(battle, channel), preferred, fork, sides: battle.sides.map(side => side.id) });
  };
  const legacy = options => replayLegacy({ start, plan }, observed, channel, nodeLimit, { preview, onDecision, ...options });
  if (hasReferenceText(start) || commands.some(({ player }) =>
    player && (hasReferenceText(player) || hasReferenceText(Teams.unpack(player.team))))) return legacy({ verify });
  let divergence;
  const recordMismatch = (index, actual) => {
    if (!divergence || index > divergence.index) divergence = { index, expected: observed[index] ?? null, actual: actual ?? null };
  };
  const { matched, limited, reasons = [], ...work } = snapshotSearch({
    initial(setupPrng, snapshot) {
      const battle = createBattle({ start, seed: start.seed }, [], { setupPrng, snapshot });
      battle.strictChoices = false;
      checkReplayFormat(battle);
      return battle;
    },
    startCursor: { action: 0, external: 0, reseed: 0 },
    step(battle, cursor, prefer, choose) {
      const player = plan.players[cursor.index];
      if (player) {
        battle.setPlayer(player.side, player.player);
        return;
      }
      const preferred = nextChoiceWindow(battle, plan, cursor, prefer, observed, channel, recordMismatch);
      if (!preferred) return false;
      // Bind the entire decision to this request. A lone replacement can
      // advance the other side's request before Battle.choose returns.
      const choices = choose((decisions, spend) => {
        const seed = prefer.getSeed();
        const fresh = () => freshChoiceStep(start, plan, decisions, observed, channel, seed);
        const snapshot = saveSearchState(battle);
        return requestChoices(battle, observed, channel, preferred, fresh, spend, recordMismatch, snapshot, { verify, preview });
      });
      if (!applyJointChoice(battle, choices)) throw diverged;
    },
    finish: battle => !firstDivergence(observed, channelLines(battle.log, channel)),
    seed: start.seed, observed, channel, recordMismatch, limit: nodeLimit, preferDraws: true, onDecision,
  });
  if (limited && !reasons.includes('node limit')) reasons.push('node limit');
  if (matched) return { verdict: 'witness', ...work };
  if (reasons.length || !divergence) return { verdict: 'unresolved', ...work, reasons: reasons.length ? reasons : [unknownChoice] };
  return { verdict: 'excluded', ...work, divergence };
}

function classify(fixture, packedTeams, observed, prune = true, choices = null) {
  const legacy = () => classifyLegacy(fixture, packedTeams, observed, prune, choices);
  if (!prune) return legacy();
  const legacyOnly = fixtureHasReferenceText(fixture, packedTeams);
  const search = legacyOnly ? legacy : () => classifyFixture(fixture, packedTeams, observed, choices);
  let result = search();
  // Only the snapshot search checks a loose actor's offers on every branch.
  if (legacyOnly && choices?.loose?.length && result.oracle === 'excluded') {
    result = { ...result, oracle: 'unresolved', reason: 'loose selections need the snapshot search' };
  }
  const late = simulatorLoadCount();
  if (late && result.oracle === 'matched' && (legacyOnly || result.runs === 1)) {
    // A snapshot witness already replayed from the start.
    if (search().oracle !== 'matched' || simulatorLoadCount() !== late) result = { ...result, oracle: 'unresolved' };
  }
  if (!late && !legacyOnly && process.env.ENCOREABLE_VERIFY_ORACLE === '1') {
    const parityVerification = checkSearchParity(fixture.id, result, legacy, 'oracle');
    if (parityVerification) result.parityVerification = parityVerification;
  }
  return currentOracleVerdict(result);
}

function classifyFixture(fixture, packedTeams, observed, choices) {
  const { id, channel, drawLimit: limit = 512 } = fixture;
  let divergence;
  const kind = line => line?.split('|')[1];
  const recordMismatch = choices && ((index, actual) => {
    const expected = observed[index] ?? null;
    if (!divergence || index > divergence.index
      || (index === divergence.index && kind(expected) === kind(actual) && kind(expected) !== kind(divergence.actual))) {
      divergence = { index, expected, actual: actual ?? null };
    }
  });
  let result;
  try {
    const got = play(fixture, packedTeams, { observed });
    if (got?.length === observed.length && !disagrees(got, observed)) return { oracle: 'matched', runs: 1 };
  } catch (error) {
    if (error !== diverged) throw error;
  }
  if (choices?.unproved) return { oracle: 'unresolved', runs: 1, reason: choices.unproved };
  const windows = [fixture.preview || preview, ...fixture.turns];
  const { matched, limited, reasons = [], ...work } = snapshotSearch({
    initial: (setupPrng, snapshot) => createBattle(fixture, packedTeams, { setupPrng, proveChoices: !!choices, snapshot }),
    length: windows.length * 2,
    step(battle, { index }) {
      const s = index % 2;
      const window = windows[Math.floor(index / 2)];
      const choice = window[s];
      const fail = () => {
        if (choices) throw new AmbiguousChoices(`${id}: turn ${battle.turn} cannot replay ${choice}`);
        throw diverged;
      };
      if (!s) {
        if (choices && battle.turn) {
          if (battle.requestState === 'switch') visibleReplacements(battle, window, id);
          else {
            const at = Math.floor(index / 2) - 1;
            const looseSlots = new Set((choices.loose || []).filter(l => l.window === at).map(l => `${l.side}:${l.slot}`));
            checkLooseOffers(battle, visibleChoices(battle, window, id, looseSlots), choices.loose, at, id);
          }
        }
        // Check both sides against their starting requests before either
        // chooses: the last owed choice can advance the battle and replace the
        // other side's request (as in play()). A side waits exactly when its
        // choice is null, so the second choice still meets its own request.
        for (const [t, c] of window.entries()) {
          const request = battle.sides[t].activeRequest;
          if (!request || (c === null) !== !!request.wait) fail();
        }
      }
      if (choice !== null && !battle.choose(`p${s + 1}`, choice)) fail();
    },
    finish(battle) {
      const diff = firstDivergence(observed, channelLines(battle.log, channel));
      if (diff) recordMismatch?.(diff.index, diff.actual);
      return !diff;
    },
    seed: fixture.seed, observed, channel, recordMismatch, limit: limit + 1, maxDraw: limit,
  });
  work.runs++;
  if (matched) result = { oracle: 'matched', ...work };
  else if (limited || reasons.length) {
    if (limited) reasons.push('draw limit');
    result = { oracle: 'unresolved', ...work, reason: reasons.at(-1), reasons };
  }
  else result = { oracle: 'excluded', ...work, ...(choices ? { divergence } : {}) };
  return result;
}

/**
 * The real-game closed fixtures prove their choices from both players'
 * screens: the proof reads switches, Mega Evolution, doubles replacements and
 * a turn a pivot splits, and the fixtures were cut where it holds. An actor
 * shown only unable to move leaves its selection loose, on exactly the turns
 * the fixture names.
 */
export function checkCorpusChoiceProofs() {
  for (const fixture of fixtures.closedCorpus || []) {
    const packed = fixture.teams.map(team => Teams.pack(team));
    for (const channel of [1, 2]) {
      const loose = [];
      const observed = play({ ...fixture, channel }, packed, { proveChoices: true, loose });
      if (!observed?.includes(`|turn|${fixture.turnCount + 1}`)) throw new Error(`${fixture.id}: did not play its proved turns from p${channel}'s screen`);
      deepEqual(loose.map(({ turn }) => turn), fixture.looseTurns || [], `${fixture.id}: loose selections from p${channel}'s screen`);
      if (loose.some(({ recorded, alternatives }) => !alternatives.includes(recorded))) {
        throw new Error(`${fixture.id}: a loose selection's alternatives leave out the recorded one`);
      }
      if (loose.length) throws(() => play({ ...fixture, channel }, packed, { proveChoices: true }), AmbiguousChoices);
    }
  }
}

export function checkOracleCheckpointKey() {
  const key = value => checkpointKey(serialize(value));
  const packed = ['|t:|', '|gametype|doubles'];
  const holey = new Array(packed.length);
  for (const [i, line] of packed.entries()) holey[i] = line;
  const packedKey = key({ log: packed });
  notEqual(packedKey, null);
  equal(packedKey, key({ log: holey }));
  notEqual(key([undefined]), key(new Array(1)));
  notEqual(key({ hp: -0 }), key({ hp: 0 }));
  notEqual(key(new Map([['a', 1], ['b', 2]])), key(new Map([['b', 2], ['a', 1]])));
  const set = { moves: [] };
  notEqual(key([set, set]), key([set, { moves: [] }]));
}

export function checkOracleRestore() {
  const fixture = { ...fixtures.closedRestore, seed };
  const packed = fixture.teams.map(team => Teams.pack(team));
  const observed = play(fixture, packed, { proveChoices: true });
  if (!observed?.includes('|turn|2') || observed.some(line => line.startsWith('|showteam|'))) {
    throw new Error(`${fixture.id}: the fixture must show a full turn with closed sheets`);
  }
  const { side, slot, patch } = fixture.hidden;
  const candidate = packed.slice();
  candidate[side] = Teams.pack(fixture.teams[side].map((set, i) => i === slot ? { ...set, ...patch } : set));
  const result = classify(fixture, candidate, observed, true, {});
  const legacy = classifyLegacy(fixture, candidate, observed, true, {});
  verifySearch(fixture.id, result, legacy, 'oracle');
  const ambiguous = verdict => (verdict.reasons || [verdict.reason]).some(reason => reason?.includes('(RedirectTarget)'));
  if (result.oracle !== 'unresolved' || !ambiguous(result) || !ambiguous(legacy) || !result.restores || result.restarts) {
    throw new Error(`${fixture.id}: expected a guarded restore with custom rules: ${JSON.stringify(result)}`);
  }
  throws(() => verifySearch(fixture.id, { oracle: 'excluded' }, legacy, 'oracle'), /ambiguous choice \(RedirectTarget\)/);
}

function lateModuleForCheck() {
  const dir = mkdtempSync(join(tmpdir(), 'encoreable-oracle-load-'));
  const file = join(dir, 'helper.json');
  writeFileSync(file, '{}');
  return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function checkOracleNodeLimit() {
  startSimulatorAudit();
  const teams = [
    [{ species: 'Pikachu', ability: 'Static' }, { species: 'Raichu', ability: 'Static' }],
    [{ species: 'Magikarp', ability: 'Swift Swim' }, { species: 'Eevee', ability: 'Run Away' }],
  ].map(team => Teams.pack(team.map(set => ({ ...set, gender: 'M', moves: ['Splash'] }))));
  const fixture = {
    formatid: 'gen9championsvgc2026regmd', seed, channel: 0,
    preview: ['team 12', 'team 12'], turns: [['move 1, move 1', 'move 1, move 1']],
  };
  const observed = play(fixture, teams);
  const input = fixtureInputLog(fixture, teams);
  const program = replaySearchPlan(input, teams);
  const legacy = replayLegacy(program, observed, 0, 3, { parity: true });
  if (legacy.verdict !== 'witness' || legacy.runs !== 3) {
    throw new Error(`expected the legacy witness at the third node: ${JSON.stringify(legacy)}`);
  }
  const result = replayOracle(input, teams, observed, 0, legacy.runs);
  if (result.verdict !== 'witness' || result.runs !== legacy.runs || result.choiceProbes !== 2) {
    throw new Error(`expected the snapshot witness at the same cutoff: ${JSON.stringify(result)}`);
  }
  const short = replayOracle(input, teams, observed, 0, legacy.runs - 1);
  if (short.verdict !== 'unresolved' || !short.reasons.includes('node limit')) {
    throw new Error(`expected an unresolved verdict one node short: ${JSON.stringify(short)}`);
  }
  const probeLimit = 5;
  const incompletePreview = snapshotSearch({
    initial: (setupPrng, snapshot) => createBattle(fixture, teams, { setupPrng, snapshot }),
    observed,
    channel: 0,
    limit: probeLimit,
    step(battle, cursor, prefer, choosePair) {
      if (!cursor.index) {
        battle.random(3);
        return;
      }
      choosePair((_, spend) => {
        // The first branch restores this checkpoint without disproving it.
        // Later branches reach the same state after the preview allowance ends.
        for (let i = 0; i < probeLimit; i++) {
          if (!spend('previewProbes')) return new NeedChoice([][Symbol.iterator]());
        }
        return new NeedChoice([fixture.preview][Symbol.iterator]());
      });
      throw unsupported;
    },
  });
  if (!incompletePreview.reasons.includes('probe limit') || incompletePreview.choiceForks !== 3 || incompletePreview.transpositions) {
    throw new Error(`an incomplete preview must not enter the dead-state cache: ${JSON.stringify(incompletePreview)}`);
  }
  const modules = { loads: 0 };
  const reopened = depthFirst('draw', 5, stage => {
    if (stage === 'draw') return { fork: new NeedDraw(2), branch: value => value ? 'load' : 'preview' };
    if (stage === 'preview') return {
      fork: new NeedChoice(['screened'].values(), () => ['restored'].values()),
      branch: choice => choice,
    };
    if (stage === 'load') modules.loads++;
    return { matched: stage === 'restored' };
  }, undefined, () => modules.loads);
  if (!reopened.matched || reopened.runs !== 5) throw new Error('an exhausted preview fork must resume within the same search');
  modules.loads = 0;
  const loadWhileAdvancing = depthFirst('preview', 512, stage => {
    if (stage === 'preview') return {
      fork: new NeedChoice((function* () {
        modules.loads++;
        yield 0;
      })(), () => [0, 'witness'].values()),
      branch: choice => choice,
    };
    if (stage === 'witness') return { matched: true };
    // The first pair takes 510 nodes to reject. Walking it before reopening
    // the preview would visit it again and miss the second pair at node 512.
    if (stage === 509) return {};
    return { fork: new NeedDraw(1), branch: () => stage + 1 };
  }, undefined, () => modules.loads);
  if (!loadWhileAdvancing.matched || loadWhileAdvancing.runs !== 512) {
    throw new Error(`expected the next preview pair to witness at node 512: ${JSON.stringify(loadWhileAdvancing)}`);
  }
  const { file: lazyFile, cleanup } = lateModuleForCheck();
  const replayWithInjection = (inputLog, lines, limit) => withInjectedSimulatorLoad(lazyFile,
    () => replayOracle(inputLog, teams, lines, 0, limit));
  const chooseBattle = Battle.prototype.choose;
  const choose = Side.prototype.choose;
  const verify = process.env.ENCOREABLE_VERIFY_ORACLE;
  try {
    process.env.ENCOREABLE_VERIFY_ORACLE = '1';
    const previewOnly = { ...fixture, turns: [] };
    const previewObserved = play(previewOnly, teams);
    const previewInput = fixtureInputLog({ ...previewOnly, preview: [null, null] }, teams);
    Battle.prototype.choose = function (side, choice) {
      if (side === 'p1' && this.requestState === 'teampreview') {
        // The size probes see the normal compound. Once a generated single
        // order loads the module, only a previously screened compound works.
        if (choice.startsWith('team [')) {
          require(lazyFile);
          return false;
        }
        if (choice === ' team, team' && require.cache[lazyFile]) choice = 'team 12';
      }
      return chooseBattle.call(this, side, choice);
    };
    const resumed = replayWithInjection(previewInput, previewObserved, 64);
    if (resumed.previewMode !== 'full-after-late-load' || resumed.verdict !== 'witness'
      || resumed.runs !== 2 || resumed.choiceForks !== 1 || resumed.lateLoads !== 1
      || resumed.parityVerification) {
      throw new Error(`expected the omitted preview pair without restarting: ${JSON.stringify(resumed)}`);
    }
    Battle.prototype.choose = chooseBattle;
    delete require.cache[lazyFile];

    let previewDraws = 0;
    Side.prototype.choose = function (choice) {
      if (choice === 'team 12' && this.id === 'p1') {
        // The snapshot search installs its own loop. Load when descending into
        // the pair, leaving preview probe advancement to the separate regression.
        if (Object.hasOwn(this.battle, 'turnLoop')) require(lazyFile);
        for (let i = 0; i < previewDraws; i++) this.battle.random(2);
      }
      return choose.call(this, choice);
    };
    const exhausted = replayWithInjection(input, observed, 2);
    if (exhausted.previewMode !== 'full-after-late-load' || exhausted.verdict !== 'unresolved'
      || !exhausted.reasons.includes('node limit') || exhausted.parityVerification) {
      throw new Error(`expected an unresolved verdict at the original two-node limit: ${JSON.stringify(exhausted)}`);
    }
    delete require.cache[lazyFile];
    for (const limit of [4, 512]) {
      previewDraws = limit === 512 ? 509 : 0;
      const late = replayWithInjection(input, observed, limit);
      const reference = replayLegacy(program, observed, 0, limit, { parity: true });
      if (late.previewMode !== 'full-after-late-load' || late.verdict !== 'witness'
        || reference.verdict !== 'witness' || late.runs !== 3 + previewDraws || late.lateLoads !== 1
        || late.parityVerification) {
        throw new Error(`expected both witnesses after a late load at limit ${limit}: ${JSON.stringify({ late, reference })}`);
      }
      delete require.cache[lazyFile];
    }
  } finally {
    Battle.prototype.choose = chooseBattle;
    Side.prototype.choose = choose;
    delete require.cache[lazyFile];
    cleanup();
    if (verify === undefined) delete process.env.ENCOREABLE_VERIFY_ORACLE;
    else process.env.ENCOREABLE_VERIFY_ORACLE = verify;
  }
}

export function checkOracleLateLoadRejection() {
  const teams = [['Pikachu', 'Raichu'], ['Magikarp', 'Eevee']].map(roster => Teams.pack(roster.map(species => ({
    species, gender: 'M', ability: 'Run Away', moves: ['Splash'],
  }))));
  const fixture = {
    formatid: 'gen9championsvgc2026regmd', seed, channel: 0,
    preview: ['team 12', 'team 12'], turns: [],
  };
  const observed = play(fixture, teams);
  const input = fixtureInputLog(fixture, teams);
  const { choose } = Battle.prototype;
  const { file: lazyFile, cleanup } = lateModuleForCheck();
  const replayWithInjection = limit => withInjectedSimulatorLoad(lazyFile, () => replayOracle(input, teams, observed, 0, limit));
  const loadHelper = () => require.cache[require.resolve('pokemon-showdown')].require(lazyFile);
  const parity = process.env.ENCOREABLE_VERIFY_ORACLE;
  const initial = simulatorAuditIdentity();
  try {
    process.env.ENCOREABLE_VERIFY_ORACLE = '0';
    let allowWitness = true;
    Battle.prototype.choose = function (side, choice) {
      if (this.requestState === 'teampreview') {
        // The recorded pair fails before the size probe loads the module.
        // The lead from every other spelling disagrees with the observation.
        if (side === 'p1' && choice === 'team') loadHelper();
        if (choice !== 'team 12') choice = 'team 21';
        else if (side === 'p1' && (!allowWitness || !require.cache[lazyFile])) return false;
      }
      return choose.call(this, side, choice);
    };
    const result = replayWithInjection(512);
    if (result.previewMode !== 'full-after-late-load' || result.verdict !== 'witness' || result.lateLoads !== 1
      || !result.simulatorFingerprint || result.simulatorFingerprint === initial.simulatorFingerprint) {
      throw new Error(`expected the previously rejected preview to witness after loading an external helper: ${JSON.stringify(result)}`);
    }
    delete require.cache[lazyFile];
    const short = replayWithInjection(1);
    if (short.verdict !== 'unresolved' || !short.reasons.includes('late load')) {
      throw new Error(`expected a late-load reason when rechecking exceeds the allowance: ${JSON.stringify(short)}`);
    }
    delete require.cache[lazyFile];
    allowWitness = false;
    const exhausted = replayWithInjection(512);
    if (exhausted.verdict !== 'unresolved' || !isDeepStrictEqual(exhausted.reasons, ['late load'])) {
      throw new Error(`exhausting the reopened preview cannot certify all earlier rejections: ${JSON.stringify(exhausted)}`);
    }
  } finally {
    Battle.prototype.choose = choose;
    delete require.cache[lazyFile];
    cleanup();
    if (parity === undefined) delete process.env.ENCOREABLE_VERIFY_ORACLE;
    else process.env.ENCOREABLE_VERIFY_ORACLE = parity;
  }
}

export function checkOracleChoiceOrder() {
  const teams = [
    [
      { species: 'Pikachu', ability: 'Static' }, { species: 'Raichu', ability: 'Static' },
      { species: 'Caterpie', ability: 'Shield Dust' }, { species: 'Metapod', ability: 'Shed Skin' },
    ],
    [
      { species: 'Magikarp', ability: 'Swift Swim' }, { species: 'Eevee', ability: 'Run Away' },
      { species: 'Weedle', ability: 'Shield Dust' }, { species: 'Kakuna', ability: 'Shed Skin' },
    ],
  ].map(team => Teams.pack(team.map(set => ({
    ...set, gender: 'M', moves: ['Splash', 'Harden', 'Growth', 'Agility'],
  }))));
  const moveCase = {
    id: 'alternate-move-pair',
    formatid: 'gen9championsvgc2026regmd', seed, channel: 0,
    preview: ['team 1234', 'team 1234'], turns: [['move 1, move 1', 'move 4, move 4']], packed: teams,
  };
  const previewCase = {
    ...moveCase, id: 'alternate-preview-leads', preview: ['team 1324', 'team 1324'],
    turns: [['move 1, move 1', 'move 1, move 1']],
    packed: [
      ['Pikachu', 'Raichu', 'Raichu', 'Torkoal', 'Slowbro', 'Raichu'],
      ['Magikarp', 'Eevee', 'Eevee', 'Weedle', 'Kakuna', 'Eevee'],
    ].map(roster => Teams.pack(roster.map((species, i) => ({
      species, gender: 'M', evs: { spe: i }, ability: i === 2 ? 'Pressure' : 'Run Away', moves: ['Splash'],
    })))),
  };
  const guessedSwitch = { ...moveCase, id: 'guessed-voluntary-switch', turns: [['switch 3, move 1', 'move 1, move 1']] };
  const alternatives = new Map([
    [moveCase.id, { ...moveCase, turns: [['move 1, move 1', 'move 1, move 1']] }],
    [previewCase.id, { ...previewCase, preview: ['team 1623', 'team 1623'] }],
  ]);
  const limit = 512;
  if (simulatorAuditIdentity().previewMode !== 'reviewed') throw new Error('choice-order fixtures need reviewed preview screening');
  const covered = new Set();
  const requiredKinds = ['teampreview', 'move', 'switch', 'wait', 'guessed spectator move', 'voluntary switch'];
  const allCovered = () => requiredKinds.every(kind => covered.has(kind));
  const ordered = [moveCase, previewCase, guessedSwitch, fixtures.closedRestore, ...fixtures, ...fixtures.audit, ...fixtures.closed];
  for (const fixture of ordered) {
    if (!alternatives.has(fixture.id) && fixture !== guessedSwitch && fixture !== fixtures.closedRestore && allCovered()) break;
    const battle = { formatid: defaultFormat, seed, channel: 0, ...fixture };
    const { id, channel } = battle;
    const packed = battle.packed ?? battle.teams.map(team => Teams.pack(team));
    const observed = play(battle, packed);
    if (!observed) throw new Error(`${id}: cannot replay the choice-order fixture`);
    const recorded = alternatives.get(id) ?? battle;
    let request = 0;
    play(battle, packed, {
      checkChoices(state, choices) {
        const recordedChoice = [recorded.preview || preview, ...recorded.turns][request++] ?? choices;
        const preferred = id === guessedSwitch.id ? [null, null] : recordedChoice;
        const saved = saveSearchState(state);
        const fork = () => restoreSearchState(saved, state.prng);
        covered.add(state.requestState);
        if (state.requestState === 'switch' && state.sides.some(side => side.activeRequest.wait)) covered.add('wait');
        if (channel === 0 && state.requestState === 'move' && preferred.every(choice => choice === null)) covered.add('guessed spectator move');
        if (state.requestState === 'move' && choices.some(choice => choice?.includes('switch '))) covered.add('voluntary switch');
        const ids = [];
        for (const pair of choicePairs(state, channel, observed, { preferred, preview: true, fork })) {
          ids.push(JSON.stringify(pair));
          if (ids.length === limit) break;
        }
        const remaining = new Set(ids);
        let next = 0;
        let tried = 0;
        if (remaining.size !== ids.length) throw new Error(`${id}: duplicate choice pair in the screened order`);
        if (!remaining.size) return;
        for (const pair of choicePairs(state, channel, observed, { preferred, screen: false })) {
          if (++tried > 200_000) throw new Error(`${id} request ${request}: screened pairs exceed the fixture's replay prefix`);
          const key = JSON.stringify(pair);
          if (!remaining.delete(key)) continue;
          if (key !== ids[next++]) throw new Error(`${id} request ${request}: preview or move screening reordered ${key}`);
          if (!remaining.size) break;
        }
        if (remaining.size) throw new Error(`${id} request ${request}: choice pairs absent from the replay order`);
      },
    });
    if (!alternatives.has(id)) continue;
    const input = fixtureInputLog(recorded, packed);
    const program = replaySearchPlan(input, packed);
    const legacy = replayLegacy(program, observed, channel, limit, { parity: true });
    if (legacy.verdict !== 'witness' || legacy.drawForks) {
      throw new Error(`${id}: expected the legacy witness without draws: ${JSON.stringify(legacy)}`);
    }
    const result = replayOracle(input, packed, observed, channel, limit);
    if (result.verdict !== 'witness') {
      throw new Error(`${id}: expected the snapshot witness: ${JSON.stringify(result)}`);
    }
  }
  if (['teampreview', 'move', 'switch', 'wait', 'guessed spectator move', 'voluntary switch'].some(kind => !covered.has(kind))) {
    throw new Error(`missing request coverage in the choice-order fixtures: ${[...covered].join(', ')}`);
  }
}

export function checkOracleDecisionOrder() {
  const teams = [
    [{ species: 'Pikachu', ability: 'Static' }, { species: 'Raichu', ability: 'Static' }],
    [{ species: 'Magikarp', ability: 'Swift Swim' }, { species: 'Eevee', ability: 'Run Away' }],
  ].map((team, side) => Teams.pack(team.map((set, slot) => ({
    ...set, gender: 'M', moves: side === 1 && slot === 1 ? ['Agility', 'Splash'] : ['Splash'],
  }))));
  const turn = ['move 1, move 1', 'move 1, move 1'];
  const fixture = {
    formatid: 'gen9championsvgc2026regmd', seed, channel: 0,
    preview: ['team 12', 'team 12'], turns: [turn],
  };
  const recorded = { ...fixture, turns: [[turn[0], 'move 1, move 2']] };
  const limit = 64;
  const preferred = new PRNG(seed).random(1024);
  const { setPlayer } = Battle.prototype;
  const { choose } = Side.prototype;
  try {
    // Keep an earlier dice fork open and make both legal move pairs sample
    // before commit. Screening cannot reject the wrong pair in advance.
    Battle.prototype.setPlayer = function (side, options) {
      if (side === 'p1' && !this.p1) this.testChoiceDraw = this.random(1024);
      return setPlayer.call(this, side, options);
    };
    Side.prototype.choose = function (input) {
      const accepted = choose.call(this, input);
      if (accepted && this.id === 'p2' && this.requestState === 'move') {
        this.battle.sample([0, 1, 1]);
        return this.battle.testChoiceDraw === preferred;
      }
      return accepted;
    };
    const observed = play(fixture, teams);
    const input = fixtureInputLog(recorded, teams);
    const program = replaySearchPlan(input, teams);
    const legacyTrace = [];
    const legacy = replayLegacy(program, observed, 0, limit, {
      parity: true,
      onDecision: decision => legacyTrace.push(decision),
    });
    if (legacy.verdict !== 'witness') {
      throw new Error(`expected the legacy witness after the preferred draw: ${JSON.stringify(legacy)}`);
    }
    const snapshotTrace = [];
    const result = runReplayOracle(program, observed, 0, limit, true, null, decision => snapshotTrace.push(decision));
    if (result.verdict !== 'witness') {
      throw new Error(`expected the snapshot to try the second pair before sibling dice: ${JSON.stringify(result)}`);
    }
    const pathKeys = decisions => {
      const path = [];
      return decisions.map(({ depth, kind, value }) => {
        path.length = depth - 1;
        path.push([kind, value]);
        return JSON.stringify(path);
      });
    };
    const actual = pathKeys(snapshotTrace);
    const chosen = new Set(actual);
    const reference = pathKeys(legacyTrace).filter(key => chosen.has(key));
    if (!isDeepStrictEqual(actual, reference)) throw new Error('choice and draw decisions left replay order');
    const shape = snapshotTrace.map(({ depth, kind }) => [depth, kind]);
    const expected = [[1, 'draw'], [2, 'choice'], [3, 'choice'], [4, 'draw'], [4, 'draw'], [3, 'choice'], [4, 'draw']];
    if (snapshotTrace[0]?.value !== preferred || !isDeepStrictEqual(shape, expected)) {
      throw new Error(`expected both move pairs under the preferred earlier draw: ${JSON.stringify(snapshotTrace)}`);
    }
  } finally {
    Battle.prototype.setPlayer = setPlayer;
    Side.prototype.choose = choose;
  }
}

export function checkOracleReferenceText() {
  const fixture = { ...fixtures.closedRestore, seed, names: ['[Battle]', 'Player 2'] };
  const packed = fixture.teams.map(team => Teams.pack(team));
  const previewOnly = { ...fixture, turns: [] };
  const verified = verifyFixtureChoices(previewOnly, packed, play(previewOnly, packed), 64);
  if (verified.requests.length !== 1 || verified.requests[0].sides.some(side => side.reason !== 'unrestorable choice request')) {
    throw new Error(`reference-shaped name: expected the verifier to decline snapshot restores: ${JSON.stringify(verified)}`);
  }
  const battle = createBattle(fixture, packed);
  try {
    const choice = fixture.preview[0];
    const inputLog = [...battle.inputLog, `>p1 ${choice}`, '>forcewin p1'];
    if (!battle.p1.activeRequest?.teamPreview || !battle.choose('p1', choice) || !battle.win('p1')) {
      throw new Error('reference-shaped name: expected a forfeit during team preview');
    }
    const observed = channelLines(battle.log, fixture.channel);
    const result = replayOracle(inputLog, packed, observed, fixture.channel, 512);
    if (observed.at(-1) !== '|win|[Battle]' || result.verdict !== 'witness') {
      throw new Error(`reference-shaped name: expected a witness for |win|[Battle]: ${JSON.stringify(result)}`);
    }
  } finally {
    battle.destroy();
  }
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

export function checkPartnerSlice(base, axes, changes, evaluate) {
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

function fieldedInLog(observed, side, set) {
  return observed.some(line => {
    const [, kind, who] = line.split('|');
    return (kind === 'switch' || kind === 'drag') && who?.slice(0, 2) === side && who.slice(5) === (set.name || set.species);
  });
}

const itemNames = dex => ['', ...dex.items.all().filter(item => item.exists).map(item => item.name)];

// The single changes on either side of an item swap can both fail Item
// Clause. Build both patches before validating. Use the Dex and the usage
// cut independently of what inference kept, so a dropped witness is visible.
function* itemPairs(validator, team, side, observed, usage, read) {
  const { dex } = validator;
  const items = itemNames(dex);
  const slots = [];
  // Two item edits cannot repair an ineligible ability or a third item.
  const required = new Set();
  for (const [i, set] of team.entries()) {
    if (!withinUsageCut(usage, dex, read[i], 'ability', set.ability)) return;
    if (!withinUsageCut(usage, dex, read[i], 'item', set.item)) required.add(side + ':' + i);
    if (read[i].boxes?.item !== 'assumed' || !fieldedInLog(observed, side, set)) continue;
    const values = items.filter(item => toID(item) !== toID(set.item)
      && withinUsageCut(usage, dex, read[i], 'item', item)
      && !validator.checkItem(set, dex.items.get(item), {}));
    if (values.length) slots.push({ pid: side + ':' + i, held: toID(set.item), values });
  }
  // Alternate between slot pairs. Try direct swaps first, then rotate the
  // shorter list once per pass over the longer one to cover the full product.
  function* combinations(a, b) {
    for (const pid of required) if (a.pid !== pid && b.pid !== pid) return;
    if (a.values.length < b.values.length) [a, b] = [b, a];
    const first = (slot, id) => [...slot.values].sort((x, y) => Number(toID(y) === id) - Number(toID(x) === id));
    const xs = first(a, b.held), ys = first(b, a.held);
    for (let offset = 0; offset < ys.length; offset++) {
      for (const [k, item] of xs.entries()) {
        yield { field: 'item-pair', patch: { [a.pid]: { item }, [b.pid]: { item: ys[(k + offset) % ys.length] } } };
      }
    }
  }
  const pairs = slots.flatMap((a, i) => slots.slice(i + 1).map(b => combinations(a, b)));
  while (pairs.length) {
    const pair = pairs.shift();
    const next = pair.next();
    if (next.done) continue;
    yield next.value;
    pairs.push(pair);
  }
}

// A legal witness unreachable by either single edit, and a second legal
// pair that Showdown rules out even under alternate dice.
export function checkClosedItemPairs() {
  const fixture = fixtures.closed.find(f => f.id === 'closed-incut-equipment-refutation');
  const battle = { seed, ...fixture, channel: 2 };
  const validator = TeamValidator.get(battle.formatid);
  const packed = battle.teams.map(team => Teams.pack(team));
  const observed = play(battle, packed, { proveChoices: true });
  const read = setsFromLog(observed, 'p1', battle.formatid, { standIn: true, channel: 2 }).sets;
  const usage = closedUsageFor(battle.formatid, '2026-12-07');
  const team = battle.teams[0];
  // Filtering must preserve the order of the single edits, including
  // both fielded slots, so a limit takes the same prefix each run.
  const singles = field => [...closedCandidates(Dex.forFormat(battle.formatid), team, 'p1', observed, new Map(), usage, read, field)];
  const all = singles();
  const natures = singles('nature');
  deepEqual(natures, all.filter(c => c.field === 'nature'));
  deepEqual([...new Set(natures.map(c => c.pid))], ['p1:0', 'p1:1']);
  const pairs = () => itemPairs(validator, team, 'p1', observed, usage, read);
  const swap = pairs().next().value.patch;
  deepEqual(swap, { 'p1:0': { item: team[1].item }, 'p1:1': { item: team[0].item } });
  for (const i of [0, 1]) {
    const single = copyClosedTeam(team);
    single[i].item = team[1 - i].item;
    equal(Boolean(validator.validateTeam(single)), true);
  }
  const seen = new Set();
  for (const { patch } of pairs()) {
    const items = [patch['p1:0'].item, patch['p1:1'].item];
    const key = JSON.stringify(items);
    equal(seen.has(key), false);
    seen.add(key);
    if (items[0] !== team[1].item || ![team[0].item, 'Mirror Herb'].includes(items[1])) continue;
    const edited = copyClosedTeam(team);
    for (const [i, item] of items.entries()) edited[i].item = item;
    equal(validator.validateTeam(edited), null);
    const verdict = classify(battle, [Teams.pack(edited), packed[1]], observed);
    equal(verdict.oracle, items[1] === team[0].item ? 'matched' : 'excluded');
  }
  equal(seen.has(JSON.stringify([team[1].item, 'Mirror Herb'])), true);
  read[1].boxes.item = 'read';
  equal(pairs().next().done, true);
}

// Keep one change at a time around the planted team, except that a range
// corner changes both the nature and the allocation. Include legal corners
// even if the inference's ties remove them.
function* closedCandidates(dex, team, side, observed, knowledge, usage, read, onlyField) {
  for (const [i, set] of team.entries()) {
    const pid = `${side}:${i}`;
    const ident = who => who?.slice(0, 2) === side && who.slice(5) === (set.name || set.species);
    if (!fieldedInLog(observed, side, set)) continue;
    const candidate = (field, patch) => ({ pid, field, patch });
    const species = dex.species.get(set.species);
    const equipment = {
      ability: new Set(shownAbilities(dex, species.name)),
      item: itemNames(dex),
    };
    for (const [field, values] of Object.entries(equipment)) {
      if (onlyField && onlyField !== field) continue;
      if (read[i].boxes?.[field] !== 'assumed') continue;
      for (const value of values) {
        if (toID(value) !== toID(set[field]) && withinUsageCut(usage, dex, read[i], field, value)) {
          yield candidate(field, { [field]: value });
        }
      }
    }
    if (!onlyField || onlyField === 'nature') {
      for (const nature of dex.natures.all()) {
        if (nature.exists && nature.id !== toID(set.nature)) yield candidate('nature', { nature: nature.name });
      }
    }
    if (!onlyField || onlyField === 'corner') {
      const base = new Map([[pid, fullEvs(set.evs)]]);
      for (const [nature, kn] of knowledge.get(pid)?.natures || []) {
        const ranges = rangesOf(maskKeys(kn.keys), kn.dom, kn.spent, kn.ties);
        if (STAT_IDS.some(stat => !ranges[stat])) continue;
        const axes = Object.fromEntries(STAT_IDS.map(stat => [stat, [ranges[stat].min, ranges[stat].max]]));
        for (const corner of sliceSpreads(base, { [pid]: axes })) {
          yield candidate('corner', { nature, evs: corner[pid] });
        }
      }
    }
    if (onlyField && onlyField !== 'move') continue;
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

function closedMembership(teams, unknown, read, inf, observed, joints, dex = null, usage = null) {
  const spreads = new Map();
  const missing = [];
  const classOrders = [];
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
      const eq = inf.equipment?.get(pid);
      if (eq) {
        const itemId = toID(set.item);
        const abilId = toID(set.ability);
        const checkItem = asRead.boxes?.item === 'assumed' && (!dex || !usage || withinUsageCut(usage, dex, asRead, 'item', set.item));
        const checkAbil = asRead.boxes?.ability === 'assumed' && (!dex || !usage || withinUsageCut(usage, dex, asRead, 'ability', set.ability));
        if (checkItem && !eq.items.some(x => toID(x) === itemId)) missing.push(`${pid} eq-item ${set.item || 'none'}`);
        if (checkAbil && !eq.abilities.some(x => toID(x) === abilId)) missing.push(`${pid} eq-ability ${set.ability || 'none'}`);
        if ((checkItem || checkAbil) && eq.classes?.length) {
          const cls = eq.classes.find(c => (!checkItem || c.items.some(x => toID(x) === itemId)) && (!checkAbil || c.abilities.some(x => toID(x) === abilId)));
          if (!cls) missing.push(`${pid} eq-pair ${set.item || 'none'}/${set.ability || 'none'}`);
          else {
            if (!containsSpread(cls.knowledge, evs, set.nature)) {
              missing.push(`${pid} spread under ${set.nature} (${set.item || 'none'}/${set.ability || 'none'})`);
            }
            if (cls.orders?.length) classOrders.push([pid, cls.orders]);
          }
        }
      }
      const moves = new Set(set.moves.map(move => toID(move)));
      const have = new Set([...(inf.sets?.[s][i].moves || []), ...asRead.moves].map(move => toID(move)));
      const guesses = new Set([...(asRead.boxes.standIns || []), ...(asRead.boxes.assumedMoves || [])].map(move => toID(move)));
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
  for (const [pid, orders] of classOrders) {
    if (!ordersAllow(orders, spreads, inf.knowledge)) missing.push(`${pid} eq-order`);
  }
  if (!linksAllow(joints, spreads)) missing.push('joint');
  return [...new Set(missing)];
}

export async function* closedOracleCases({ only, views, audit, itemPairLimit, onlyField, candidateLimit, drawLimit, nodeLimit }) {
  startSimulatorAudit();
  const fixtureList = [...fixtures, ...fixtures.closed, ...(fixtures.closedCorpus || []), ...(audit ? fixtures.audit : [])];
  for (const fixture of fixtureList) {
    const { id, formatid = defaultFormat, seed: fixtureSeed = seed, turns } = fixture;
    if (only && !only.has(id)) continue;
    const validator = TeamValidator.get(formatid);
    const teams = fixture.teams.map(copyClosedTeam);
    for (const team of teams) {
      const problems = validator.validateTeam(team);
      if (problems) throw new Error(`${id}: ${problems.join(', ')}`);
    }
    const moveTurns = fixture.turnCount ?? turns.filter(choices => choices.some(choice => choice?.startsWith('move '))).length;
    for (const channel of [1, 2]) {
      const view = `p${channel === 1 ? 2 : 1}@p${channel}/closed`;
      if (views && !views.has(view)) continue;
      // The fixture is a synthetic battle.
      const battle = { ...fixture, formatid, seed: fixtureSeed, channel, drawLimit: drawLimit ?? fixture.drawLimit };
      const row = await closedOracleView(battle, teams, {
        searchChoices: nodeLimit,
        battleDate: '2026-12-07', usageFormat: fixture.usageFormat, itemPairLimit, onlyField, candidateLimit,
        check(observed) {
          if (!observed?.includes(`|turn|${moveTurns + 1}`)) throw new Error(`${id}: fixture did not finish its turns`);
          for (const required of fixture.shows || []) {
            if (!observed.some(line => required.test(line))) throw new Error(`${id}: missing expected protocol ${required}`);
          }
        },
      });
      yield row;
      if (simulatorLoadCount()) return;
    }
  }
}

const copyClosedTeam = team => team.map(set => ({
  ...set, evs: fullEvs(set.evs), moves: [...set.moves], ...(set.ivs ? { ivs: { ...set.ivs } } : {}),
}));

/**
 * One closed-sheet view of a battle given as a fixture (teams, seed, preview
 * and turns of choices): the hidden side's sets are read off the log, the
 * inference runs, and the simulator tries legal alternatives with the
 * fixture's choices, changing one set or two teammates' items together. An alternative the inference keeps and a full
 * draw search excludes is a false positive; one it drops and a replay matches
 * is a soundness error.
 */
async function closedOracleView(battle, teams, { battleDate, usageFormat, check, candidateLimit = Infinity, searchChoices = 0, itemPairLimit, onlyField }) {
  const { id, formatid, channel } = battle;
  const started = Date.now();
  const dex = Dex.forFormat(formatid);
  const usage = closedUsageFor(formatid, battleDate, usageFormat);
  const validator = TeamValidator.get(formatid);
  const unknown = channel === 1 ? 1 : 0;
  const side = `p${unknown + 1}`;
  const view = `${side}@p${channel}/closed`;
  const names = battle.names || playerNames;
  const packed = teams.map(team => Teams.pack(team));
  const observed = play(battle, packed);
  check?.(observed);
  const checks = [verifyFixtureChoices(battle, packed, observed)];
  const parityChecks = [];
  if (observed.some(line => line.startsWith('|showteam|'))) throw new Error(`${id}: fixture published a team sheet`);
  const choices = { loose: [] };
  try {
    play(battle, packed, { proveChoices: true, loose: choices.loose });
  } catch (error) {
    if (!(error instanceof AmbiguousChoices)) throw error;
    choices.unproved = error.message;
  }
  const read = setsFromLog(observed, side, formatid, { standIn: true, channel }).sets;
  const base = set => dex.species.get(set?.species).baseSpecies;
  if (read.length !== teams[unknown].length || read.some((set, i) => base(set) !== base(teams[unknown][i]))) {
    throw new Error(`${id} ${view}: closed sheet does not match preview order`);
  }
  const known = [channel === 1, channel === 2];
  const sets = teams.map((team, s) => known[s] ? team : read);
  const inf = await inferSpreads({
    formatid, sets, known, playerNames: names, observed, channel, battleDate, sampleSeed: 1,
    usage: usageSpreads()?.spreads || null, ...(usageFormat ? { usageFormat } : {}),
  });
  const inferenceMs = Date.now() - started;
  const joints = indexJoints(inf.joints);
  const outsideOf = team => team.flatMap((set, i) => ['ability', 'item'].some(field => (
    !withinUsageCut(usage, dex, read[i], field, set[field])
  )) ? [`${side}:${i}`] : []);
  const result = {
    id, view, inferenceMs, complete: inf.complete, stop: inf.stop, checked: 0, runs: 0, matched: 0, rejected: 0,
    soundnessErrors: [], falsePositives: [], unresolved: [], drawLimit: battle.drawLimit ?? 512, nodeLimit: searchChoices,
    usageMonth: usage?.month ?? null, usageFormat: usage?.format ?? null, usageFormatFallback: usage?.formatFallback ?? false,
    outsideUsageCut: outsideOf(teams[unknown]), outsideUsageLosses: [],
    ...(choices.unproved ? { unproved: choices.unproved } : {}),
    ...(choices.loose.length ? { looseChoices: choices.loose.map(({ turn, side, slot, alternatives }) => (
      { turn, side, slot, alternatives: alternatives.length }
    )) } : {}),
    turns: battle.turns.length,
  };
  const seen = new Set();
  const played = [];
  const candidates = itemPairLimit
    ? itemPairs(validator, teams[unknown], side, observed, usage, read)
    : closedCandidates(dex, teams[unknown], side, observed, inf.knowledge, usage, read, onlyField);
  if (onlyField) result.onlyField = onlyField;
  if (itemPairLimit) result.itemPairLimit = itemPairLimit;
  // Keep the planted control separate from the limit. Validate and
  // deduplicate first so only distinct legal alternatives spend a probe.
  function* probes() {
    yield { field: 'truth' };
    yield* candidates;
  }
  for (const { pid, field, patch } of probes()) {
    const changed = teams.slice();
    if (field !== 'truth') {
      const patches = pid ? { [pid]: patch } : patch;
      const original = teams[unknown];
      const edited = copyClosedTeam(original.map((set, i) => ({ ...set, ...patches[side + ':' + i] })));
      if (validator.validateTeam(edited) || edited.some((set, i) => set.species !== original[i].species)) continue;
      if (itemPairLimit && outsideOf(edited).length) continue;
      changed[unknown] = edited;
    }
    const candidate = packed.slice();
    candidate[unknown] = Teams.pack(changed[unknown]);
    if (seen.has(candidate[unknown])) continue;
    if (played.length > (itemPairLimit ?? candidateLimit)) {
      result.candidateLimit = itemPairLimit ?? candidateLimit;
      break;
    }
    seen.add(candidate[unknown]);
    let verdict = classify(battle, candidate, observed, true, choices);
    if (verdict.parityVerification) parityChecks.push(verdict.parityVerification);
    if (!choices.unproved && choices.loose.length && verdict.oracle === 'excluded') {
      verdict = looseChoiceVerdict(battle, candidate, observed, choices, verdict, parityChecks);
    }
    // A changed set can invalidate even a choice proved for the planted
    // team. Retry the whole request tree, including ambiguous loose choices.
    if (searchChoices && verdict.oracle === 'unresolved' && !simulatorLoadCount()) {
      const search = replayOracle(fixtureInputLog(battle, candidate), candidate, observed, battle.channel, searchChoices);
      if (search.parityVerification) parityChecks.push(search.parityVerification);
      if (search.choiceVerification) checks.push(search.choiceVerification);
      verdict = {
        oracle: search.verdict === 'witness' ? 'matched' : search.verdict,
        runs: verdict.runs + search.runs,
        ...(search.reasons ? { reason: search.reasons.at(-1), reasons: search.reasons } : {}),
        ...(search.divergence ? { divergence: search.divergence } : {}),
      };
    }
    if (field === 'truth' && verdict.oracle !== 'matched') result.plantedRegression = true;
    const missing = closedMembership(changed, unknown, read, inf, observed, joints, dex, usage);
    const probe = { field, pid, patch, ...verdict, ...(missing.length ? { missing } : {}) };
    const outside = missing.length ? outsideOf(changed[unknown]) : [];
    played.push({ probe, outside });
  }
  for (const { probe: raw, outside } of played) {
    const probe = currentOracleVerdict(raw);
    result.checked++;
    result.runs += probe.runs;
    if (probe.oracle === 'unresolved') result.unresolved.push(probe);
    else if (probe.oracle === 'matched' && probe.missing) {
      const removed = probe.missing.some(problem => !outside.some(slot => (
        problem.startsWith(`${slot} spread under `)
        || problem.startsWith(`${slot} eq-`)
      )));
      (removed ? result.soundnessErrors : result.outsideUsageLosses).push(probe);
    } else if (probe.oracle === 'excluded' && !probe.missing) result.falsePositives.push(probe);
    else if (probe.oracle === 'matched') result.matched++;
    else result.rejected++;
  }
  return { ...result, ...simulatorLoadReport(), seconds: (Date.now() - started) / 1000,
    choiceVerification: summarizeChoiceVerification(checks), parityVerification: summarizeParityVerification(parityChecks) };
}

// A loose actor's selections were listed from the planted team's request. A
// candidate's equipment, moves or dice can offer others: such a branch proves
// nothing, so every branch that reaches the window must offer the same list.
function checkLooseOffers(battle, entries, loose, window, id) {
  for (const { window: at, side, slot, alternatives } of loose || []) {
    if (at !== window) continue;
    const entry = entries.find(e => e.side === side && e.slot === slot && e.alternatives);
    if (entry?.alternatives.join('|') !== alternatives.join('|')) {
      throw new AmbiguousChoices(`${id}: turn ${battle.turn} offers a loose actor other selections`);
    }
  }
}

// An exclusion under the recorded selections of actors whose moves never
// showed holds only if every selection their requests offered also excludes
// the candidate. A divergence before the first such turn begins is settled
// before any of them chose.
const looseChoiceLimit = 256;
function looseChoiceVerdict(battle, candidate, observed, choices, verdict, parityChecks) {
  const { loose } = choices;
  const begins = observed.indexOf(`|turn|${Math.min(...loose.map(({ turn }) => turn))}`);
  if (begins >= 0 && verdict.divergence && verdict.divergence.index < begins) return verdict;
  let combos = [[]];
  for (const { alternatives } of loose) {
    combos = combos.flatMap(combo => alternatives.map(choice => [...combo, choice]));
    if (combos.length > looseChoiceLimit) return { ...verdict, oracle: 'unresolved', reason: 'loose choice limit' };
  }
  let { runs } = verdict;
  let unresolved = null;
  for (const combo of combos) {
    if (combo.every((choice, i) => choice === loose[i].recorded)) continue;
    const turns = battle.turns.map(window => window.slice());
    for (const [i, choice] of combo.entries()) {
      const { window, side, slot } = loose[i];
      const parts = turns[window][side].split(',').map(part => part.trim());
      parts[slot] = choice;
      turns[window][side] = parts.join(', ');
    }
    const alternative = classify({ ...battle, turns }, candidate, observed, true, choices);
    if (alternative.parityVerification) parityChecks.push(alternative.parityVerification);
    runs += alternative.runs;
    if (alternative.oracle === 'matched') return { ...verdict, oracle: 'matched', runs, looseChoice: combo };
    if (alternative.oracle === 'unresolved') unresolved ??= alternative.reason || 'unresolved';
  }
  return unresolved
    ? { ...verdict, oracle: 'unresolved', runs, reason: `loose choice: ${unresolved}` }
    : { ...verdict, runs, looseChoices: combos.length };
}

/**
 * The closed oracle on real games: each game in `dirs` played again as a
 * mimic battle (its open sheets with planted spreads, its real choices), cut
 * to the longest prefix of at most `turns` turns whose choices its log proves
 * from that player's screen, and put through `closedOracleView`; a view whose
 * first turn proves nothing is skipped, unless `nodeLimit` asks for a search
 * of the choices the log allows. The cut game is a battle of its own, so what the oracle
 * proves of it holds for the inference given that much of the log.
 */
export async function* closedMimicCases({ dirs, only, views, turns = 3, candidateLimit = Infinity, nodeLimit = 0, drawLimit = 2048, itemPairLimit, onlyField }) {
  startSimulatorAudit();
  const files = dirs.flatMap(dir => readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => join(dir, f)));
  for (const file of files) {
    const id = `mimic:${basename(file, '.json')}`;
    if (only && !only.has(id)) continue;
    let setup;
    try {
      const recipe = mimicRecipe(id, loadSource(file));
      if (!recipe) throw new Error(`${id}: no open sheet for a side, or a team the format refuses`);
      setup = prepareFuzzBattle(id, await playMimic(recipe));
      if (!setup.matches) throw new Error(`${id}: the mimic choices do not replay`);
    } catch (error) {
      yield { id, error: error.stack || String(error) };
      continue;
    }
    const { original, prefixes } = setup;
    const teams = original.teams.map(copyClosedTeam);
    const packed = teams.map(team => Teams.pack(team));
    for (const channel of [1, 2]) {
      const view = `p${channel === 1 ? 2 : 1}@p${channel}/closed`;
      if (views && !views.has(view)) continue;
      // The longest cut, up to `turns`, whose choices the log proves: the
      // fixture classifier then needs no search over choices.
      let cut = Math.min(turns, prefixes.length);
      let unproved = null;
      for (; cut > 0; cut--) {
        try {
          play({ ...original, turns: prefixes.slice(0, cut).flat(), channel }, packed, { proveChoices: true, loose: [] });
          break;
        } catch (error) {
          if (!(error instanceof AmbiguousChoices)) throw error;
          unproved ??= error.message;
        }
      }
      if (!cut && !nodeLimit) {
        yield { id, view, skipped: unproved };
        continue;
      }
      const fixture = { ...original, turns: prefixes.slice(0, cut || Math.min(turns, prefixes.length)).flat(), drawLimit };
      try {
        yield await closedOracleView({ ...fixture, channel }, teams, {
          battleDate: '2026-12-07', usageFormat: id.slice('mimic:'.length).replace(/-\d+$/, ''), candidateLimit,
          searchChoices: nodeLimit, itemPairLimit, onlyField,
        });
      } catch (error) {
        yield { id, view, error: error.stack || String(error) };
      }
      if (simulatorLoadCount()) return;
    }
  }
}

export function cachedFixtureVerdict(cache, key, classifyCandidate) {
  if (!cache.has(key)) cache.set(key, classifyCandidate());
  return currentOracleVerdict(cache.get(key));
}

export function fixtureRegressions({ planted, joint, pair, projection, exclusions }) {
  return {
    plantedRegression: !planted.kept || planted.oracle !== 'matched',
    jointMatchRegression: !!joint && (!joint.kept || joint.oracle !== 'matched'),
    excludedPairRegression: !!pair && !(pair.projected && pair.ordered && pair.withoutLink && !pair.kept && pair.oracle === 'excluded'),
    projectionRegression: !!projection && (!projection.unlinked || projection.linked || projection.oracle !== 'excluded'),
    excludedSpreadRegression: exclusions.some(row => row.projected || row.oracle !== 'excluded'),
  };
}

export async function* oracleCases({ only = null, audit = false, verifyPruning = false } = {}) {
  startSimulatorAudit();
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
    const packed = teams.map(team => Teams.pack(team));
    const observed = play(battle, packed, { proveChoices });
    for (const required of fixture.shows || []) {
      if (!observed?.some(line => required.test(line))) throw new Error(`${id}: missing expected protocol ${required}`);
    }
    const moveTurns = turns.filter(choices => choices.some(choice => choice?.startsWith('move '))).length;
    if (!observed?.includes(`|turn|${moveTurns + 1}`)) throw new Error(`${id}: fixture did not finish its turns`);
    const choiceVerification = verifyFixtureChoices(battle, packed, observed);
    const base = new Map(teams.flatMap((team, s) => team.map((set, i) => [
      `p${s + 1}:${i}`, { ...fullEvs(set.evs), nature: set.nature },
    ])));
    const sets = teams.map((team, s) => known[s] ? team : team.map(set => ({ ...set, evs: fullEvs() })));
    // The fixture's spread supplies a starting guess through the same prior
    // API as the usage data. The inferred domains still begin unconstrained.
    const usage = Object.fromEntries(teams.flatMap((team, s) => known[s] ? [] : team.map(set => [
      set.species, [[set.nature, STAT_IDS.map(stat => set.evs[stat] || 0).join('/'), 1]],
    ])));
    const options = { formatid, sets, known, playerNames, observed, channel, usage };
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
      const result = cachedFixtureVerdict(cache, packed.join('\n'), () => classify(battle, packed, observed));
      if (verifyPruning && verify && !simulatorLoadCount()) {
        let reference;
        try {
          reference = withSimulatorDiagnostic(() => classify(battle, packed, observed, false));
        } catch (error) {
          if (!(error instanceof DiagnosticModuleLoad)) throw error;
          (parity.reasons ??= []).push(error.message);
          return result;
        }
        verifySearch(`${id} without draw pruning ${JSON.stringify(changes)}`, result, reference, 'oracle');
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
    // Nothing from this fixture has been published yet. Recheck even the
    // verdicts computed before a different candidate loaded the module.
    const report = played.map(candidate => currentOracleVerdict(candidate));
    projection = projection && currentOracleVerdict(projection);
    const marginals = exclusions.map(candidate => currentOracleVerdict(candidate));
    const pair = excludedPair && report.find(probe => probe.changes === excludedPair);
    const regressions = fixtureRegressions({ planted: report[0], joint: jointMatch && report[1], pair, projection, exclusions: marginals });
    yield {
      id, channel, known, inferenceCpuMs, complete: inf.complete, stop: inf.stop, work: inf.work, played: report,
      projection, exclusions: marginals, audit: simulatorLoadCount() ? null : sweep, ...(verifyPruning ? { parity } : {}),
      choiceVerification, ...simulatorLoadReport(),
      parityVerification: summarizeParityVerification([...cache.values()].map(result => result.parityVerification)),
      ...regressions, cutoffRegression,
      pokemon: inf.pokemon.filter(p => p.seen).map(({ id, species, spreads }) => ({ id, species, spreads })),
    };
    if (simulatorLoadCount()) return;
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

function fixtureHeader(fixture, packedTeams) {
  const { formatid, seed, start = { formatid, seed } } = fixture;
  return [
    `>start ${JSON.stringify(start)}`,
    ...packedTeams.map((team, i) => `>player p${i + 1} ${JSON.stringify({ name: (fixture.names || playerNames)[i], team })}`),
  ];
}

const fixtureChoiceLines = choices => choices.flatMap((choice, i) => choice === null ? [] : [`>p${i + 1} ${choice}`]);

function fixtureInputLog(fixture, packedTeams) {
  return [...fixtureHeader(fixture, packedTeams), ...[fixture.preview || preview, ...fixture.turns].flatMap(fixtureChoiceLines)];
}

function verifyFixtureChoices(fixture, packedTeams, observed, limit = choiceVerificationLimit()) {
  if (limit === null || simulatorLoadCount()) return;
  const requests = [];
  const canRestore = !fixtureHasReferenceText(fixture, packedTeams);
  const { previewMode } = simulatorAuditIdentity();
  let got;
  try {
    got = withSimulatorDiagnostic(() => play(fixture, packedTeams, {
      checkChoices(battle, preferred) {
        const saved = canRestore ? saveSearchState(battle) : null;
        const seed = battle.prng.getSeed();
        const fork = () => {
          if (!saved) return null;
          try {
            return restoreSearchState(saved, new PRNG(seed));
          } catch (error) {
            if (error !== unrestorable) throw error;
            return null;
          }
        };
        const sides = verifyChoiceWindow(battle, preferred, { fork, limit, channel: fixture.channel, preview: previewMode === 'reviewed' });
        requests.push({ ...choiceRequest(battle, fixture.channel), request: requests.length + 1, previewMode, sides });
      },
    }));
  } catch (error) {
    if (!(error instanceof DiagnosticModuleLoad)) throw error;
    return summarizeChoiceVerification([{ version: CHOICE_VERIFICATION_VERSION, requests, reasons: [error.message] }]);
  }
  if (!got || firstDivergence(observed, got)) throw new Error(`${fixture.id}: the choice verifier did not replay the recorded fixture`);
  return summarizeChoiceVerification([{ version: CHOICE_VERIFICATION_VERSION, requests }]);
}

async function probeFuzzFixture(fixture, prefixes = null) {
  const { teams, names, formatid, known, channel } = fixture;
  const packed = teams.map(team => Teams.pack(team));
  const counts = { matched: 0, rejected: 0, falsePositive: 0, soundnessFailure: 0, unresolved: 0 };
  const setupFailure = error => ({
    counts, runs: 0, findings: [], reasons: [],
    ...(error ? { error } : {}),
  });
  let observed;
  try {
    observed = play(fixture, packed);
  } catch (error) {
    return setupFailure(error.stack || String(error));
  }
  if (!observed) return setupFailure(`${fixture.id}: the recorded choices do not replay`);
  if (simulatorLoadCount()) return setupFailure();
  const base = new Map(teams.flatMap((team, s) => team.map((set, i) => [
    `p${s + 1}:${i}`, { ...fullEvs(set.evs), nature: set.nature },
  ])));
  const sets = teams.map((team, s) => known[s] ? team : team.map(set => ({ ...set, evs: fullEvs() })));
  const usage = Object.fromEntries(teams.flatMap((team, s) => known[s] ? [] : team.map(set => [
    set.species, [[set.nature, STAT_IDS.map(stat => set.evs?.[stat] || 0).join('/'), 1]],
  ])));
  const inf = await inferSpreads({ formatid, sets, known, playerNames: names, observed, channel, usage });
  if (simulatorLoadCount()) return setupFailure();
  const joints = indexJoints(inf.joints);
  const checks = [verifyFixtureChoices(fixture, packed, observed)];
  const parityChecks = [];
  const inputLog = fixtureInputLog(fixture, packed);
  const seen = new Set();
  const reasons = new Set();
  const findings = new Map();
  const searchWork = Object.fromEntries(searchWorkFields.map(field => [field, 0]));
  const rebuild = { attempts: 0, witnesses: 0 };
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
    const direct = await replayWithLoadCheck(() => play(fixture, candidateTeams), got => !fuzzDivergence(observed, got));
    const diff = fuzzDivergence(observed, direct.output);
    let result;
    if (direct.matched) {
      result = { oracle: 'matched', runs: 1 };
    } else {
      const search = replayOracle(inputLog, candidateTeams, observed, channel, fixture.drawLimit ?? 512);
      if (search.parityVerification) parityChecks.push(search.parityVerification);
      for (const field of searchWorkFields) searchWork[field] += search[field] || 0;
      if (search.choiceVerification) {
        const { version, requests, reasons } = search.choiceVerification;
        checks.push({ version, reasons, requests: requests.map(request => ({ ...request, changes })) });
      }
      result = {
        oracle: search.verdict === 'witness' ? 'matched' : search.verdict,
        runs: search.runs,
        reasons: search.reasons,
      };
      if (prefixes?.length && kept && result.oracle === 'unresolved' && !simulatorLoadCount()) {
        // A rebuild can find a witness past the oracle's cap. Its failure
        // carries no information about whether the candidate is possible.
        const built = await rebuildTeams({ formatid, packedTeams: candidateTeams, playerNames: names, observed, channel, maxTrials: 8 });
        rebuild.attempts += built.work.probes;
        if (built.report.complete && await verifyRebuiltWitness(built.inputLog, observed, channel)) {
          rebuild.witnesses++;
          result = { oracle: 'matched', runs: search.runs };
        }
      }
      if (result.oracle !== 'matched' && kept && !inf.complete) {
        result = { ...result, oracle: 'unresolved', reasons: [...(result.reasons || []), 'inference incomplete'] };
      }
    }
    runs += result.runs;
    if (result.oracle === 'unresolved') {
      counts.unresolved++;
      for (const reason of result.reasons || [result.reason]) reasons.add(reason);
    } else if (result.oracle === 'matched' ? !kept : kept) {
      const outcome = kept ? 'falsePositive' : 'soundnessFailure';
      counts[outcome]++;
      const limit = [!projected && 'range', !linked && 'link', !ordered && 'order'].filter(Boolean).join('-');
      const mechanism = kept ? diff.label : `${limit}-${diff?.label || 'matching-replay'}`;
      const signature = `${outcome} ${mechanism}`;
      if (!findings.has(signature)) findings.set(signature, { outcome, mechanism, changes, diff, projected, linked, ordered });
    } else counts[result.oracle === 'matched' ? 'matched' : 'rejected']++;
    if (simulatorLoadCount()) break;
  }
  if (!inf.complete) reasons.add('inference incomplete');
  return {
    counts, runs, searchWork, rebuild, findings: [...findings.values()], reasons: [...reasons],
    choiceVerification: summarizeChoiceVerification(checks),
    parityVerification: summarizeParityVerification(parityChecks),
  };
}

function currentFuzzReport(row) {
  if (!simulatorLoadCount()) return { ...row, ...simulatorLoadReport() };
  const { counts, findings, reasons } = row;
  return {
    ...row, ...simulatorLoadReport(), reasons: [...new Set(['late load', ...reasons])],
    counts: { ...counts, unresolved: counts.unresolved + counts.rejected + counts.falsePositive, rejected: 0, falsePositive: 0 },
    findings: findings.filter(finding => finding.outcome !== 'falsePositive'),
  };
}

function prepareFuzzBattle(id, played) {
  const playerLines = played.inputLog.filter(line => /^>player p[12] /.test(line));
  const players = playerLines.map(line => JSON.parse(line.slice(line.indexOf('{'))));
  const teams = players.map(player => Teams.unpack(player.team));
  const start = JSON.parse(played.inputLog.find(line => line.startsWith('>start ')).slice(7));
  const choicesByTurn = new Map();
  let lastRound = -1;
  for (const { turn, round, side, raw } of played.choices) {
    if (!choicesByTurn.has(turn)) choicesByTurn.set(turn, []);
    const steps = choicesByTurn.get(turn);
    const s = Number(side[1]) - 1;
    if (round !== lastRound) steps.push([null, null]);
    steps.at(-1)[s] = raw;
    lastRound = round;
  }
  const prefixes = [...choicesByTurn.values()].slice(1);
  const battle = { id, formatid: start.formatid, seed: start.seed, names: players.map(p => p.name), teams, preview: choicesByTurn.get(0)?.[0] };
  const original = { ...battle, turns: prefixes.flat() };
  const reproduced = play({ ...original, channel: 1 }, players.map(p => p.team));
  const matches = reproduced && !firstFuzzDivergence(battleLines(played.ch1, { keepPlayerMetadata: true }), reproduced);
  return { original, prefixes, matches };
}

// Retain the recorded preview and any replacement requests. Only a prefix
// ending at a whole turn is considered during reduction.
export async function fuzzOracleBattle(id, generate, views) {
  startSimulatorAudit();
  let setup;
  try {
    setup = prepareFuzzBattle(id, await generate());
  } catch (error) {
    return { byView: {}, ...simulatorLoadReport(), error: error.stack || String(error) };
  }
  const { original, prefixes, matches } = setup;
  if (!matches || simulatorLoadCount()) return {
    byView: {}, ...simulatorLoadReport(), ...(!matches ? { error: `${id}: the fuzz choices do not replay` } : {}),
  };
  const result = {};
  for (const [view, { channel, infer }] of Object.entries(views)) {
    const fixture = { ...original, channel, known: [!infer.includes('p1'), !infer.includes('p2')] };
    const row = await probeFuzzFixture(fixture, prefixes);
    let remaining = row.findings;
    for (let n = 0; n < prefixes.length && remaining.length && !simulatorLoadCount(); n++) {
      const turns = prefixes.slice(0, n).flat();
      const retry = await probeFuzzFixture({ ...fixture, turns, candidates: remaining.map(f => f.changes) }, prefixes.slice(0, n));
      row.choiceVerification = summarizeChoiceVerification([row.choiceVerification, retry.choiceVerification]);
      row.parityVerification = summarizeParityVerification([row.parityVerification, retry.parityVerification]);
      if (retry.error) {
        row.error = retry.error;
        break;
      }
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
    if (simulatorLoadCount()) break;
  }
  return { byView: Object.fromEntries(Object.entries(result).map(([view, row]) => [view, currentFuzzReport(row)])), ...simulatorLoadReport() };
}

export async function* fuzzOracleFixtures(only) {
  startSimulatorAudit();
  for (const fixture of fixtures.fuzz || []) {
    if (only.has(fixture.id)) yield { id: fixture.id, ...currentFuzzReport(await probeFuzzFixture(fixture)) };
    if (simulatorLoadCount()) return;
  }
}
