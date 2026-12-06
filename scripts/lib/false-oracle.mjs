import { createHash } from 'node:crypto';
import { createRequire } from 'module';

import { battleLines } from './protocol.mjs';
import { BUDGET, SPAN, STAT_IDS, canonicalNatureName, cloneKnowledge, containsSpread, fullEvs } from './inference/knowledge.mjs';
import { evidencePass } from './inference/evidence.mjs';
import { inferSpreads } from './inference/infer.mjs';
import { indexJoints, linksAllow } from './inference/joints.mjs';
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

class NeedDraw {
  constructor(count) { this.count = count; }
}
const unsupported = Symbol('unsupported random draw');
const diverged = Symbol('immutable protocol differs');
const rejectRandom = () => { throw unsupported; };

// In the pinned simulator, addMove sets the only index attrLastMove and
// retargetLastMove can edit. attrLastMove can delete an animation, but a
// |move| line stays one visible line in every channel. A raw split block
// projects to its own channel before any offsets are compared.
function checkPrefix(battle, observed, channel) {
  const { lastMoveLine, log } = battle;
  if (lastMoveLine < 0) {
    if (disagrees(channelLines(log, channel), observed)) throw diverged;
    return;
  }
  const prefix = channelLines(log.slice(0, lastMoveLine), channel);
  if (disagrees(prefix, observed)) throw diverged;
  const move = log[lastMoveLine];
  if (!move.startsWith('|move|')) return;
  // Showdown only edits the target and attributes of this line.
  const identity = move.split('|', 4).join('|') + '|';
  if (!observed[prefix.length]?.startsWith(identity)
    || disagrees(channelLines(log.slice(lastMoveLine + 1), channel), observed, prefix.length + 1)) throw diverged;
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

function createBattle(fixture, packedTeams, { setupPrng, proveChoices, snapshot } = {}) {
  const { formatid, seed, id } = fixture;
  const prng = setupPrng && new PRNG(seed);
  if (prng) {
    // Constructor-time randomness would also be outside the draw search.
    prng.random = rejectRandom;
    prng.randomChance = rejectRandom;
    prng.rng.next = rejectRandom;
    prng.setSeed = rejectRandom;
    prng.clone = rejectRandom;
  }
  const battle = snapshot ? Battle.fromJSON(JSON.parse(snapshot)) : new Battle({ formatid, seed, prng });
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

function play(fixture, packedTeams, { setupPrng, observed, proveChoices, snapshot } = {}) {
  const { turns, channel, id } = fixture;
  const battle = createBattle(fixture, packedTeams, { setupPrng, proveChoices, snapshot });
  try {
    const startTurns = snapshot ? turns : [fixture.preview || preview, ...turns];
    for (const choices of startTurns) {
      const turn = battle.turn;
      const at = battle.log.length;
      const expected = proveChoices && turn ? visibleChoices(battle, choices, id) : null;
      for (const [s, choice] of choices.entries()) {
        if (choice === null) continue;
        if (!battle.sides[s].activeRequest || !battle.choose(`p${s + 1}`, choice)) return null;
      }
      if (expected) checkVisibleMoves(channelLines(battle.log.slice(at), channel), expected, id, turn);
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
function groupDamageRolls(battle, next) {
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
    return outcomes[next(outcomes.length)];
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
      if (prune) groupDamageRolls(battle, next);
      prng.random = (from, to) => {
        if (!Number.isSafeInteger(from) || (to !== undefined && !Number.isSafeInteger(to))) throw unsupported;
        return to ? from + next(to - from) : next(from);
      };
      prng.randomChance = (numerator, denominator) => {
        if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) throw unsupported;
        if (numerator <= 0) return false;
        if (numerator >= denominator) return true;
        return next(2) === 0;
      };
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
    if (!observed?.includes(`|turn|${turns.length + 1}`)) throw new Error(`${id}: fixture did not finish its turns`);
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
  return { counts, runs, findings: [...findings.values()], reasons: [...reasons] };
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
