/**
 * Which Stat Point spreads could have produced this replay.
 *
 * Open Team Sheets publish everything but the spread, so a Pokemon's unknown is
 * six numbers, 0-32 each, at most 66 in total. Inference starts from every legal
 * spread and removes the ones the battle rules out. A spread is removed only when
 * the simulator itself says it could not have produced what the log shows - no
 * damage, speed or HP arithmetic of ours decides anything.
 *
 *   knowledge.mjs  what is still possible per Pokemon, and how a guess is picked
 *   evidence.mjs   one replay of a scaffold, the simulator hooked at every hit,
 *                  HP change and held-item check
 *   speed.mjs      speed order from every sort the simulator makes by speed
 *   infer.mjs      the rounds
 *
 * The replay needs a scaffold - some spread that reproduces the log, so that
 * every hit happens in the position it really happened in. The position does not
 * depend on which consistent spread built it, only the exact HP does, and that is
 * exactly what each candidate tracks for itself. So `inferSpreads` alternates:
 * reconstruct with a guess, collect the evidence up to where it diverged, move
 * the guess inside what survived, and go again until the whole log reproduces.
 * Each round hands the next the exact HP it proved and the dice that rebuild it.
 */

import { createRequire } from 'module';

import { baseFormat, expandedFormat } from '../formats.mjs';
import { checkedTeam, hpGuess, replayMovePool, trainingFor } from '../replay-teams.mjs';
import { evSliders, inferEVs } from './evs.mjs';
import { battleLines, illusionStays, unmaskIllusion, unsettledStays } from '../protocol.mjs';
import { install } from '../rng-control.mjs';
import {
  ACTION_START, CHOOSABLE_TARGETS, DIE_BACKTRACKS, HP_FIELD, MAX_VARIANTS, SOFT_PRETURN, couldDisguise, disguisableStays, hpRank,
  identName, identSide, keepRules, reconstruct, sameButHp, sampler, setsIllusion, splitTurns, tagsOf, trialDisguises, unsettledDisguises, verifiedReplay,
} from '../reconstruct.mjs';
import { forcedBefore, illusionEntrances, illusionSheetsFromLog, sameSheet, setsFromLog } from '../replay-source.mjs';
import {
  BUDGET, FLAT, SPAN, STAT_IDS, aimFor, aliveOf, canonicalNatureName, cloneKnowledge, closestSpread, containsSpread, defaultSpread, freshKnowledge, fullEvs,
  intersectKnowledge, keyOf, maskKeys, packKnowledge, pinKnowledge, restrictKnowledge, sameNatureKnowledge, sameSpread, spreadAt, spreadsLeft, summarise,
  orderSpeeds, speedOrderKey, syncKnowledge, tighten, uniteKnowledge, unpackKnowledge, valuesOf, valuesOfKnowledge,
} from './knowledge.mjs';
import { broughtSpecies, closedPlayerView, closedUsageFor, closedUsageShares, formatAbilities, formatGuesses, orderedNatures, requiredItems, shownAbilities, usualSpreads, withinUsageCut } from './usage.mjs';
import { effectMatchesLooked, installClosedLookups, itemEquivMap, rosterIndexOf } from './equipment.mjs';
import { searchReplay } from './replay-search.mjs';
import { NATURE_ITSELF, NATURE_STATS, SURVIVAL, creditReused, evidencePass as readEvidence, readingEvents, reusedRowEvents } from './evidence.mjs';
import { applyJoints, indexJoints, projectSharedAttacks, projectTeamConsistency } from './joints.mjs';
import { clearCensus, count, eventsNow, takeCensus, useEvents } from './census.mjs';

const require = createRequire(import.meta.url);
const { Battle, BattleStream, Dex, TeamValidator, Teams, toID } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

// What an inference costs, the same on every machine: every event the
// simulator dispatches, in every battle this thread plays - rebuilds, probes,
// evidence passes, dry damage rows - and those of the starts run ahead on other
// threads that the inference took (`charge`). Time goes where the simulator
// runs, and a count of it cannot hide work inside a probe or a pass the way the
// counts of probes and passes can. `npm run score` compares it with the
// baseline. The thread's CPU seconds go with it, which differ from machine to
// machine and are never compared.
const METER = { events: 0, cpu: 0 };
{
  const proto = require('pokemon-showdown').Battle.prototype;
  for (const name of ['runEvent', 'singleEvent', 'fieldEvent']) {
    const event = proto[name];
    proto[name] = function (a, b, c, d, e, f, g, h) {
      METER.events++;
      return event.call(this, a, b, c, d, e, f, g, h);
    };
  }
}
useEvents(() => METER.events);
const threadCpu = () => {
  const used = globalThis.process?.threadCpuUsage?.();
  return used ? (used.user + used.system) / 1e6 : null;
};
const meter = () => ({ events: METER.events, cpu: threadCpu(), foreign: METER.cpu });
const since = (from) => {
  const cpu = threadCpu();
  return { events: METER.events - from.events, cpu: cpu === null || from.cpu === null ? null : cpu - from.cpu + METER.cpu - from.foreign };
};

/** A start that ran on another thread and was taken: its cost is the inference's that took it. */
export function charge(res) {
  METER.events += res?.work?.events || 0;
  METER.cpu += res?.cpu || 0;
}

// What the fallback may spend: rebuilds of a failing turn, per line and per
// inference with the readings it runs again under. Each rebuild has a probe
// budget of its own, so these bound the fallback the same on every machine -
// all but a few checks it always makes, which they do not count. Nothing here
// is measured in time: a limit in time makes the answer depend on the machine
// and its load.
const FALLBACK_REBUILDS = 8;
/** Switch-ins that could each be the Illusion user, up to which every reading of them is inferred. */
const MAX_READINGS = 3;
const FALLBACK_TOTAL = 32;
// The third start of a search that gave up from both: the fallback's rebuilds
// and the joint guess tries this many times wider (`wide`); and the last, of
// one that gave up from all three: the three again with every limit this many
// times wider (`widest`).
const WIDE = 4;

/**
 * The line a rebuild stopped on, in the replay's turn: the lines from the
 * action it belongs to through it, and as text - the line as the replay shows
 * it, with the move and how many times it hit or the part of the turn it came
 * in, and what the rebuild printed instead, and when that is the same kind of
 * line for another Pokemon, the order the replay has them in. A turn the
 * evidence proved is compared with its exact HP, so the line is found by kind
 * and Pokemon.
 */
function locate(segment, diff) {
  const hard = [];
  const raw = [];
  for (const [r, l] of segment.entries()) {
    const [kept] = battleLines([l]);
    if (kept === undefined) continue;
    hard.push(kept);
    raw.push(r);
  }
  const head = l => String(l).split('|').slice(0, 3).join('|');
  let from = '';
  let line = diff.expected;
  let action = [diff.expected];
  let at = -1;
  if (hard[diff.index] !== undefined && head(hard[diff.index]) === head(diff.expected)) {
    line = hard[diff.index];
    // An action opens with its own line; the simulator prints an empty line
    // before the moves of a turn and before its end.
    let r = raw[diff.index];
    while (r > 0 && segment[r - 1] !== '|' && !ACTION_START.has(String(segment[r]).split('|')[1])) r--;
    const a = hard.findIndex((l, n) => raw[n] >= r);
    at = r;
    action = hard.slice(a, diff.index + 1);
    if (a < diff.index && hard[a].startsWith('|move|')) {
      let hits = 0;
      for (let b = a + 1; b < hard.length && !ACTION_START.has(hard[b].split('|')[1]); b++) {
        if (hard[b].startsWith('|-hitcount|')) hits = Number(hard[b].split('|')[3]) || hits;
      }
      from = `, from ${hard[a]}${hits > 1 ? ` (${hits} hits)` : ''}`;
    } else if (!ACTION_START.has(String(segment[r]).split('|')[1])) {
      from = segment.slice(0, r).some(l => /^\|(move|cant)\|/.test(l)) ? ', at the end of the turn' : ', at the start of the turn';
    }
  }
  const kind = l => String(l || '').split('|')[1];
  const who = l => /^p[1-4][a-d]?: (.+)$/.exec(String(l || '').split('|')[2] || '')?.[1];
  const cause = l => /\|\[from\] ([^|]+)/.exec(String(l || ''))?.[1] || '';
  let order = '';
  if (diff.actual && kind(diff.actual) === kind(diff.expected) && who(diff.expected) && who(diff.actual)
    && String(diff.actual).split('|')[2] !== String(diff.expected).split('|')[2] && cause(diff.actual) === cause(diff.expected)) {
    const by = cause(diff.expected).replace(/^(item|ability|move): /, '');
    order = ` - in the replay ${by ? `${by} reached ` : ''}${who(diff.expected)} before ${who(diff.actual)}`;
  }
  return { what: `${line}${from}; the rebuild printed ${diff.actual ?? 'nothing'}${order}`, action, at };
}

/** Every Pokemon some protocol lines name, as `p2: Gengar`, in the order they name them. */
const namedBy = lines => [...new Set(lines.flatMap(l => String(l || '').split('|')
  .map(part => /^(?:\[\w+\]\s*)?(p[1-4])[a-d]?: (.+)$/.exec(part.trim()))
  .filter(Boolean)
  .map(m => `${m[1]}: ${m[2]}`)))];

/**
 * An input log played again with other teams - the same choices and the same
 * dice - as `channel` sees it, through the line that opens the turn after
 * `turn`, or null where the simulator stops it.
 */
// The server's validator settles each set's starting forme from its ability,
// item and moves before the battle (Battle Bond Greninja starts as
// Greninja-Bond, which the log still prints as Greninja). A rebuild's team goes
// through the same rewrite; the set itself keeps the species the log shows.
const validators = new Map();
function startingForme(formatid, set) {
  if (!set) return set;
  if (!validators.has(formatid)) validators.set(formatid, TeamValidator.get(formatid));
  const out = { ...set, moves: [...(set.moves || [])] };
  validators.get(formatid).validateForme(out);
  return out;
}

async function replayWith(inputLog, packedTeams, turn, channel, exactNames = null) {
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
  try {
    for (const raw of Array.isArray(inputLog) ? inputLog : String(inputLog).split('\n')) {
      let line = String(raw).trimEnd();
      if (!line.startsWith('>')) continue;
      const m = /^>player (p([1-4])) (.*)$/.exec(line);
      if (m && packedTeams[Number(m[2]) - 1]) line = `>player ${m[1]} ${JSON.stringify({ ...JSON.parse(m[3]), team: packedTeams[Number(m[2]) - 1] })}`;
      await stream.write(line);
      if (stream.battle?.turn > turn || stream.battle?.ended) break;
    }
    const channels = exactNames?.size && channel !== -1 ? [channel, -1] : [channel];
    const msgs = extractChannelMessages(stream.battle.log.join('\n'), channels);
    const cut = (list) => {
      const norm = list.map(l => (l.startsWith('|t:|') ? '|t:|' : l));
      const end = norm.indexOf(`|turn|${turn + 1}`);
      return end < 0 ? norm : norm.slice(0, end + 1);
    };
    const log = cut(msgs[channel]);
    if (channels.length > 1) {
      for (const l of cut(msgs[-1])) {
        const [, k, ident, hp] = l.split('|');
        if (!['-damage', '-heal', '-sethp'].includes(k)) continue;
        const m = /^(p[1-4])[a-d]?: (.+)$/.exec(ident || '');
        const f = /^(\d+)\/(\d+)/.exec(hp || '');
        if (m && f && f[1] !== f[2] && exactNames.has(`${m[1]}:${m[2]}`)) log.push(`${k}|${m[1]}:${m[2]}|${f[1]}/${f[2]}`);
      }
    }
    return log;
  } catch {
    return null;
  } finally {
    stream.destroy?.();
    await Promise.race([drain, Promise.resolve()]);
  }
}

/**
 * The dice that rebuild a scaffold's verified turns under the next guess.
 *
 * Within those turns the same dice are thrown in the same order whatever the
 * spread - accuracy, crits and procs keep the faces the scaffold settled - and
 * only the damage rolls must change, to the ones the evidence path chose for the
 * new spreads. The path also runs into the failing turn as far as it was
 * proved, so its rolls there are handed on too; the scaffold's other dice on
 * that turn are not, since the search that failed there chose them. A spread
 * that throws a different sequence is caught by `reconstruct`, which drops the
 * pins from that turn on.
 *
 * `proof` is what the evidence read the turns under: every die the scaffold
 * threw through the failing turn, with the face it had there or the roll
 * handed in its place, and every choice it wrote. It moves nothing; a rebuild
 * only checks against it whether the proof breaks (`brokenProof`).
 */
function handOn(built, rolls, coupled = Infinity) {
  const failed = built.report.diffs[0]?.turn ?? Infinity;
  const { subs, turns, variants } = built.pins;
  const upToTurn = Math.min(failed, coupled) - 1;
  const out = {
    subs: {},
    turns: {},
    variants: Number.isFinite(upToTurn) ? (variants || []).slice(0, Math.max(0, upToTurn + 1)) : (variants || []).slice(),
    seed: built.seed,
  };
  const put = (i, v, upTo) => {
    if (!(turns[i] <= upTo)) return;
    out.subs[i] = v;
    out.turns[i] = turns[i];
  };
  const natural = new Map();
  for (const d of built.dice) if (!(d.i in subs)) natural.set(d.i, d.value);
  for (const [i, v] of Object.entries(subs)) put(i, v, upToTurn);
  // A roll an evidence path chose past a joint Pain Split is no proof.
  for (const [i, r] of rolls || []) {
    if (i in subs || natural.get(Number(i)) !== r) put(i, r, Math.min(failed, coupled - 1));
  }
  const dice = {};
  for (const d of built.dice) if (d.mark <= failed) dice[d.i] = { ...d, value: d.i in out.subs ? out.subs[d.i] : d.value };
  out.proof = { dice, choices: built.choices, starts: built.starts, rawLog: built.rawLog };
  return out;
}

/**
 * Drop exact lines that are not a proof of the scaffold's choices.
 *
 * Replaying the input log can play a turn the scaffold refused. A Choice lock
 * is the case here: the move is disabled, the choice is rejected, and a later
 * tolerant pass commits a different move. Those lines sit in the log after the
 * refusal, but the choices handed on are the ones that were rejected. A turn
 * at or after that refusal is not a proof of them. Lines the scaffold's own
 * log does not contain are dropped the same way.
 */
function clipExactToScaffold(exact, built) {
  if (!exact?.size) return exact || null;
  const rawLog = built?.rawLog || [];
  const fail = built?.report?.diffs?.[0];
  const refusedAt = fail && Number(fail.index) < 0 && Number.isFinite(Number(fail.turn)) ? Number(fail.turn) : Infinity;
  const segments = splitTurns(rawLog);
  const notable = (lines) => (lines || []).filter(l => {
    const kind = String(l).split('|')[1];
    return kind && kind !== 't:' && kind !== 'split';
  });
  const take = (lines, n) => {
    const out = [];
    let seen = 0;
    for (const line of lines) {
      out.push(line);
      const kind = String(line).split('|')[1];
      if (kind && kind !== 't:' && kind !== 'split' && ++seen >= n) break;
    }
    return out;
  };
  const out = new Map();
  for (const [k, v] of [...exact.entries()].sort((a, b) => Number(a[0]) - Number(b[0]))) {
    const turn = Number(k);
    if (turn >= refusedAt) break;
    const want = notable(v.lines);
    const got = notable(segments[turn]);
    let j = 0;
    let matched = 0;
    for (const line of want) {
      while (j < got.length && line !== got[j] && !sameButHp(line, got[j])) j++;
      if (j >= got.length) break;
      j++;
      matched++;
    }
    if (matched < want.length) {
      if (!matched) break;
      out.set(turn, { lines: take(v.lines, matched), partial: true });
      break;
    }
    out.set(turn, v);
  }
  return out.size ? out : null;
}

// ------------------------------------------------------ closed-sheet hypotheses

const FORMAT_ITEMS = new Map();
const PASSIVE_ABILITY_EVENTS = new Set(['Start', 'SwitchIn', 'AnySwitchIn', 'Update', 'Residual', 'End', 'Weather']);
const SEARCH_LIMITS = new Set([
  'probes', 'redrawProbes', 'variants', 'choiceRounds', 'backtracks', 'dieBacktracks',
  'searches', 'stalled', 'rounds', 'fallbackTotal', 'fallbackLine', 'guessTries', 'evidencePasses', 'deadline',
]);

function cloneSetWithBoxes(set, patch = {}) {
  const moves = set?.boxes && !set.moves?.length && set.boxes.fallbackMove ? [set.boxes.fallbackMove] : [...(set.moves || [])];
  const next = { ...set, moves, ...patch };
  if (set?.boxes) {
    const nextBoxes = patch.item !== undefined && set.boxes.assumedItem
      ? { ...set.boxes, assumedItem: undefined }
      : set.boxes;
    Object.defineProperty(next, 'boxes', { value: nextBoxes });
  }
  return next;
}

function cloneTeamsWithBoxes(sets, mut = null) {
  return sets.map((team, s) => team.map((set, i) => cloneSetWithBoxes(set, mut?.(s, i, set) || {})));
}

/** The log with the switch-ins at `forcedAts`, and those that only the Illusion user explains, named as it is, and with its details. */
function linesForForced(baseSets, known, lines, formatid, forcedAts) {
  const dex = Dex.forFormat(formatid);
  const baseOf = sp => toID(dex.species.get(String(sp || '').replace(/-\*$/, '')).baseSpecies || sp);
  const sheets = {};
  for (const [s, team] of baseSets.entries()) {
    const side = `p${s + 1}`;
    sheets[side] = {
      exact: false,
      members: team.map(m => {
        const name = m.name || m.species;
        const moves = new Set((m.moves || []).map(move => dex.moves.get(move).id));
        // Reassigning an entrance can free the apparent user's fourth
        // move. Its absence from the original guess cannot identify a
        // later disguise. Keep the other teammates' guesses unchanged.
        if (!known?.[s] && m.boxes?.assumedMoves?.length && !m.boxes.standIns?.length && moves.size === 4 &&
            forcedAts.some(at => {
              const who = lines[at].split('|')[2];
              return identSide(who) === side && identName(who) === name;
            })) {
          for (const move of replayMovePool(dex, formatid, dex.species.get(m.species).id)) moves.add(move);
        }
        return { name, moves, item: toID(m.item), maxhp: 0, illusion: setsIllusion(dex, m.ability) };
      }),
    };
  }
  // Edit the same actor that playback chose when a trial has several
  // possible disguisers. This reading never settles a hidden set.
  const forced = new Map(forcedAts.map(at => [at]));
  for (const [side, sheet] of Object.entries(sheets)) {
    if (sheet.members.filter(m => m.illusion).length < 2) continue;
    sheet.leads = Dex.formats.get(formatid).gameType === 'singles' ? 1 : 2;
    for (const [at, name] of trialDisguises(lines, sheets, side)) forced.set(at, name);
  }
  const unmasked = unmaskIllusion(lines, sheets, forced);
  const patched = unmasked.lines.slice();
  for (const [s, team] of baseSets.entries()) {
    if (known?.[s] || !team.some(x => x?.boxes)) continue;
    const side = `p${s + 1}`;
    const disguiser = team.find(m => setsIllusion(dex, m.ability));
    if (!disguiser) continue;
    const pokeLine = lines.find((l) => {
      const p = l.split('|');
      return p[1] === 'poke' && p[2] === side && baseOf(p[3].split(',')[0]) === baseOf(disguiser.species);
    });
    const listed = pokeLine ? pokeLine.split('|')[3] : `${disguiser.species}, L${disguiser.level || 50}${disguiser.gender ? `, ${disguiser.gender}` : ''}`;
    // A preview does not say who is shiny. Where its disguise broke later, the log does.
    const details = disguiser.shiny && !listed.includes(', shiny') ? `${listed}, shiny` : listed;
    // The moves it showed can name it at other switch-ins than the forced ones too.
    for (const [at, line] of patched.entries()) {
      if (line === lines[at]) continue;
      const p = String(line).split('|');
      if ((p[1] === 'switch' || p[1] === 'drag') && String(p[2] || '').startsWith(side) && identName(p[2]) === (disguiser.name || disguiser.species) &&
          p[3] === String(lines[at]).split('|')[3]) {
        p[3] = details;
        patched[at] = p.join('|');
      }
    }
  }
  return patched;
}

function setsForForced(baseSets, known, lines, formatid, forcedAts, pinned, channel) {
  if (!forcedAts?.length || !baseSets.some((team, s) => !known?.[s] && team.some(x => x?.boxes))) return baseSets;
  const dex = Dex.forFormat(formatid);
  const patched = linesForForced(baseSets, known, lines, formatid, forcedAts);
  // A later reveal or a move can also rewrite an entrance. Its
  // original display may be the only sight of the copied teammate.
  const masks = lines.filter((line, at) => patched[at] !== line && /^\|(?:switch|drag)\|/.test(line));
  const { itemClause } = formatItems(formatid);
  return baseSets.map((team, s) => {
    if (known?.[s] || !team.some(x => x?.boxes)) return team;
    const rebuilt = setsFromLog(patched, `p${s + 1}`, formatid, { standIn: true, channel, masks }).sets;
    const readItems = new Set(itemClause
      ? rebuilt.filter(r => r.boxes?.item === 'read' && r.item).map(r => toID(r.item))
      : []);
    return rebuilt.map((rSet, i) => {
      const orig = team[i];
      if (pinned && `p${s + 1}:${i}` === pinned && orig && !orig.boxes) return orig;
      if (!orig) return rSet;
      const patch = {};
      if (rSet.boxes?.ability === 'assumed' && orig.ability) {
        if (shownAbilities(dex, rSet.species).some(a => toID(a) === toID(orig.ability))) patch.ability = orig.ability;
      }
      if (rSet.boxes?.item === 'assumed' && orig.boxes?.item === 'assumed' && !orig.boxes.assumedItem) {
        if (!orig.item || !readItems.has(toID(orig.item))) patch.item = orig.item || '';
      }
      return Object.keys(patch).length ? cloneSetWithBoxes(rSet, patch) : rSet;
    });
  });
}

// The most readings of its disguises one team search opens.
const MOST_READINGS = 8;

/**
 * The switch-ins that could have been the Illusion user under a teammate's name,
 * those only it can explain among them: the rebuild sees through these, but the
 * sets were read off the names shown. A hidden set's moves are guesses, so whole
 * move pools judge its side.
 */
function disguisedStays({ formatid, sets, known, observed, channel }, lines) {
  const dex = Dex.forFormat(formatid);
  if (!sets.some(team => team.some(set => couldDisguise(dex, set)))) return [];
  const guessed = known.flatMap((k, s) => k ? [] : [`p${s + 1}`]);
  const own = !known.some(Boolean) ? [] :
    unsettledDisguises(formatid, sets.map(team => Teams.pack(team)), channel, observed, guessed);
  return [...own.filter(stay => !guessed.includes(stay.side)), ...guessed.flatMap((side) => {
    const sheets = illusionSheetsFromLog(lines, formatid, side);
    const shown = unmaskIllusion(lines).lines, seen = unmaskIllusion(lines, sheets).lines;
    const proved = illusionStays(shown, sheets).filter(({ at }) => seen[at] !== shown[at]).map(({ at, turn }) =>
      ({ at, turn, side, slot: lines[at].split('|')[2].slice(0, 3), name: identName(lines[at].split('|')[2]), proved: true }));
    return [...proved, ...unsettledStays(lines, sheets)];
  })];
}

/** The share of its HP that a Pokemon with this ability gets back as it leaves, as the simulator has it (Regenerator). */
function healedLeaving(formatid, { species, level }, ability) {
  const dex = Dex.forFormat(formatid);
  if (!dex.abilities.get(ability).onSwitchOut) return 0;
  const team = [{ name: species, species, level, item: '', ability, moves: ['splash'], nature: 'Serious', evs: {}, ivs: {} }];
  const battle = new Battle({ formatid, p1: { name: 'A', team }, p2: { name: 'B', team } });
  try {
    const [pokemon] = battle.sides[0].pokemon;
    pokemon.isActive = true;
    pokemon.hp = 1;
    battle.singleEvent('SwitchOut', pokemon.getAbility(), pokemon.abilityState, pokemon);
    return (pokemon.hp - 1) / pokemon.maxhp;
  } finally {
    battle.destroy();
  }
}

/**
 * The readings of the fewest switch-ins as the Illusion user that leave everybody with
 * the HP they were last shown on. Hardly anything changes HP on the bench unseen, so a
 * Pokemon that comes back with other HP was not the same one: `told` says whose HP, and
 * which change of it, tells. The names shown alone where they already fit, or where no
 * few of them do. `fits` says it of any other reading.
 */
function steadyReadings(open, unmaskedFor, told) {
  const breakOf = (lines, earlier = false) => {
    const last = new Map(), entered = new Map();
    for (const [at, line] of lines.entries()) {
      const p = line.split('|'), field = HP_FIELD[p[1]];
      if (!field || !/^p[12]/.test(p[2])) continue;
      const who = `${identSide(p[2])}: ${identName(p[2])}`, [hp, max] = String(p[field]).split('/').map(parseFloat);
      if (field === 4 && p[1] !== 'replace' && last.has(who) && told(who, last.get(who), hp, max)) return { at, who };
      // A revealed disguise that first appears already hurt can
      // have left at that HP under another name. Follow the chain
      // backwards as an opening guess only.
      if (earlier && field === 4 && p[1] !== 'replace' && !last.has(who) && hp < max && told(who, max, hp, max)) {
        const prior = open.filter(stay => {
          const name = `${stay.side}: ${stay.name}`;
          return stay.side === identSide(p[2]) && stay.end <= at && entered.get(name) === stay.at && last.get(name) === hp;
        });
        if (prior.length) return { at, prior };
      }
      if (field === 4) entered.set(who, at);
      last.set(who, hp);
    }
    return null;
  };
  const queue = [[]], steady = [];
  for (let n = 0; n < queue.length && n < 64 && !(steady.length && queue[n].length > steady[0].length); n++) {
    const forced = queue[n], off = breakOf(unmaskedFor(forced), true);
    if (!off) { steady.push(forced); continue; }
    const earlier = off.prior || open.filter(stay => stay.at <= off.at && `${stay.side}: ${stay.name}` === off.who);
    for (const { at } of earlier.filter(stay => !forced.includes(stay.at)).sort((a, b) => b.at - a.at)) {
      const next = [...forced, at].sort((a, b) => a - b);
      if (!queue.some(other => String(other) === String(next))) queue.push(next);
    }
  }
  return steady.length ? { steady, fits: forced => !breakOf(unmaskedFor(forced)) } : { steady: [[]], fits: () => true };
}

/**
 * The team search under each reading of who came in. The log can end without
 * showing that a teammate was the Illusion user, and no sets may then replay it
 * under the names shown. Where a stop is about who a switched-in Pokemon was,
 * and nowhere else before the plain search has run out, open the search again
 * with that switch-in read as the Illusion user, and go on from the reading that
 * gets furthest. Start from the reading the HP shown asks for. Reproducing the log proves no reading: the sets keep the plain
 * one's record of what was read, and every spread stays possible.
 * `priorityPools` is `searchReplay`'s; none where no reading has a legal team.
 */
export async function searchReadings(options, propose = null, { priorityPools = false } = {}) {
  const { formatid, sets, known, channel, pin, onProgress = () => {}, deadline = Infinity } = options;
  const lines = options.observed.filter(l => typeof l === 'string');
  const open = disguisedStays(options, lines);
  // The single-user sheet leaves a side with several possible disguisers
  // open. Use the trial's own move sets to choose whom to edit, as playback does.
  const multiple = sets.some(team => team.filter(set => toID(set.ability) === 'illusion').length > 1);
  const byMoves = multiple || open.some(stay => stay.proved);
  const reading = forced => byMoves || forced.length ? linesForForced(sets, known, lines, formatid, forced) : null;
  if (!open.length && !multiple) return searchReplay(options, propose, { priorityPools });
  const readings = [];
  const tried = new Set();
  const read = async (forced, from, base = sets) => {
    tried.add(String(forced));
    if (forced.length) onProgress(`Reading the switch-ins at lines ${forced.join(', ')} as the Illusion user.`);
    // What happened to one that only the Illusion user explains tells of that one's stats, read or not.
    const unmasked = base === sets ? reading(forced) : linesForForced(base, known, lines, formatid, forced);
    let teams;
    try {
      teams = setsForForced(base, known, lines, formatid, forced, pin?.id, channel);
    } catch (e) {
      // The moves it showed can make a set no Illusion user could have.
      if (!forced.length || !(e.noStart || e.conflict)) throw e;
      return;
    }
    const doubts = { stays: open.filter(stay => !stay.proved && !forced.includes(stay.at)).map(stay => ({ ...stay, line: lines[stay.at], slot: lines[stay.at].split('|')[2].slice(0, 3) })), asked: new Map() };
    if (from) doubts.previous = from.trial;
    const trial = await searchReplay({ ...options, forced, unmasked, sets: teams, doubts },
      propose && (trial => propose(trial, forced)), { priorityPools, pause: true });
    if (!trial) return;
    readings.push({ forced, trial, doubts, from, over: from && String(reach(from)) });
    // Two users can share a move but only one fits its damage. Even
    // the apparent user may be a guess if its ability spoke only in
    // the trial. Drop one guessed copy so playback can try another actor.
    if (!multiple || base !== sets || forced.length || priorityPools || pin || trial.built.report.complete || Date.now() >= deadline) return;
    const { turn, index, expected, actual } = trial.built.report.diffs[0];
    const announced = tagsOf(String(actual)).from?.startsWith('ability: ') && actual.split('|')[2];
    const immune = expected?.startsWith('|-immune|');
    if (!turn || !immune && !expected?.startsWith('|-damage|') && !announced) return;
    // On an immunity revisit the target's own preceding move.
    const attack = log => {
      const row = splitTurns(battleLines(log))[turn];
      const target = immune && row?.[index]?.split('|')[2];
      return row?.slice(0, index).findLast(l => l.startsWith(target ? `|move|${target}|` : '|move|'))?.split('|');
    };
    const [, , who, move] = attack(unmasked) || [];
    if (!who || (who === attack(lines)?.[2] && who !== announced)) return;
    const s = Number(who[1]) - 1, team = sets[s];
    const user = team.find(m => (m.name || m.species) === identName(who));
    if (known[s] || !user?.boxes?.assumedMoves?.includes(move) || user.moves.length < 2 ||
        !team.some(m => m !== user && toID(m.ability) === 'illusion' && m.moves?.includes(move))) return;
    const other = cloneSetWithBoxes(user, { moves: user.moves.filter(m => m !== move) });
    await read([], null, sets.with(s, team.with(team.indexOf(user), other)));
  };
  const reach = ({ trial: { built: { report } } }) => report.complete ? [Infinity] : [report.diffs[0].turn, report.diffs[0].index];
  const further = (a, b) => {
    const [x, y] = [reach(a), reach(b)];
    return x[0] !== y[0] ? x[0] > y[0] : x[1] > y[1];
  };
  const furthest = list => list.reduce((a, b) => (further(b, a) ? b : a));
  // Only those in doubt count, and one can come back healthier by what its ability does as it leaves.
  const doubted = new Map();
  for (const [s, team] of sets.entries()) for (const set of team) {
    const side = `p${s + 1}`, name = set.name || set.species, dex = Dex.forFormat(formatid);
    if (!open.some(stay => stay.side === side && (stay.name === name || couldDisguise(dex, set)))) continue;
    const abilities = set.boxes?.ability === 'assumed' ? shownAbilities(dex, set.species) : [set.ability];
    doubted.set(`${side}: ${name}`, [...new Set([0, ...abilities.map(ability => healedLeaving(formatid, set, ability))])]);
  }
  const { steady, fits } = steadyReadings(open, forced => linesForForced(sets, known, lines, formatid, forced),
    (who, was, hp, max) => doubted.has(who) && !doubted.get(who).some(share => Math.abs(Math.min(max, was + share * max) - hp) <= (share && max / 50)));
  // What entering costs is a share of its own HP that only who came in decides.
  const costOfEntering = ({ at }, said) => {
    let k = at + 1;
    while (lines[k]?.startsWith('|-') && lines[k] !== said[0]) k++;
    const [a, b] = said.map(line => line.split('|')[3].split(' ')[0].split('/')).map(([hp, max]) => max ? hp / max : 0);
    return lines[k] === said[0] && Math.abs(a - b) > 0.02;
  };
  // The readings a stop asks for. While its search can go on, only those of a switch-in
  // without which the hits so far fit where no spreads fit them all, or that the stop names,
  // and not over how much HP a hit or a heal left. The HP shown can fit one switch-in or
  // another as the Illusion user: the others first.
  const suspects = ({ forced, trial, doubts }, more = trial.more) => {
    const { turn, index, expected, actual } = trial.built.report.diffs[0], doubted = doubts.asked.get(`${turn}|${index}`) || [];
    const said = [expected, actual].map(String);
    const identity = !said.every(line => /^\|-(damage|heal|sethp)\|/.test(line));
    const named = ({ slot, name }) => said.some(line => line.includes(`${slot}: ${name}`));
    const asked = open.filter(stay => !forced.includes(stay.at) && stay.turn <= turn &&
      (!more || doubted.includes(stay.at) || named(stay) && (identity || costOfEntering(stay, said))))
      .sort((a, b) => doubted.includes(b.at) - doubted.includes(a.at) || (doubted.includes(a.at) ? doubted.indexOf(a.at) - doubted.indexOf(b.at) :
        Number(named(b)) - Number(named(a)) || b.at - a.at));
    // When the same missing ability points to a disguise again,
    // try the unresolved entrances together before spending one
    // reading per appearance. Keep each single guess available.
    if (actual?.startsWith('|-ability|')) {
      const who = actual.split('|')[2];
      const same = open.filter(stay => stay.slot + ': ' + stay.name === who);
      // Playback may already have guessed the earlier entrances
      // before the team search asked for another reading.
      if (same.some(stay => stay.turn < turn) && same.some(stay => stay.turn === turn)) {
        const together = [...new Set([...forced, ...same.map(stay => stay.at)])].sort((a, b) => a - b);
        if (!tried.has(String(together)) && fits(together)) return [together];
      }
    }
    return [...asked.flatMap(({ at }) => steady.filter(other => other.includes(at))),
      ...asked.map(({ at }) => [...forced, at].sort((a, b) => a - b)).filter(fits)].filter(next => !tried.has(String(next)));
  };
  // A Terastallized Pokemon can return wearing a different disguise.
  // Try the entrances carrying that same mark together, even if the
  // earlier HP readings alone do not suggest changing either one.
  const marked = new Set(steady[0]);
  for (const side of new Set(open.map(stay => stay.side))) {
    const at = lines.findIndex(l => l.startsWith(`|-terastallize|${side}`));
    if (at < 0) continue;
    const [, , user, type] = lines[at].split('|');
    const entered = lines.findLastIndex((l, i) => i < at && /^\|(?:switch|drag)\|/.test(l) && l.split('|')[2] === user);
    const same = open.filter(stay => stay.side === side && (stay.at === entered ||
      stay.at > at && lines[stay.at].split('|')[3]?.split(', ').includes(`tera:${type}`)));
    if (same.some(stay => stay.name !== identName(user))) for (const stay of same) marked.add(stay.at);
  }
  if (marked.size > steady[0].length) await read([...marked].sort((a, b) => a - b));
  if (!readings[0]?.trial.built.report.complete) await read(steady[0]);
  if (!readings.length && !tried.has('')) await read([]);
  if (!readings.length) return null;
  while (!furthest(readings).trial.built.report.complete && Date.now() < deadline) {
    const waiting = readings.filter(r => !r.spent), room = readings.length < MOST_READINGS;
    if (!waiting.length) {
      if (tried.has('') || !room) break;
      await read([]);
      continue;
    }
    const best = furthest(waiting), next = room ? suspects(best) : [];
    // One that answers the stop the furthest one is at gets as much work before that goes on.
    const base = waiting.find(r => r.from === best && r.over === String(reach(best)) && r.trial.work.rebuilds < best.trial.work.rebuilds) || best;
    if (next.length) await read(next[0], best);
    else if (base.trial.more) base.trial = await base.trial.more(room ? trial => !trial.built.report.complete && suspects({ ...base, trial }, true).length : undefined);
    else base.spent = true;
  }
  const { trial } = furthest(readings);
  const work = {};
  for (const r of readings) for (const [k, v] of Object.entries(r.trial.work)) work[k] = (work[k] || 0) + v;
  return { ...trial, work, capped: readings.some(r => r.trial.capped),
    sets: trial.sets.map((team, s) => team.map((set, i) => set.boxes ?
      Object.defineProperty({ ...set }, 'boxes', { value: sets[s][i].boxes }) : set)) };
}

/**
 * Every item there is, the format's validator, and whether the format has an
 * item clause. Which items a hidden set could hold is the validator's call, and
 * which of those could have done something the log does not name is the
 * simulator's (`probeCandidate`): nothing is decided from an item's source.
 */
function formatItems(formatid) {
  if (FORMAT_ITEMS.has(formatid)) return FORMAT_ITEMS.get(formatid);
  const dex = Dex.forFormat(formatid);
  const ruleTable = dex.formats.getRuleTable(dex.formats.get(formatid));
  const itemClause = ruleTable.has('itemclause') || Boolean(ruleTable.valueRules?.has('itemclause'));
  const out = {
    items: dex.items.all().filter(item => item.exists),
    validator: new TeamValidator(formatid),
    itemClause,
    validateItemClause: itemClause ? dex.formats.get('itemclause').onValidateTeam : null,
  };
  FORMAT_ITEMS.set(formatid, out);
  return out;
}

/** Run just Item Clause, since the inferred team can still contain stand-in moves. */
export function itemClauseProblems(formatid, team) {
  const { validator, validateItemClause } = formatItems(formatid);
  return validateItemClause?.call(validator, team, validator.format, {});
}

/** Leave a pinned item in place when an initial or forced reading guesses it elsewhere. */
function setsWithPinnedItem(sets, formatid, pin) {
  const [side, index] = pin.id.split(':');
  const s = Number(side[1]) - 1;
  const team = sets[s];
  const pinned = team?.[index];
  if (!pinned?.item || pinned.boxes || !formatItems(formatid).itemClause) return sets;
  const item = toID(pinned.item);
  const holders = team.filter(set => set.boxes?.item !== 'assumed' && toID(set.item) === item);
  const compatible = team.map(set => {
    if (set.boxes?.item !== 'assumed' || toID(set.item) !== item) return set;
    if (itemClauseProblems(formatid, [...holders, set])?.length) {
      // Keep the ambiguous item reading for a later reading of the disguise.
      const next = cloneSetWithBoxes(set);
      next.item = '';
      return next;
    }
    holders.push(set);
    return set;
  });
  return sets.map((other, t) => t === s ? compatible : other);
}

/**
 * How far a battle log matches the replay on one channel: the first turn
 * whose lines differ and the line within it, or Infinity where none differ.
 */
function reachOf(rawLog, observed, channel, lenient = false) {
  const view = extractChannelMessages(rawLog.join('\n'), [channel])[channel] || [];
  const want = splitTurns(observed.filter(l => typeof l === 'string'));
  const got = splitTurns(view.map(l => (l.startsWith('|t:|') ? '|t:|' : l)));
  for (let t = 0; t < want.length; t++) {
    const a = battleLines(want[t]);
    const b = battleLines(got[t] || []);
    for (let k = 0; k < Math.max(a.length, b.length); k++) {
      if (a[k] !== b[k] && !(lenient && a[k] && b[k] && sameButHp(a[k], b[k]))) {
        return { turn: t, index: k, expected: a[k], actual: b[k] };
      }
    }
  }
  return { turn: Infinity, index: Infinity };
}
const reachedFurther = (a, b) => (a.turn !== b.turn ? a.turn > b.turn : a.index > b.index);
/**
 * Two HP lines for the same Pokemon from the same source, differing only in
 * the amount: the status shown beside it is the same, or one of them faints.
 */
function amountOnly(a, b) {
  const x = String(a || '').split('|');
  const y = String(b || '').split('|');
  const status = hp => String(hp || '').split(' ').slice(1).join(' ');
  const fainted = hp => status(hp) === 'fnt';
  return ['-damage', '-heal', '-sethp'].includes(x[1]) && x.length === y.length
    && x.every((part, k) => k === 3 || part === y[k])
    && (status(x[3]) === status(y[3]) || fainted(x[3]) || fainted(y[3]));
}

/**
 * A Pokemon moving where the replay shows another Pokemon's line (its move,
 * or a flinch that stopped it), or two lines of one kind from the same effect
 * for different Pokemon (Grassy Terrain's heals): the order differs.
 */
function orderOnly(a, b) {
  const x = String(a || '').split('|');
  const y = String(b || '').split('|');
  if (!x[2] || !y[2] || x[2] === y[2]) return false;
  if (y[1] === 'move') return true;
  return x[1] === y[1] && !!tagsOfLine(a).from && tagsOfLine(a).from === tagsOfLine(b).from;
}

/**
 * The same Pokemon using the same move at another target: a random target or
 * a redirection, which another die or another choice can change.
 */
function targetOnly(a, b) {
  const x = String(a || '').split('|');
  const y = String(b || '').split('|');
  return x[1] === 'move' && y[1] === 'move' && x[2] === y[2] && x[3] === y[3] && x[4] !== y[4];
}

function tagsOfLine(line) {
  return Object.fromEntries(String(line || '').split('|').slice(2)
    .map(f => /^\[([a-z]+)\]\s*(.*)$/.exec(f.trim())).filter(Boolean).map(m => [m[1], m[2]]));
}

function announcedAbilityOf(diff, candSets, observed, formatid) {
  const line = String(diff?.actual || '');
  if (!line.startsWith('|')) return null;
  const dex = Dex.forFormat(formatid);
  const p = line.split('|');
  const tags = tagsOfLine(line);
  let who = null;
  let ability = null;
  let field = null;
  if (p[1] === '-ability' && !tags.from) { who = p[2]; ability = p[3]; }
  else if (/^ability: /.test(tags.from || '') && ['-weather', '-fieldstart', '-item'].includes(p[1])) {
    who = tags.of;
    ability = tags.from.slice(9);
    if (p[1] !== '-item') field = `|${p[1]}|${p[2]}`;
  }
  const m = /^(p[12])[a-d]?: (.+)$/.exec(String(who || ''));
  if (!m || !ability) return null;
  const s = Number(m[1][1]) - 1;
  const team = candSets[s];
  const i = team ? team.findIndex(x => (x.name || x.species) === m[2]) : -1;
  if (i < 0 || team[i].boxes?.ability !== 'assumed' || toID(team[i].ability) !== toID(ability)) return null;
  // On a side that may hold an Illusion user, the Pokemon the rebuild sent in
  // may have been it in disguise, and then the one it showed never entered.
  if (team.some(x => couldDisguise(dex, x))) return null;
  const handler = dex.abilities.get(ability);
  if (!handler.onStart && !handler.onSwitchIn) return null;
  const turn = splitTurns(observed.filter(l => typeof l === 'string'))[diff.turn] || [];
  if (turn.includes(line)) return null;
  if (field && turn.some(l => l.startsWith(`${field}|`) && !l.includes('[upkeep]'))) return null;
  return {
    side: s,
    index: i,
    name: m[2],
    ability: handler.name,
    why: `the rebuild announces it on turn ${diff.turn} (${line}) and the replay does not`,
  };
}

// What a handler can change on a Pokemon it is handed without printing or
// returning anything: the moves it disables and the volatiles it starts or
// ends (a choice lock).
function snapVolatiles(p) {
  return Object.keys(p.volatiles || {}).join(',');
}
function snapDisabled(p) {
  return p.moveSlots.map(m => (m.disabled ? 1 : 0)).join('');
}

function snapPlain(o) {
  let out = '';
  for (const k of Object.keys(o)) {
    const v = o[k];
    const t = typeof v;
    if (t === 'string' || t === 'number' || t === 'boolean' || v === null || v === undefined) out += `${k}:${v};`;
    else if (Array.isArray(v)) out += `${k}:[${v.length}];`;
  }
  return out;
}

/**
 * Records what each die of a replay goes to: the Pokemon acting, its move and
 * the range drawn, with the log's length when it was drawn.
 */
function traceDice(battle) {
  const st = install(battle);
  st.trace = [];
  Object.defineProperty(st, 'mark', {
    configurable: true,
    get: () => ({ at: battle.log.length, who: battle.activePokemon?.fullname || '', move: battle.activeMove?.id || '' }),
    set() {},
  });
  return st.trace;
}
const diePurpose = d => `${d.mark.who}|${d.mark.move}|${d.from}|${d.to}`;
const rebuildDice = new WeakMap();
/** What each die of a rebuild's own replay went to, in order. */
async function diceOf(built) {
  if (rebuildDice.has(built)) return rebuildDice.get(built);
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const _ of stream); })();
  let dice = [];
  try {
    const rawInput = Array.isArray(built.inputLog) ? built.inputLog : String(built.inputLog).split('\n');
    for (const raw of rawInput) {
      const line = String(raw).trimEnd();
      if (!line.startsWith('>')) continue;
      await stream.write(line);
      if (line.startsWith('>start')) dice = traceDice(stream.battle);
    }
    await new Promise(r => setImmediate(r));
  } catch {
    // A replay that stops still names the dice it drew.
  } finally {
    stream.destroy?.();
    await Promise.race([drain, Promise.resolve()]);
  }
  const purposes = dice.map(diePurpose);
  rebuildDice.set(built, purposes);
  return purposes;
}

async function probeCandidate(formatid, baseBuilt, baseBattleLines, candSets, observed, channel, sideIdx, monIdx, patch, allowHpMiss) {
  const dex = Dex.forFormat(formatid);
  const isAbility = patch.ability !== undefined;
  const effectObj = isAbility ? dex.abilities.get(patch.ability) : dex.items.get(patch.item);
  const allyQueries = [];
  let acted = false;
  // The events the change acted on: two changes that print the same log can
  // still read the evidence otherwise (a damage modifier and an accuracy one).
  const actedOn = new Set();
  let calledRelevant = false;
  let patchedTeam = null;
  // Whether the change acted while the simulator worked out an action's
  // priority or a Pokemon's speed: a change that can reorder what moves first
  // without changing a line on the last rebuild's spreads (Choice Scarf too
  // slow there to put Regidrago ahead).
  let speedDepth = 0;
  let orderActed = false;
  const inSpeed = (fn) => function (...args) {
    speedDepth++;
    try { return fn.apply(this, args); } finally { speedDepth--; }
  };

  const isOurs = (ef, holder) => Boolean(ef && (
    (ef.id === effectObj.id && (ef.effectType === effectObj.effectType || ef.effectType === 'Condition'))
    || holder?.volatiles?.[ef.id]?.sourceEffect?.id === effectObj.id
  ));
  let ourDepth = 0;

  const stream = new BattleStream({ keepAlive: true });
  const chunks = [];
  const drain = (async () => { for await (const c of stream) chunks.push(c); })();
  let hookedMons = false;
  let probed = null;
  let replayActedOn = null;
  let rawLog = [];
  let dice = [];
  try {
    const rawInput = Array.isArray(baseBuilt.inputLog) ? baseBuilt.inputLog : String(baseBuilt.inputLog).split('\n');
    for (const raw of rawInput) {
      let line = String(raw).trimEnd();
      if (!line.startsWith('>')) continue;
      const pm = /^>player (p([1-4])) (.*)$/.exec(line);
      if (pm && Number(pm[2]) - 1 === sideIdx) {
        const meta = JSON.parse(pm[3]);
        patchedTeam = Teams.unpack(meta.team);
        if (patchedTeam?.[monIdx]) patchedTeam[monIdx] = startingForme(formatid, { ...patchedTeam[monIdx], ...patch });
        line = `>player ${pm[1]} ${JSON.stringify({ ...meta, team: Teams.pack(patchedTeam) })}`;
      }
      await stream.write(line);
      if (line.startsWith('>start')) {
        const battle = stream.battle;
        dice = traceDice(battle);
        const origFind = battle.findEventHandlers;
        battle.findEventHandlers = function (...fArgs) {
          const list = origFind.apply(this, fArgs);
          const evName = fArgs[1];
          if (evName === 'TakeItem') return list;
          for (const h of list) {
            if (!isOurs(h.effect, h.effectHolder) || h.__probeWrapped) continue;
            h.__probeWrapped = true;
            if (typeof h.callback !== 'function') {
              acted = true;
              calledRelevant = true;
              actedOn.add(evName);
              if (speedDepth) orderActed = true;
              continue;
            }
            const origCb = h.callback;
            h.callback = function (...callArgs) {
              if (isAbility && !PASSIVE_ABILITY_EVENTS.has(evName)) calledRelevant = true;
              const modBefore = battle.event?.modifier;
              const logBefore = battle.log.length;
              const trapBefore = callArgs[0]?.side ? `${callArgs[0].trapped}|${callArgs[0].maybeTrapped}` : null;
              const snaps = callArgs.map(a => (a && typeof a === 'object' && !a.sides && !a.side && !a.pokemon ? snapPlain(a) : null));
              ourDepth++;
              let ret;
              try { ret = origCb.apply(this, callArgs); } finally { ourDepth--; }
              if (battle.event?.modifier !== modBefore || battle.log.length !== logBefore
                || (ret !== undefined && (typeof ret === 'boolean' || ret === null || !callArgs.length || ret !== callArgs[0]))
                || (trapBefore !== null && `${callArgs[0].trapped}|${callArgs[0].maybeTrapped}` !== trapBefore)
                || snaps.some((s, idx) => s !== null && snapPlain(callArgs[idx]) !== s)) {
                acted = true;
                actedOn.add(evName);
                if (speedDepth) orderActed = true;
              }
              return ret;
            };
          }
          return list;
        };
        battle.getActionSpeed = inSpeed(battle.getActionSpeed);
        const origSingle = battle.singleEvent;
        battle.singleEvent = function (eventid, effect, ...rest) {
          const holder = rest[1]?.volatiles ? rest[1] : rest[0]?.target;
          const hasHandler = (rest[5] ?? effect?.[`on${eventid}`]) !== undefined;
          if (!hasHandler || !isOurs(effect, holder) || eventid === 'TakeItem') {
            return origSingle.call(this, eventid, effect, ...rest);
          }
          if (isAbility && !PASSIVE_ABILITY_EVENTS.has(eventid)) calledRelevant = true;
          const modBefore = battle.event?.modifier;
          const logBefore = battle.log.length;
          const trapBefore = rest[1]?.side ? `${rest[1].trapped}|${rest[1].maybeTrapped}` : null;
          const expectedRet = rest[4] === undefined ? true : rest[4];
          ourDepth++;
          let ret;
          try { ret = origSingle.call(this, eventid, effect, ...rest); } finally { ourDepth--; }
          if (battle.event?.modifier !== modBefore || battle.log.length !== logBefore
            || ret !== expectedRet
            || (trapBefore !== null && `${rest[1].trapped}|${rest[1].maybeTrapped}` !== trapBefore)) {
            acted = true;
            actedOn.add(eventid);
            if (speedDepth) orderActed = true;
          }
          return ret;
        };
      }
      if (!hookedMons && stream.battle?.sides?.[sideIdx]?.pokemon?.length) {
        hookedMons = true;
        const battle = stream.battle;
        const sideMons = battle.sides[sideIdx].pokemon;
        for (const p of battle.sides.flatMap(side => side?.pokemon || [])) p.getActionSpeed = inSpeed(p.getActionSpeed);
        // Hooked before any switch, while the side is still in team order;
        // switches reorder it later.
        const mon = sideMons[monIdx];
        probed = mon;
        if (mon) {
          for (const [idx, p] of sideMons.entries()) {
            const origHas = p.hasAbility;
            p.hasAbility = function (ability) {
              const ids = Array.isArray(ability) ? ability.map(toID) : [toID(ability)];
              if (p === mon && isAbility && ids.includes(effectObj.id)) {
                acted = true;
                calledRelevant = true;
                actedOn.add('hasAbility');
              } else if (p !== mon && isAbility) {
                for (const qid of ids) allyQueries.push({ allyIndex: idx, abilityId: qid });
              }
              return origHas.call(this, ability);
            };
          }
          if (!isAbility) {
            const origHasItem = mon.hasItem;
            mon.hasItem = function (item) {
              const ids = Array.isArray(item) ? item.map(toID) : [toID(item)];
              if (ourDepth === 0 && ids.includes(effectObj.id)) {
                acted = true;
                actedOn.add('hasItem');
              }
              return origHasItem.call(this, item);
            };
            const origGrounded = mon.isGrounded;
            mon.isGrounded = function (negateImmunity = false) {
              const withItem = origGrounded.call(this, negateImmunity);
              const saved = this.item;
              this.item = '';
              const withoutItem = origGrounded.call(this, negateImmunity);
              this.item = saved;
              if (withItem !== withoutItem) {
                acted = true;
                actedOn.add('isGrounded');
              }
              return withItem;
            };
          }
        }
      }
    }
    rawLog = [...(stream.battle?.log || [])];
    // The events seen on the replay's own choices and dice, before any move
    // tried below that the replay never made.
    replayActedOn = [...actedOn].sort().join(',');
    if (!baseBuilt.report.complete && !acted && !isAbility) {
      const battle = stream.battle;
      const mon = probed;
      if (mon) {
      const foes = battle.sides[1 - sideIdx]?.pokemon || [];
      battle.ended = false;
      for (const moveName of candSets[sideIdx][monIdx].moves || []) {
        const activeMove = dex.getActiveMove(moveName);
        if (!activeMove.exists) continue;
        for (const foe of foes) {
          mon.fainted = false;
          mon.subFainted = null;
          mon.hp = Math.max(1, Math.floor(mon.maxhp / 2));
          if (!mon.isActive) {
            mon.isActive = true;
            mon.position = 0;
            battle.sides[sideIdx].active[0] = mon;
          }
          foe.fainted = false;
          foe.subFainted = null;
          foe.hp = foe.maxhp;
          if (!foe.isActive) {
            foe.isActive = true;
            foe.position = 0;
            battle.sides[1 - sideIdx].active[0] = foe;
          }
          battle.actions.useMove(moveName, mon, { target: foe });
          if (acted) break;
        }
        if (acted) break;
      }
      }
    }
    await new Promise(r => setImmediate(r));
  } catch {
    if (!rawLog.length && stream.battle?.log) rawLog = [...stream.battle.log];
  } finally {
    stream.destroy?.();
    await Promise.race([drain, Promise.resolve()]);
  }
  const candLines = battleLines(rawLog);
  const unavailableChoice = chunks.some(c => c.includes('|error|[Unavailable choice]') || c.includes('|error|[Invalid choice]'));
  const prefixMatches = candLines.length <= baseBattleLines.length && candLines.every((l, k) => l === baseBattleLines[k]);
  const logChanged = candLines.length !== baseBattleLines.length || !prefixMatches;
  if (logChanged) {
    acted = true;
  }
  let impossible = baseBuilt.report.complete && !(baseBuilt.report.hidden || []).length && unavailableChoice && prefixMatches;
  const reach = rawLog.length ? reachOf(rawLog, observed, channel) : { turn: -1, index: -1 };
  if (isAbility && (effectObj.onStart || effectObj.onSwitchIn) && reach.turn >= 0 && reach.turn < Infinity) {
    const testSets = cloneTeamsWithBoxes(candSets, (s, i) => (s === sideIdx && i === monIdx ? patch : {}));
    if (announcedAbilityOf(reach, testSets, observed, formatid)) impossible = true;
  }
  // The old spread and dice can make a good equipment guess miss an HP line.
  // Read past those lines for deciding which guesses get a fresh rebuild.
  const hpReach = allowHpMiss && reach.expected && reach.actual && sameButHp(reach.expected, reach.actual)
    ? reachOf(rawLog, observed, channel, true) : reach;
  // A probe replays the last rebuild's dice by ordinal. Where it spent one,
  // before the line it first missed, on another Pokemon, move or range than
  // that rebuild did (a faster Pokemon drawing its damage first, a draw an
  // item adds), every later die took another's value: what the probe printed
  // from there says nothing about the change.
  const shifted = async () => {
    if (!hpReach.actual || hpReach.turn === Infinity) return false;
    const lenient = hpReach !== reach;
    const shows = r => r.turn === hpReach.turn && r.index === hpReach.index && r.actual === hpReach.actual;
    let lo = 1;
    let hi = rawLog.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (shows(reachOf(rawLog.slice(0, mid), observed, channel, lenient))) hi = mid;
      else lo = mid + 1;
    }
    const base = await diceOf(baseBuilt);
    return dice.some((d, k) => d.mark.at < lo && base[k] !== diePurpose(d));
  };
  return { acted: acted || calledRelevant, actedOn: replayActedOn ?? [...actedOn].sort().join(','), allyQueries, impossible, orderActed, reach, hpReach, log: candLines.join('\n'), refused: unavailableChoice, shifted };
}

function closedEquipmentCandidates(formatid, dex, usage, sets, pin) {
  const { items: allItems, validator, itemClause } = formatItems(formatid);
  const legalItems = new Map();
  const availableItems = (team, s, i) => {
    const set = team[i];
    const sp = dex.species.get(set.species);
    if (!legalItems.has(sp.id)) {
      const blankMon = item => ({
        name: sp.name, species: sp.name, item, ability: set.ability || sp.abilities[0] || '', moves: [], nature: 'Serious', evs: {}, ivs: {}, level: set.level || 50,
      });
      // National Dex admits past items in checkItem, then checks their
      // availability in its set rule. Ask it with no moves, changing
      // only the item. A rejection of the species itself tells us nothing.
      const rule = validator.ruleTable.has('natdexmod') && dex.formats.get('natdexmod').onValidateSet;
      const rejected = item => rule && rule.call(validator, blankMon(item), validator.format, {}, {})?.length;
      const checkSet = rule && !rejected('');
      legalItems.set(sp.id, allItems.filter(item => !validator.checkItem(blankMon(item.name), item, {}) &&
        !(checkSet && rejected(item.name))).map(item => item.name));
    }
    const taken = new Set(itemClause
      ? team.filter((m, j) => j !== i && m.boxes?.item === 'read' && m.item).map(m => toID(m.item))
      : []);
    const pinned = team.find((m, j) => !m.boxes && pin?.id === `p${s + 1}:${j}`);
    if (itemClause && pinned?.item) {
      const item = toID(pinned.item);
      const holders = team.filter((m, j) => j !== i && m.boxes?.item !== 'assumed' && toID(m.item) === item);
      if (itemClauseProblems(formatid, [...holders, pinned])?.length) taken.add(item);
    }
    const required = expandedFormat(formatid) && requiredItems(validator, sp.name);
    return ['', ...legalItems.get(sp.id)].filter(item => !taken.has(toID(item)) && (!required || required.has(item)));
  };
  return (s, i, field, teams, beyond = null) => {
    const set = teams[s][i];
    if (set.boxes?.[field] !== 'assumed') return [set[field] || ''];
    const legal = field === 'item' ? availableItems(teams[s], s, i)
      : expandedFormat(formatid) ? formatAbilities(validator, set) : shownAbilities(dex, set.species);
    return legal.filter(value => withinUsageCut(usage, dex, sets[s][i], field, value) || beyond?.(value));
  };
}

function hasIneligibleEquipment(teams, known, candidatesFor) {
  return teams.some((team, s) => !known?.[s] && team.some((set, i) =>
    ['item', 'ability'].some(field => set.boxes?.[field] === 'assumed'
      && !candidatesFor(s, i, field, teams).some(value => toID(value) === toID(set[field])))));
}

const isEmptiedKn = kn => !kn || !kn.keys.includes(1) || FLAT.some(x => !kn.dom[x].includes(1));
const cloneOneKn = kn => cloneKnowledge(new Map([['_', kn]])).get('_');

function visibleLinesOf(rawLog, channel) {
  const view = extractChannelMessages(rawLog.join('\n'), [channel])[channel] || [];
  return battleLines(view.map(l => (l.startsWith('|t:|') ? '|t:|' : l)));
}

function visibleByTurn(visLines) {
  const turns = [[]];
  const lineTurn = [];
  for (const line of visLines) {
    if (line.startsWith('|turn|')) turns.push([]);
    lineTurn.push(turns.length - 1);
    turns[turns.length - 1].push(line);
  }
  return { turns, lineTurn };
}

function isClosedOrderSwap(expected, actual, wantTurn) {
  const x = String(expected || '').split('|');
  const y = String(actual || '').split('|');
  if (!x[2] || !y[2] || x[2] === y[2]) return false;
  if (['move', 'cant'].includes(x[1]) && ['move', 'cant'].includes(y[1])) return true;
  if (x[1] === y[1] && wantTurn.some(l => l === actual || amountOnly(l, actual))) return true;
  return false;
}

// On a forced shuffle the leads can announce the same effects in a
// different order. Only read an extra activation printed by the candidate.
// Require every observed announcement, including duplicates, in the
// complete opening. Only the first new line can refute the assignment.
// Another handler can print more after it without changing that proof.
function openingActivation(base, vis, from, act, emitted) {
  const opening = base.wantTurns[0];
  const end = vis.indexOf('|turn|1');
  if (from >= opening.length || end <= act || base.trustedLen <= opening.length
    || base.visLines[opening.length] !== '|turn|1' || !isClosedOrderSwap(opening[from], vis[from], opening)) return -1;
  const left = opening.slice(from);
  if (!left.every(line => line.startsWith('|-'))) return -1;
  let extra = -1;
  for (let k = from; k < end; k++) {
    const line = vis[k];
    const index = left.indexOf(line);
    if (index >= 0) {
      left.splice(index, 1);
    } else {
      if (!line.startsWith('|-') || opening.includes(line)) return -1;
      if (extra < 0) {
        if (k < act || !emitted(k)) return -1;
        extra = k;
      }
    }
  }
  return left.length ? -1 : extra;
}

function patchInputLogTeams(rawInput, formatid, patches) {
  const bySide = new Map();
  for (const [s, i, patch] of patches) {
    let list = bySide.get(s);
    if (!list) bySide.set(s, list = []);
    list.push([i, patch]);
  }
  return rawInput.map((raw) => {
    const line = String(raw).trimEnd();
    const pm = /^>player (p([1-4])) (.*)$/.exec(line);
    if (!pm) return line;
    const s = Number(pm[2]) - 1;
    const list = bySide.get(s);
    if (!list) return line;
    const meta = JSON.parse(pm[3]);
    const team = Teams.unpack(meta.team);
    for (const [i, patch] of list) {
      if (team?.[i]) team[i] = startingForme(formatid, { ...team[i], ...patch });
    }
    return `>player ${pm[1]} ${JSON.stringify({ ...meta, team: Teams.pack(team) })}`;
  });
}

function observedChoicesOf(observed, sets, known) {
  const out = new Map(); // pid -> Map<turn, Set<moveId>>
  const nameToPid = new Map();
  for (const [s, team] of sets.entries()) {
    if (known?.[s]) continue;
    const side = `p${s + 1}`;
    for (const [i, set] of team.entries()) {
      nameToPid.set(`${side}:${set.name || set.species}`, `${side}:${i}`);
    }
  }
  const transformed = new Set();
  let turn = 0;
  for (const raw of observed) {
    if (typeof raw !== 'string') continue;
    const p = raw.split('|');
    if (p[1] === 'turn') { turn = Number(p[2]) || turn + 1; continue; }
    if (['switch', 'drag', 'replace'].includes(p[1])) {
      const pid = nameToPid.get(`${identSide(p[2])}:${identName(p[2])}`);
      if (pid) transformed.delete(pid);
      continue;
    }
    if (p[1] === '-transform') {
      const pid = nameToPid.get(`${identSide(p[2])}:${identName(p[2])}`);
      if (pid) transformed.add(pid);
      continue;
    }
    if (p[1] !== 'move') continue;
    const tags = tagsOfLine(raw);
    if (tags.from) continue;
    const moveId = toID(p[3]);
    if (!moveId || moveId === 'struggle') continue;
    const pid = nameToPid.get(`${identSide(p[2])}:${identName(p[2])}`);
    if (!pid || transformed.has(pid)) continue;
    let byTurn = out.get(pid);
    if (!byTurn) out.set(pid, byTurn = new Map());
    let set = byTurn.get(turn);
    if (!set) byTurn.set(turn, set = new Set());
    set.add(moveId);
  }
  return out;
}

// Without team preview the final >player command runs the opening
// switches itself. Attach guards after both rosters exist, before that
// first switch. With preview, the first >p1/2 choice is still to come.
function beforeImmediateLeads(battle, attach) {
  if (!expandedFormat(battle.format.id) || battle.ruleTable.has('teampreview')) return;
  const start = battle.start;
  battle.start = function (...args) {
    attach();
    return start.apply(this, args);
  };
}

function recordHealth(info, mon) {
  if (!info.seenDamaged && mon.hp < mon.maxhp) info.seenDamaged = true;
  if (!info.seenZeroPP && mon.moveSlots) {
    for (let m = 0; m < mon.moveSlots.length; m++) {
      if (mon.moveSlots[m].pp === 0) { info.seenZeroPP = true; break; }
    }
  }
}

// Collect the same observations on the replay and under each equipment
// change. An observer's own HP and PP reads must stay out of the reads
// attributed to a candidate's effect.
function closedMoveInfo(guardedHealth = null) {
  const readHealth = guardedHealth || recordHealth;
  const moveInfoByPid = new Map();
  const moveInfoByMon = new WeakMap();
  const seenTerrains = new Set();
  let lastTerrain = '', lastWeather = '';
  const moveInfoOf = pid => {
    let info = moveInfoByPid.get(pid);
    if (!info) moveInfoByPid.set(pid, info = emptyMoveInfo());
    return info;
  };
  const pidOfMon = mon => {
    if (!mon?.side) return null;
    const idx = rosterIndexOf(mon);
    return idx >= 0 ? `${mon.side.id}:${idx}` : null;
  };
  const infoOfMon = mon => {
    if (!mon?.side) return null;
    let info = moveInfoByMon.get(mon);
    if (!info) {
      const pid = pidOfMon(mon);
      if (!pid) return null;
      moveInfoByMon.set(mon, info = moveInfoOf(pid));
    }
    return info;
  };
  const recordField = field => {
    if (!field) return;
    if (field.terrain && field.terrain !== lastTerrain) { lastTerrain = field.terrain; seenTerrains.add(`t:${lastTerrain}`); }
    if (field.weather && field.weather !== lastWeather) { lastWeather = field.weather; seenTerrains.add(`w:${lastWeather}`); }
    const pw = field.pseudoWeather;
    if (pw) for (const k in pw) seenTerrains.add(`p:${k}`);
  };
  const recordMonState = (info, mon) => {
    if (!info || !mon) return;
    if (!guardedHealth && mon.isActive) info.lastTurn = mon.battle.turn;
    if (mon.status && !info.seenStatuses.has(mon.status)) info.seenStatuses.add(mon.status);
    const vols = mon.volatiles;
    if (vols) {
      if (vols.confusion) info.seenConfusion = true;
      for (const k in vols) if (!info.seenVolatiles.has(k)) info.seenVolatiles.add(k);
    }
    if (!info.seenNegBoost && mon.boosts) {
      const b = mon.boosts;
      if (b.atk < 0 || b.def < 0 || b.spa < 0 || b.spd < 0 || b.spe < 0 || b.accuracy < 0 || b.evasion < 0) {
        info.seenNegBoost = true;
      }
    }
    if (!info.seenDamaged || !info.seenZeroPP) readHealth(info, mon);
  };
  const attach = (mon, pid) => {
    const info = moveInfoOf(pid);
    moveInfoByMon.set(mon, info);
    const species = p => {
      if (p.species?.num) info.seenNums.add(p.species.num);
      if (p.baseSpecies?.num) info.seenNums.add(p.baseSpecies.num);
    };
    species(mon);
    recordMonState(info, mon);
    for (const method of ['formeChange', 'transformInto']) {
      const change = mon[method];
      if (typeof change !== 'function') continue;
      mon[method] = function (...args) {
        if (method === 'transformInto') info.transformed = true;
        const out = change.apply(this, args);
        species(this);
        return out;
      };
    }
  };
  const watch = (battle, dex = battle.dex) => {
    const onTarget = (t, eventid, effect, relayVar) => {
      const tInfo = t?.side ? infoOfMon(t) : null;
      if (!tInfo) return;
      if (effect?.effectType === 'Move') {
        if (eventid === 'BasePower' || eventid === 'ModifyDamage' || eventid === 'ModifyAtk' || eventid === 'ModifySpA' || eventid === 'ModifyMove') {
          recordMoveEvent(tInfo, 'attack', effect, dex);
        } else if (eventid === 'DamagingHit') {
          recordMoveEvent(tInfo, 'defend', effect, dex);
        } else if (eventid === 'AfterMoveSecondarySelf') {
          if (effect.flags?.sound) tInfo.seenSoundMove = true;
        } else if (eventid === 'TryHit') {
          if (effect.flags?.powder || dex.moves.get(effect.id)?.flags?.powder) tInfo.seenPowder = true;
        }
      }
      if (eventid === 'AfterBoost') {
        if (effect?.id === 'intimidate' || effect?.name === 'Intimidate') tInfo.seenIntimidate = true;
        if (relayVar && typeof relayVar === 'object') {
          for (const k in relayVar) {
            if (relayVar[k] < 0) tInfo.seenNegBoost = true;
            else if (relayVar[k] > 0) seenTerrains.add(`pb:${t.side.id}`);
          }
        }
      } else if (eventid === 'Immunity') {
        const eid = typeof effect === 'string' ? effect : effect?.id;
        if (eid === 'powder' || eid === 'sandstorm' || eid === 'hail') tInfo.seenPowder = true;
      }
      recordMonState(tInfo, t);
    };
    const origRunEvent = battle.runEvent;
    battle.runEvent = function (eventid, target, source, effect, relayVar, onEffect, fastExit) {
      recordField(this.field);
      const sInfo = source?.side ? infoOfMon(source) : null;
      if (sInfo && effect?.effectType === 'Move') {
        if (eventid === 'BasePower' || eventid === 'ModifyDamage' || eventid === 'ModifyAtk' || eventid === 'ModifySpA') {
          recordMoveEvent(sInfo, 'defend', effect, dex);
        } else if (eventid === 'TryPrimaryHit') {
          recordMoveEvent(sInfo, 'attack', effect, dex);
        }
      }
      if (Array.isArray(target)) {
        for (const t of target) onTarget(t, eventid, effect, relayVar);
      } else if (target?.side) onTarget(target, eventid, effect, relayVar);
      if (sInfo) recordMonState(sInfo, source);
      const ret = origRunEvent.call(this, eventid, target, source, effect, relayVar, onEffect, fastExit);
      recordField(this.field);
      if (Array.isArray(target)) {
        for (let ti = 0; ti < target.length; ti++) {
          const t = target[ti];
          if (t?.side) recordMonState(infoOfMon(t), t);
        }
      } else if (target?.side) {
        recordMonState(infoOfMon(target), target);
      }
      return ret;
    };
  };
  const observe = (field, holder) => {
    recordField(field);
    if (holder?.side) recordMonState(infoOfMon(holder), holder);
  };
  return { moveInfoByPid, seenTerrains, moveInfoOf, attach, watch, observe };
}

function baselineClosedReplay(formatid, built, sets, observed, channel, known) {
  const rawInput = (Array.isArray(built.inputLog) ? built.inputLog : String(built.inputLog).split('\n'))
    .map(l => String(l).trimEnd()).filter(l => l.startsWith('>'));
  const lookedByPid = new Map();
  const addLooked = (pid, name) => {
    let s = lookedByPid.get(pid);
    if (!s) lookedByPid.set(pid, s = new Set());
    s.add(name);
  };
  const moves = closedMoveInfo();
  const { moveInfoByPid, seenTerrains } = moves;
  const stream = new BattleStream({ keepAlive: true });
  stream.pushMessage = () => {};
  let dice = [];
  let rawLog = [];
  const rosterMons = new Map();
  let hooked = false;
  let lookups = null;
  const attach = () => {
    hooked = true;
    for (const side of stream.battle.sides) {
      for (const [idx, mon] of side.pokemon.entries()) {
        const pid = `${side.id}:${idx}`;
        rosterMons.set(pid, mon);
        lookups.hookMon(mon, pid);
        moves.attach(mon, pid);
      }
    }
  };
  const cmdRawStart = [];
  for (let ci = 0; ci < rawInput.length; ci++) {
    const line = rawInput[ci];
    cmdRawStart.push(stream.battle?.log?.length || 0);
    stream._write(line);
    if (line.startsWith('>start') && stream.battle) {
      const battle = stream.battle;
      dice = traceDice(battle);
      lookups = installClosedLookups(battle, addLooked, { exactGrounded: true });
      moves.watch(battle);
      const origSingleEventB = battle.singleEvent;
      battle.singleEvent = function (eventid, effect, effectState, target, source, sourceEffect, relayVar, customCallback) {
        moves.observe(this.field, target);
        const ret = origSingleEventB.call(this, eventid, effect, effectState, target, source, sourceEffect, relayVar, customCallback);
        moves.observe(this.field, target);
        return ret;
      };
      beforeImmediateLeads(battle, attach);
    }
    if (!hooked && lookups && stream.battle?.sides?.every(s => s?.pokemon?.length)) attach();
  }
  rawLog = [...(stream.battle?.log || [])];
  const witnessCache = new Map();
  const witnessesFor = (s, i, set, obsHp, everDamaged, maxHpRead = true) => {
    const key = `${s}:${i}:${everDamaged ? obsHp : 'FULL'}:${maxHpRead ? 1 : 0}`;
    if (!witnessCache.has(key)) {
      const battle = stream.battle;
      const mon = rosterMons.get(`p${s + 1}:${i}`) || battle?.sides?.[s]?.pokemon?.find(p => rosterIndexOf(p) === i);
      witnessCache.set(key, battle && mon ? hpBoundaryWitnesses(battle, mon, set, obsHp, everDamaged, maxHpRead) : null);
    }
    return witnessCache.get(key);
  };
  const probeCache = new Map();
  const close = () => { probeCache.clear(); try { stream.destroy?.(); } catch {} };
  const visLines = visibleLinesOf(rawLog, channel);
  const { turns: wantTurns, lineTurn } = visibleByTurn(visLines);
  // The lines the rebuild shares with the replay. Past them the rebuild's
  // choices and dice are not the replay's, so nothing there refutes.
  const wantVis = battleLines(observed.filter(l => typeof l === 'string').map(l => (l.startsWith('|t:|') ? '|t:|' : l)));
  let trustedLen = 0;
  while (trustedLen < visLines.length && trustedLen < wantVis.length && visLines[trustedLen] === wantVis[trustedLen]) trustedLen++;
  // A rated public replay and its simulator witness can differ in
  // pre-turn metadata. Use the same complete comparison as the branch
  // gate, retaining the witness log's indices for every guarded probe.
  if (expandedFormat(formatid) && verifiedReplay(wantVis, visLines).match) trustedLen = visLines.length;
  const baseDice = dice.map(d => ({ ...d, purpose: diePurpose(d) }));
  const observedChoices = observedChoicesOf(observed, sets, known);
  const nameToPid = new Map();
  for (const [s, team] of sets.entries()) {
    const side = `p${s + 1}`;
    for (const [i, set] of team.entries()) {
      nameToPid.set(`${side}:${set.name || set.species}`, `${side}:${i}`);
    }
  }
  const hpBeforeLine = (pid, visIdx) => {
    let everDamaged = false;
    let lastHpStr = null;
    let lastHpVisIdx = -1;
    let lastHpLine = null;
    for (let k = 0; k < visIdx && k < visLines.length; k++) {
      const line = visLines[k];
      const p = line.split('|');
      const kind = p[1];
      if (!['switch', 'drag', 'replace', '-damage', '-heal', '-sethp'].includes(kind)) continue;
      const who = nameToPid.get(`${identSide(p[2])}:${identName(p[2])}`);
      if (who !== pid) continue;
      if (kind === '-damage' || kind === '-sethp') everDamaged = true;
      const hpTok = String((['switch', 'drag', 'replace'].includes(kind) ? p[4] : p[3]) || '').split(' ')[0];
      if (/^\d+\/\d+$/.test(hpTok)) {
        lastHpStr = hpTok;
        lastHpVisIdx = k;
        lastHpLine = line;
      }
    }
    return { everDamaged, lastHpStr, lastHpVisIdx, lastHpLine };
  };
  return { rawInput, rawLog, visLines, trustedLen, wantTurns, lineTurn, baseDice, lookedByPid, moveInfoByPid, seenTerrains, observedChoices, cmdRawStart, hpBeforeLine, nameToPid, witnessesFor, close, sets, probeCache };
}

function hpBoundaryWitnesses(battle, mon, set, obsHp, everDamaged, maxHpRead = true) {
  const training = trainingFor(battle.format.id);
  const hpSpecies = mon.species;
  const startSpecies = battle.dex.species.get(set.species);
  if (hpSpecies.baseStats.hp !== startSpecies.baseStats.hp || mon.maxhp !== mon.baseMaxhp) return null;
  const baseEvs = fullEvs(set.evs);
  const baseIvs = set.ivs || {};
  const ms = [];
  if (hpSpecies.maxHP) {
    ms.push(hpSpecies.maxHP);
  } else if (training.evs) {
    const maxInput = training.ivCap + Math.floor(training.cap / 4);
    for (let v = 0; v <= maxInput; v++) {
      const iv = Math.min(v, training.ivCap);
      const ev = 4 * Math.max(0, v - training.ivCap);
      const M = battle.statModify(hpSpecies.baseStats, { ...set, evs: { ...baseEvs, hp: ev }, ivs: { ...baseIvs, hp: iv } }, 'hp');
      if (!ms.includes(M)) ms.push(M);
    }
  } else {
    for (let v = 0; v < SPAN; v++) {
      const M = battle.statModify(hpSpecies.baseStats, { ...set, evs: { ...baseEvs, hp: v } }, 'hp');
      if (!ms.includes(M)) ms.push(M);
    }
  }
  ms.sort((a, b) => a - b);
  if (!everDamaged) {
    return ms.length > 1 ? [[ms[0], ms[0]], [ms[ms.length - 1], ms[ms.length - 1]]] : [[ms[0], ms[0]]];
  }
  const m = /^(\d+)\/(\d+)$/.exec(String(obsHp || ''));
  if (!m) return null;
  const obsNum = Number(m[1]);
  const obsDen = Number(m[2]);
  if (obsNum <= 0) return null;
  if (obsDen !== 100) return [[obsDen, obsNum]];
  const savedHp = mon.hp;
  const savedMax = mon.maxhp;
  const savedBaseMax = mon.baseMaxhp;
  const matches = [];
  try {
    for (const M of ms) {
      const est = Math.round((M * obsNum) / 100);
      const pad = Math.ceil(M / 100) + 2;
      const lo = Math.max(1, est - pad);
      const hi = Math.min(M, est + pad);
      mon.maxhp = M;
      mon.baseMaxhp = M;
      for (let h = lo; h <= hi; h++) {
        mon.hp = h;
        const shown = String(mon.getHealth().shared || '').split(' ')[0];
        if (shown === obsHp) matches.push([M, h]);
      }
    }
  } finally {
    mon.hp = savedHp;
    mon.maxhp = savedMax;
    mon.baseMaxhp = savedBaseMax;
  }
  if (!matches.length) return null;
  const picked = new Map();
  const add = pair => { if (pair) picked.set(`${pair[0]}:${pair[1]}`, pair); };
  if (!maxHpRead) {
    let minH = matches[0];
    let maxH = matches[0];
    for (const p of matches) {
      if (p[1] < minH[1]) minH = p;
      if (p[1] > maxH[1]) maxH = p;
    }
    add(minH);
    add(maxH);
    return [...picked.values()];
  }
  let minR = matches[0];
  let maxR = matches[0];
  for (const p of matches) {
    if (p[1] / p[0] < minR[1] / minR[0]) minR = p;
    if (p[1] / p[0] > maxR[1] / maxR[0]) maxR = p;
  }
  // Because h <= floor(M / k) <=> h / M <= 1 / k for all integers h, M, k > 0,
  // minR and maxR simultaneously cover every rational fraction threshold
  // (1, 1/2, 1/3, 1/4, ...) alongside extreme maxima (matches[0], matches[-1]).
  add(minR);
  add(maxR);
  add(matches.find(([, h]) => h === 1));
  add(matches[0]);
  add(matches[matches.length - 1]);
  return [...picked.values()];
}

/** Adds every teammate read of `from` to `into`; whether any was new. */
function mergeLooked(into, from) {
  let grew = false;
  for (const [pid, names] of from || []) {
    if (!into.has(pid)) into.set(pid, new Set());
    const set = into.get(pid);
    for (const name of names) if (!set.has(name)) { set.add(name); grew = true; }
  }
  return grew;
}
function mergeSet(into, from) {
  let grew = false;
  for (const v of from || []) if (!into.has(v)) { into.add(v); grew = true; }
  return grew;
}
function mergeMoveInfo(into, from) {
  let grew = false;
  for (const [pid, src] of from || []) {
    let dst = into.get(pid);
    if (!dst) into.set(pid, dst = emptyMoveInfo());
    if (mergeSet(dst.attackTypes, src.attackTypes)) grew = true;
    if (mergeSet(dst.attackCats, src.attackCats)) grew = true;
    if (src.attackVarType && !dst.attackVarType) { dst.attackVarType = true; grew = true; }
    if (src.attackVarCat && !dst.attackVarCat) { dst.attackVarCat = true; grew = true; }
    if (mergeSet(dst.defendTypes, src.defendTypes)) grew = true;
    if (mergeSet(dst.defendCats, src.defendCats)) grew = true;
    if (src.defendVarType && !dst.defendVarType) { dst.defendVarType = true; grew = true; }
    if (src.defendVarCat && !dst.defendVarCat) { dst.defendVarCat = true; grew = true; }
    if (mergeSet(dst.seenNums, src.seenNums)) grew = true;
    if (src.transformed && !dst.transformed) { dst.transformed = true; grew = true; }
    if (mergeSet(dst.seenStatuses, src.seenStatuses)) grew = true;
    if (mergeSet(dst.seenVolatiles, src.seenVolatiles)) grew = true;
    if (src.seenConfusion && !dst.seenConfusion) { dst.seenConfusion = true; grew = true; }
    if (src.seenDamaged && !dst.seenDamaged) { dst.seenDamaged = true; grew = true; }
    if (src.seenZeroPP && !dst.seenZeroPP) { dst.seenZeroPP = true; grew = true; }
    if (src.seenNegBoost && !dst.seenNegBoost) { dst.seenNegBoost = true; grew = true; }
    if (src.seenSoundMove && !dst.seenSoundMove) { dst.seenSoundMove = true; grew = true; }
    if (src.seenIntimidate && !dst.seenIntimidate) { dst.seenIntimidate = true; grew = true; }
    if (src.defendContact && !dst.defendContact) { dst.defendContact = true; grew = true; }
    if (src.attackPunch && !dst.attackPunch) { dst.attackPunch = true; grew = true; }
    if (src.seenPowder && !dst.seenPowder) { dst.seenPowder = true; grew = true; }
  }
  return grew;
}

// Every outcome a die could have shown besides its own: null when they
// cannot be listed (a draw of a fraction), none when it had no other. A
// chance - `random(d) < n` - has one on each side of its threshold.
const dieOthers = d => {
  if (d.from < 0 && d.to < 0) return null;
  const lo = d.to >= 0 ? d.from : 0;
  const hi = d.to >= 0 ? d.to - 1 : d.from - 1;
  if (hi <= lo) return [];
  if (d.chance) return d.chanceNum <= 0 || d.chanceNum > hi ? [] : [d.value < d.chanceNum ? hi : lo];
  return Array.from({ length: hi - lo + 1 }, (_, v) => lo + v).filter(v => v !== d.value);
};

/**
 * A candidate's run, its contradiction held over the dice drawn before the
 * candidate first acted (or locked a choice): each such die is tried at every
 * outcome, and every mix of them. An outcome that shows a line before the act
 * which nothing else could make the replay's (no HP figure, order, hidden stat
 * or die) is one the replay rules out, and is not mixed further; one a later
 * die could still bring back has that die's outcomes tried; any other is
 * alive. The candidate is refuted only if every live run contradicts the
 * replay, and the teammate values each run read, ruled out or not, join the
 * ones its proof tries;
 * past the cap, or on a run read no further, nothing is proved.
 */
function guardedClosedCandidate(formatid, dex, base, candSets, channel, known, targetSide, targetIdx, field, val, extraPatches = [], opts = {}) {
  const canCache = Boolean(base?.probeCache && candSets === base.sets
    && !opts.preForced && !opts.sweptDice && !opts.hpInject && !opts.ohkoBoost && !opts.forceDice?.size);
  const hasWithin = Boolean(opts.within);
  let cacheKey = '';
  if (canCache) {
    cacheKey = `${targetSide}:${targetIdx}:${field}:${toID(val)}|${extraPatches.length ? JSON.stringify(extraPatches) : ''}`;
    const hit = base.probeCache.get(cacheKey);
    if (hit && (hit.hasWithin || !hasWithin || !/(?:pre|post)-dice>/.test(hit.res.why || ''))) {
      count('closed candidate probes reused from cache');
      return hit.res;
    }
  }
  const storeCache = (res) => {
    if (canCache && !res.why?.includes('budget')) {
      const prev = base.probeCache.get(cacheKey);
      if (!prev || (hasWithin && !prev.hasWithin)) {
        if (!prev && base.probeCache.size >= 4096) {
          base.probeCache.delete(base.probeCache.keys().next().value);
        }
        // Retain only the small plain verdict/lookup fields (never `diceTrace`
        // or anything that could keep a destroyed Battle alive).
        const slim = {
          acted: res.acted,
          effectActed: res.effectActed,
          xReadStat: res.xReadStat,
          xDrewRng: res.xDrewRng,
          xReadUnknownMoves: res.xReadUnknownMoves,
          xReadHp: res.xReadHp,
          divIdx: res.divIdx,
          divCmdIdx: res.divCmdIdx,
          contradicted: res.contradicted,
          kind: res.kind,
          turn: res.turn,
          refusedTurn: res.refusedTurn,
          expected: res.expected,
          actual: res.actual,
          ours: res.ours,
          why: res.why,
          otherLooked: res.otherLooked,
          otherMoveInfo: res.otherMoveInfo,
          seenTerrains: res.seenTerrains,
          targetLooked: res.targetLooked,
          targetMoveInfo: res.targetMoveInfo,
        };
        base.probeCache.set(cacheKey, { hasWithin, res: slim });
      }
    }
    return res;
  };
  const top = guardedClosedCandidateRun(formatid, dex, base, candSets, channel, known, targetSide, targetIdx, field, val, extraPatches, opts);
  // A run inside another's sweep is covered by that sweep.
  if (!top.contradicted || opts.preForced || opts.sweptDice || opts.hpInject) return storeCache(top);
  const cap = hasWithin ? 512 : 64;
  const unproved = why => storeCache({ ...top, contradicted: false, why, otherLooked: new Map() });
  const actOf = r => (r.kind === 'choice' ? r.actRawChoice : r.actRawLine);
  const actMoveOf = r => (r.kind === 'choice' ? r.actUseMoveChoice : r.actUseMoveLine);
  let runs = 0;
  // What the teammates' handlers were asked on every live run: a proof over
  // their values tries each value one of them reads.
  const looked = new Map([...top.otherLooked].map(([pid, names]) => [pid, new Set(names)]));
  const moveInfos = new Map();
  mergeMoveInfo(moveInfos, top.otherMoveInfo);
  const terrains = new Set(top.seenTerrains || []);
  const stack = [{ forced: new Map(opts.forceDice || []), res: top, fromSeq: 0 }];
  while (stack.length) {
    const { forced, res, fromSeq } = stack.pop();
    const actRaw = actOf(res);
    const actMove = actMoveOf(res);
    for (let seq = fromSeq; seq < res.diceTrace.length; seq++) {
      const d = res.diceTrace[seq];
      if (d.mark.at >= actRaw || forced.has(seq)) continue;
      // A visible damage roll (no Substitute) whose target's HP is exact in
      // this view, or from an earlier move outside the candidate's own act,
      // only shifts damage amounts already constrained by the replay (and by
      // hpBoundaryWitnesses when the candidate reads its own HP).
      if (d.deadQuickClaw && !res.anyQuickClawEver) {
        for (const pid of d.deadQuickClaw) {
          let s = looked.get(pid);
          if (!s) looked.set(pid, s = new Set());
          s.add('#item:quickclaw');
        }
        continue;
      }
      if (d.isDamageRoll && !d.hitSub && (d.exactTarget || (d.useMoveId > 0 && d.useMoveId !== actMove))) continue;
      const others = dieOthers(d);
      if (others === null) return unproved(`pre-act-fraction (${diePurpose(d)}@${d.mark.at})`);
      for (const v of others) {
        if (++runs > cap) return unproved(`pre-dice>${cap} (acted at ${actOf(top)})`);
        if (opts.within && !opts.within()) return unproved('pre-dice budget');
        const fd = new Map([...forced, [seq, v]]);
        const preEv = eventsNow();
        const alt = guardedClosedCandidateRun(formatid, dex, base, candSets, channel, known, targetSide, targetIdx, field, val, extraPatches, { ...opts, forceDice: fd, preForced: true });
        count('closed runs before the act, dice forced events', eventsNow() - preEv);
        // A branch the replay rules out was ruled out on the teammate values
        // it read: another of theirs could keep it.
        if (alt.preDiv) {
          mergeLooked(looked, alt.otherLooked);
          mergeMoveInfo(moveInfos, alt.otherMoveInfo);
          mergeSet(terrains, alt.seenTerrains);
        }
        if (alt.preDiv === 'proved') continue;
        // Shown otherwise before the act, but a later die's outcome could
        // bring the replay's line back: those outcomes are tried.
        if (alt.preDiv === 'die') { stack.push({ forced: fd, res: alt, fromSeq: seq + 1 }); continue; }
        if (!alt.contradicted) return unproved(`pre-dice-alt (${diePurpose(d)}@${d.mark.at}=${v}: ${alt.why})`);
        if (top.ours && !alt.ours) return unproved(`pre-dice-alt not the candidate's line (${diePurpose(d)}@${d.mark.at}=${v})`);
        mergeLooked(looked, alt.otherLooked);
        mergeMoveInfo(moveInfos, alt.otherMoveInfo);
        mergeSet(terrains, alt.seenTerrains);
        stack.push({ forced: fd, res: alt, fromSeq: seq + 1 });
      }
    }
  }
  if (runs) count('closed pre-act dice runs', runs);
  return storeCache({ ...top, otherLooked: looked, otherMoveInfo: moveInfos, seenTerrains: terrains });
}

function guardedClosedCandidateRun(formatid, dex, base, candSets, channel, known, targetSide, targetIdx, field, val, extraPatches = [], opts = {}) {
  const targetPid = `p${targetSide + 1}:${targetIdx}`;
  const isAbility = field === 'ability';
  const effectObj = val ? (isAbility ? dex.abilities.get(val) : dex.items.get(val)) : null;
  const patchedInput = patchInputLogTeams(base.rawInput, formatid, [[targetSide, targetIdx, { [field]: val }], ...extraPatches]);

  let effectTransferred = false;
  let anyQuickClawEver = false;
  let quietEquip = 0;
  // Scope candidate tracking to `capturedMon` (and effects it sourced) until
  // its equipment changes or another Pokemon gains `effectObj.id`, so another
  // holder of the same item/ability does not anchor `actedAt` early or taint
  // `ourDepth` reads.
  const isOurs = (ef, holder, st = null, source = null) => {
    if (!effectObj || !ef) return false;
    const direct = ef.id === effectObj.id && (ef.effectType === effectObj.effectType || ef.effectType === 'Condition');
    const vol = holder?.volatiles?.[ef.id];
    const fromVol = vol?.sourceEffect?.id === effectObj.id;
    if (!direct && !fromVol) return false;
    if (!capturedMon || effectTransferred) return true;
    if (!holder || !holder.side) return true;
    if (holder === capturedMon || source === capturedMon || st?.source === capturedMon) return true;
    if (fromVol && (!vol.source || vol.source === capturedMon)) return true;
    return false;
  };
  let ourDepth = 0;
  let extraDepth = 0;
  let extraTouched = false;
  const extraTargets = opts.sweptDice && extraPatches.length
    ? extraPatches.flatMap(([ps, pi, patch]) => Object.entries(patch)
      .filter(([k, v]) => (k === 'ability' || k === 'item') && toID(v))
      .map(([k, v]) => ({ pid: `p${ps + 1}:${pi}`, kind: k === 'ability' ? 'Ability' : 'Item', id: toID(v) })))
    : null;
  const isExtraHandler = (ef, holder) => {
    if (!extraTargets?.length || !ef || !holder?.side) return false;
    const hpid = `${holder.side.id}:${rosterIndexOf(holder)}`;
    return extraTargets.some(e => e.pid === hpid && ef.id === e.id && (ef.effectType === e.kind || ef.effectType === 'Condition'));
  };
  let aliveCheckDepth = 0;
  let acted = false;
  let effectActed = false;
  // Whether a handler of the candidate started or ended a volatile or
  // disabled a move (a choice lock): it prints nothing and plays alike
  // until a choice is refused, which it then explains.
  let lockActed = false;
  let holderActed = false;
  // Persistent locks (volatiles like choicelock) anchor at their first write;
  // per-request move disables (Assault Vest) are recomputed fresh each turn
  // and only affect a turn whose choice is refused.
  let volatileLockAt = Infinity;
  let disableLockAt = Infinity;
  let volatileLockMoveId = 0;
  let disableLockMoveId = 0;
  let actedAt = Infinity;
  let actUseMoveId = 0;
  let actedEventIdx = Infinity;
  let useMoveSeq = 0;
  let curUseMoveId = 0;
  const markActed = (battle, atLog = battle?.log?.length ?? 0, atEv = oeAt.length) => {
    // A nested handler can finish first, after its caller already wrote
    // a line. Include the outer call's dice and lookup interval too.
    if (!acted || atLog < actedAt || (atLog === actedAt && atEv < actedEventIdx)) {
      actedAt = atLog;
      actedEventIdx = atEv;
      actUseMoveId = curUseMoveId;
    }
    acted = true;
    effectActed = true;
  };
  let xDrewRng = false;
  let xReadStat = false;
  // Each read of a hidden-side Pokemon's stat: where in the log, whether the
  // candidate had acted by its end, and which stat. The replay was rebuilt on
  // one spread each, and a read another spread could change cannot let the
  // line after it refute the candidate: any read once the candidate acted
  // (Choice Scarf acts inside the Speed read), and any other stat read in the
  // candidate's turn before it acted, as a damage calculation reads the attack
  // before Adaptability's STAB. A Speed read before the act only orders what
  // follows, and a difference in order is set aside on its own.
  const hiddenStatReads = [];
  const unknownHpEvents = [];
  let xReadUnknownMoves = false;
  const xReadHp = new Set();
  const xReadMaxHp = new Set();
  const oeAt = [];
  const oePid = [];
  const oeName = [];
  const oeInside = [];
  const ourLines = [];
  let curBattle = null;
  // Every name Showdown asked the holder's handlers for, its own field's
  // reads included.
  const targetLooked = new Set();
  const moves = closedMoveInfo((info, mon) => {
    aliveCheckDepth++;
    try { recordHealth(info, mon); } finally { aliveCheckDepth--; }
  });
  const { moveInfoByPid: otherMoveInfo, seenTerrains } = moves;
  const targetMoveInfo = moves.moveInfoOf(targetPid);
  const addOtherLooked = (pid, name) => {
    if (pid === targetPid) {
      targetLooked.add(name);
      if ((isAbility && name.startsWith('#ability:')) || (!isAbility && name.startsWith('#item:'))) return;
    }
    oeAt.push(curBattle ? curBattle.log.length : 0);
    oePid.push(pid);
    oeName.push(name);
    oeInside.push(ourDepth > 0);
  };
  const scopedOtherLooked = (fromEvIdx, toAt, onlyInside = false) => {
    const out = new Map();
    const len = oeAt.length;
    for (let k = 0; k < len; k++) {
      if (oeAt[k] > toAt) continue;
      if (!oeInside[k] && (onlyInside || k < fromEvIdx)) continue;
      const pid = oePid[k];
      let s = out.get(pid);
      if (!s) out.set(pid, s = new Set());
      s.add(oeName[k]);
    }
    return out;
  };

  const stream = new BattleStream({ keepAlive: true });
  const chunks = [];
  stream.pushMessage = (t, data) => {
    const s = String(data || '');
    if (s.includes('|error|[Unavailable choice]') || s.includes('|error|[Invalid choice]')) chunks.push(s);
  };
  let dice = [];
  let hookedMons = false;
  let lookups = null;
  let rawLog = [];
  let refusedTurn = -1;
  let refusedMoveDisabled = false;
  let divCmdIdx = -1;
  let capturedMon = null;
  let inGetDamage = 0;
  let inRandomizer = 0;
  const damageTargetStack = [];
  const pendingDamageReads = [];
  const pendingDamageDice = [];
  const secStack = [];
  const forceDice = opts.forceDice || null;
  const hpInject = opts.hpInject || null;
  const ohkoBoost = opts.ohkoBoost || null;
  let hpInjected = false;

  const cmdRawStart = [];
  let applyForced = null;
  let checkedVis = 0;
  let stoppedAt = -1;
  const attach = () => {
    hookedMons = true;
    const battle = stream.battle;
    capturedMon = battle.sides[targetSide]?.pokemon?.[targetIdx] || null;
    for (const [sIdx, side] of battle.sides.entries()) {
      const origAllies = side.allies;
      side.allies = function (...a) {
        aliveCheckDepth++;
        try { return origAllies.apply(this, a); } finally { aliveCheckDepth--; }
      };
      const origFoes = side.foes;
      side.foes = function (...a) {
        aliveCheckDepth++;
        try { return origFoes.apply(this, a); } finally { aliveCheckDepth--; }
      };
      const sideUnknown = !known?.[sIdx];
      for (const [mIdx, p] of side.pokemon.entries()) {
        const pid = `${side.id}:${mIdx}`;
        const isTarget = p === capturedMon;
        lookups.hookMon(p, pid);
        moves.attach(p, pid);
        if (p.item === 'quickclaw') anyQuickClawEver = true;
        if (effectObj || battle.gen <= 3) {
          const watchPropEq = (prop, trackTransfer, trackQc) => {
            const propDesc = Object.getOwnPropertyDescriptor(p, prop);
            if (!propDesc) return;
            let curVal = 'value' in propDesc ? propDesc.value : undefined;
            Object.defineProperty(p, prop, {
              configurable: true, enumerable: propDesc.enumerable,
              get() { return 'get' in propDesc ? propDesc.get.call(this) : curVal; },
              set(v) {
                if (!quietEquip) {
                  if (trackQc && toID(v) === 'quickclaw') anyQuickClawEver = true;
                  if (trackTransfer && effectObj && (isTarget || toID(v) === effectObj.id)) effectTransferred = true;
                }
                if ('set' in propDesc) propDesc.set.call(this, v);
                else curVal = v;
              },
            });
          };
          if (effectObj && isAbility) {
            watchPropEq('ability', true, false);
            if (battle.gen <= 3) watchPropEq('item', false, true);
          } else {
            watchPropEq('item', Boolean(effectObj), battle.gen <= 3);
          }
          if (effectObj) {
            const origTransform = p.transformInto;
            if (typeof origTransform === 'function') {
              p.transformInto = function (target, ...tArgs) {
                if (isTarget || target === capturedMon) effectTransferred = true;
                return origTransform.call(this, target, ...tArgs);
              };
            }
          }
        }
        const origHasItem = p.hasItem;
        p.hasItem = function (item) {
          const ids = Array.isArray(item) ? item.map(toID) : (item ? [toID(item)] : []);
          if (isTarget && !isAbility && effectObj && ourDepth === 0 && ids.includes(effectObj.id)) markActed(battle);
          if (extraTargets?.some(e => e.pid === pid && e.kind === 'Item' && ids.includes(e.id))) extraTouched = true;
          return origHasItem.call(this, item);
        };
        const origHasAbil = p.hasAbility;
        p.hasAbility = function (ability) {
          const ids = Array.isArray(ability) ? ability.map(toID) : (ability ? [toID(ability)] : []);
          if (isTarget && isAbility && effectObj && ids.includes(effectObj.id)) markActed(battle);
          if (extraTargets?.some(e => e.pid === pid && e.kind === 'Ability' && ids.includes(e.id))) extraTouched = true;
          return origHasAbil.call(this, ability);
        };
        const origGrounded = p.isGrounded;
        p.isGrounded = function (neg = false) {
          const withVal = origGrounded.call(this, neg);
          if (extraTargets?.some(e => e.pid === pid)) extraTouched = true;
          if (isTarget && effectObj && !isAbility) {
            const withoutVal = lookups.quietly(() => {
              const saved = this.item;
              quietEquip++;
              this.item = '';
              try { return origGrounded.call(this, neg); } finally { this.item = saved; quietEquip--; }
            });
            if (withVal !== withoutVal) markActed(battle);
          }
          return withVal;
        };
        for (const mName of ['addVolatile', 'removeVolatile', 'setStatus', 'cureStatus', 'clearStatus', 'eatItem', 'useItem', 'setItem', 'setAbility']) {
          const origM = p[mName];
          if (typeof origM !== 'function') continue;
          p[mName] = function (...mArgs) {
            aliveCheckDepth++;
            try { return origM.apply(this, mArgs); } finally { aliveCheckDepth--; }
          };
        }
        if (sideUnknown) {
          for (const mName of ['calculateStat', 'getStat']) {
            const origM = p[mName];
            p[mName] = function (...mArgs) {
              if (ourDepth > 0) xReadStat = true;
              if (extraDepth > 0) extraTouched = true;
              const value = origM.apply(this, mArgs);
              if (ourDepth === 0) {
                const entry = [battle.log.length, acted, toID(mArgs[0]), false];
                if (inGetDamage > 0 && mName === 'calculateStat') {
                  entry[3] = !damageTargetStack.at(-1)?.volatiles?.substitute;
                  pendingDamageReads.push(entry);
                } else {
                  hiddenStatReads.push(entry);
                }
              }
              return value;
            };
          }
          for (const hpProp of ['hp', 'maxhp', 'baseMaxhp']) {
            const desc = Object.getOwnPropertyDescriptor(p, hpProp);
            if (!desc || !('value' in desc)) continue;
            let cur = desc.value;
            Object.defineProperty(p, hpProp, {
              configurable: true, enumerable: desc.enumerable,
              get() {
                if (ourDepth > 0 && aliveCheckDepth === 0) {
                  xReadHp.add(pid);
                  if (hpProp !== 'hp') xReadMaxHp.add(pid);
                } else if (extraDepth > 0 && aliveCheckDepth === 0) {
                  extraTouched = true;
                } else if (ourDepth === 0 && aliveCheckDepth === 0 && hpProp !== 'hp') {
                  unknownHpEvents.push(battle.log.length);
                }
                return cur;
              },
              set(v) { cur = v; },
            });
          }
          if (!isTarget) {
            const msDesc = Object.getOwnPropertyDescriptor(p, 'moveSlots');
            if (msDesc && 'value' in msDesc) {
              let msCur = msDesc.value;
              Object.defineProperty(p, 'moveSlots', {
                configurable: true, enumerable: msDesc.enumerable,
                get() { if (ourDepth > 0 && aliveCheckDepth === 0) xReadUnknownMoves = true; if (extraDepth > 0 && aliveCheckDepth === 0) extraTouched = true; return msCur; },
                set(v) { msCur = v; },
              });
            }
          }
        }
      }
    }
  };
  // Each move line Showdown stopped editing, with the log's length then; and
  // whether it took a line out, which moves every later index.
  const moveLineFinal = new Map();
  let logSpliced = false;
  let readAll = false;
  let stoppedAfterAct = false;
  let prevCheckedLogLen = 0;
  try {
    for (let ci = 0; ci < patchedInput.length; ci++) {
      const line = patchedInput[ci];
      const chunksBefore = chunks.length;
      cmdRawStart.push(stream.battle?.log?.length || 0);
      if (hpInject && !hpInjected && hpInject.beforeCmdIdx === ci && capturedMon) {
        capturedMon.maxhp = hpInject.M;
        capturedMon.baseMaxhp = hpInject.M;
        capturedMon.hp = hpInject.h;
        hpInjected = true;
      }
      stream._write(line);
      // A pin the input log sets later must not replace a forced die.
      applyForced?.();
      if (line.startsWith('>start') && stream.battle) {
        const battle = stream.battle;
        curBattle = battle;
        dice = traceDice(battle);
        // The one interceptor traces every draw, across a `>reseed`, which
        // replaces the generator: a die is forced through its pins, by the
        // draw's ordinal, and read back off its trace.
        const rngState = battle.__rng;
        const pushDie = dice.push;
        dice.push = function (...rows) {
          if (ourDepth > 0) xDrewRng = true;
          if (extraDepth > 0) extraTouched = true;
          if (inGetDamage > 0 && inRandomizer > 0) {
            const dmgTarget = damageTargetStack.at(-1);
            const hitSub = Boolean(dmgTarget?.volatiles?.substitute);
            const exactTarget = Boolean(dmgTarget?.side && (channel === 3 || (channel > 0 && dmgTarget.side.n === channel - 1)));
            for (const row of rows) {
              row.isDamageRoll = true;
              row.hitSub = hitSub;
              row.exactTarget = exactTarget;
              row.useMoveId = curUseMoveId;
              pendingDamageDice.push(row);
            }
          }
          const secFrame = secStack.at(-1);
          if (secFrame && secFrame.inHit === 0) {
            for (const row of rows) {
              if (row.from === 100 && row.to === -1 && !row.chance) {
                if (secFrame.selfChance !== undefined) {
                  row.chance = true;
                  row.chanceNum = Math.ceil(secFrame.selfChance);
                } else if (secFrame.list) {
                  const sec = secFrame.list[secFrame.idx++];
                  if (sec) {
                    const overflow = Boolean((sec.boosts || sec.self) && battle.gen <= 8);
                    const rawChance = typeof sec.chance === 'undefined' ? 100 : (overflow ? sec.chance % 256 : sec.chance);
                    row.chance = true;
                    row.chanceNum = Math.ceil(rawChance);
                  }
                }
              }
            }
          }
          return pushDie.apply(this, rows);
        };
        // Showdown edits the last move line after writing it (`attrLastMove`,
        // `retargetLastMove`: a `[miss]` after the accuracy roll) until the
        // move finishes or the next move line takes its place, and can take an
        // animation line out.
        let moveLine = battle.lastMoveLine;
        Object.defineProperty(battle, 'lastMoveLine', {
          configurable: true, enumerable: true,
          get() { return moveLine; },
          set(v) {
            if (moveLine >= 0 && v !== moveLine) {
              if (v < 0 || this.log.length <= moveLine) logSpliced = true;
              else if (!moveLineFinal.has(moveLine)) moveLineFinal.set(moveLine, this.log.length);
            }
            moveLine = v;
          },
        });
        const origUseMove = battle.actions.useMove;
        battle.actions.useMove = function (...args) {
          const prev = curUseMoveId;
          curUseMoveId = ++useMoveSeq;
          try { return origUseMove.apply(this, args); } finally {
            curUseMoveId = prev;
            if (prev === 0 && moveLine >= 0 && !moveLineFinal.has(moveLine) && battle.log.length > moveLine) {
              moveLineFinal.set(moveLine, battle.log.length);
            }
          }
        };
        const origSecondaries = battle.actions.secondaries;
        battle.actions.secondaries = function (...args) {
          secStack.push({ list: null, idx: 0, inHit: 0 });
          try { return origSecondaries.apply(this, args); } finally { secStack.pop(); }
        };
        const origSelfDrops = battle.actions.selfDrops;
        battle.actions.selfDrops = function (targets, source, move, moveData, ...rest) {
          const selfChance = typeof moveData?.self?.chance === 'undefined' ? 100 : moveData.self.chance;
          secStack.push({ selfChance, inHit: 0 });
          try { return origSelfDrops.call(this, targets, source, move, moveData, ...rest); } finally { secStack.pop(); }
        };
        const origMoveHit = battle.actions.moveHit;
        battle.actions.moveHit = function (...args) {
          const top = secStack.at(-1);
          if (top) top.inHit++;
          try { return origMoveHit.apply(this, args); } finally { if (top) top.inHit--; }
        };
        const origGetDamage = battle.actions.getDamage;
        battle.actions.getDamage = function (source, target, ...rest) {
          inGetDamage++;
          damageTargetStack.push(target);
          try { return origGetDamage.call(this, source, target, ...rest); } finally {
            damageTargetStack.pop();
            inGetDamage--;
            if (inGetDamage === 0) {
              const endAt = battle.log.length;
              while (pendingDamageReads.length) {
                const entry = pendingDamageReads.pop();
                entry[0] = endAt;
                hiddenStatReads.push(entry);
              }
              while (pendingDamageDice.length) {
                pendingDamageDice.pop().damageEndAt = endAt;
              }
            }
          }
        };
        const origRandomizer = battle.randomizer;
        battle.randomizer = function (...args) {
          inRandomizer++;
          try { return origRandomizer.apply(this, args); } finally { inRandomizer--; }
        };
        if (battle.gen <= 3) {
          let qcVal = battle.quickClawRoll;
          let lastQcDie = null;
          const qcFrom = battle.gen === 2 ? 256 : 5;
          const noteQcActive = (d) => {
            for (let si = 0; si < battle.sides.length; si++) {
              const s = battle.sides[si];
              if (known?.[si] || !s?.active) continue;
              for (const p of s.active) if (p) d.deadQuickClaw.add(`${s.id}:${rosterIndexOf(p)}`);
            }
          };
          Object.defineProperty(battle, 'quickClawRoll', {
            configurable: true, enumerable: true,
            get() {
              if (lastQcDie) noteQcActive(lastQcDie);
              return qcVal;
            },
            set(v) {
              qcVal = v;
              lastQcDie = null;
              const d = dice[dice.length - 1];
              if (d && !d.qcTagged && d.chance && d.from === qcFrom && d.to === -1 && d.mark.at === battle.log.length) {
                d.qcTagged = true;
                d.deadQuickClaw = new Set();
                noteQcActive(d);
                lastQcDie = d;
              }
            },
          });
        }
        for (const mName of ['damage', 'directDamage', 'heal']) {
          const origFn = battle[mName];
          if (typeof origFn !== 'function') continue;
          battle[mName] = function (...args) {
            unknownHpEvents.push(battle.log.length);
            return origFn.apply(this, args);
          };
        }
        if (forceDice) {
          const firstOrd = rngState.draws - dice.length;
          applyForced = () => {
            if (!rngState.pins) rngState.pins = new Map();
            for (const [k, v] of forceDice) if (k >= dice.length) rngState.pins.set(firstOrd + k, v);
          };
          applyForced();
        }
        if (hpInject?.afterHpLine) {
          const origAdd = battle.add;
          battle.add = function (...args) {
            const res = origAdd.apply(this, args);
            if (!hpInjected && capturedMon && args[0] === hpInject.afterHpKind) {
              const visNow = visibleLinesOf(this.log, channel);
              if (visNow.length - 1 >= hpInject.afterHpVisIdx && visNow[hpInject.afterHpVisIdx] === hpInject.afterHpLine) {
                capturedMon.maxhp = hpInject.M;
                capturedMon.baseMaxhp = hpInject.M;
                capturedMon.hp = hpInject.h;
                hpInjected = true;
              }
            }
            return res;
          };
        }
        if (ohkoBoost) {
          const origSpread = battle.spreadDamage;
          battle.spreadDamage = function (amounts, targets, ...rest) {
            if (capturedMon && Array.isArray(targets) && targets.includes(capturedMon) && capturedMon.hp === capturedMon.maxhp) {
              const idx = targets.indexOf(capturedMon);
              if (typeof amounts[idx] === 'number' && amounts[idx] > 0 && amounts[idx] < capturedMon.maxhp) {
                amounts[idx] = capturedMon.maxhp;
              }
            }
            return origSpread.call(this, amounts, targets, ...rest);
          };
        }
        // What Showdown asks the equipment for: the baseline's instrumentation.
        lookups = installClosedLookups(battle, addOtherLooked, { exactGrounded: true });
        moves.watch(battle, dex);
        const origFind = battle.findPokemonEventHandlers;
        battle.findPokemonEventHandlers = function (pokemon, callbackName, getKey) {
          const list = origFind.call(this, pokemon, callbackName, getKey);
          if (callbackName === 'onTakeItem' || !effectObj) return list;
          for (const h of list) {
            if (extraTargets && isExtraHandler(h.effect, h.effectHolder) && !h.__extraWrapped) {
              h.__extraWrapped = true;
              if (typeof h.callback !== 'function') { extraTouched = true; }
              else {
                const origEx = h.callback;
                h.callback = function (...exArgs) {
                  const modB = battle.event?.modifier;
                  const logB = battle.log.length;
                  extraDepth++;
                  let ret;
                  try { ret = origEx.apply(this, exArgs); } finally { extraDepth--; }
                  if (battle.event?.modifier !== modB || battle.log.length !== logB
                    || (ret !== undefined && (typeof ret === 'boolean' || ret === null || !exArgs.length || ret !== exArgs[0]))) {
                    extraTouched = true;
                  }
                  return ret;
                };
              }
            }
            if (!isOurs(h.effect, h.effectHolder, h.state) || h.__closedWrapped) continue;
            h.__closedWrapped = true;
            if (typeof h.callback !== 'function') { markActed(battle, battle.log.length, oeAt.length); continue; }
            const origCb = h.callback;
            h.callback = function (...callArgs) {
              const modBefore = battle.event?.modifier;
              const logBefore = battle.log.length;
              const evBefore = oeAt.length;
              const trapBefore = callArgs[0]?.side ? `${callArgs[0].trapped}|${callArgs[0].maybeTrapped}` : null;
              const snaps = callArgs.map(a => (a && typeof a === 'object' && !a.sides && !a.side && !a.pokemon ? snapPlain(a) : null));
              const readMovesBefore = xReadUnknownMoves;
              const volSnaps = callArgs.map(a => (a?.side && a.moveSlots ? snapVolatiles(a) : null));
              const disSnaps = callArgs.map(a => (a?.side && a.moveSlots ? snapDisabled(a) : null));
              xReadUnknownMoves = readMovesBefore;
              ourDepth++;
              let ret;
              try { ret = origCb.apply(this, callArgs); } finally { ourDepth--; }
              if (capturedMon && h.effectHolder === capturedMon && battle.log.length > logBefore) ourLines.push([logBefore, battle.log.length]);
              const readMovesAfter = xReadUnknownMoves;
              const volChanged = volSnaps.some((s, idx) => s !== null && snapVolatiles(callArgs[idx]) !== s);
              const disChanged = disSnaps.some((s, idx) => s !== null && snapDisabled(callArgs[idx]) !== s);
              xReadUnknownMoves = readMovesAfter;
              if (battle.event?.modifier !== modBefore || battle.log.length !== logBefore
                || (ret !== undefined && (typeof ret === 'boolean' || ret === null || !callArgs.length || ret !== callArgs[0]))
                || (trapBefore !== null && `${callArgs[0].trapped}|${callArgs[0].maybeTrapped}` !== trapBefore)
                || snaps.some((s, idx) => s !== null && snapPlain(callArgs[idx]) !== s)) {
                markActed(battle, logBefore, evBefore);
                if (capturedMon && h.effectHolder === capturedMon) holderActed = true;
              }
              if ((volChanged || disChanged) && capturedMon && h.effectHolder === capturedMon) {
                lockActed = true;
                if (volChanged && logBefore < volatileLockAt) { volatileLockAt = logBefore; volatileLockMoveId = curUseMoveId; }
                if (!volChanged) { disableLockAt = logBefore; disableLockMoveId = curUseMoveId; }
              }
              return ret;
            };
          }
          return list;
        };
        const origRunEvent = battle.runEvent;
        battle.runEvent = function (a0, a1, a2, a3, a4, a5, a6) {
          const savedAlive = aliveCheckDepth;
          aliveCheckDepth = 0;
          try {
            const ret = origRunEvent.call(this, a0, a1, a2, a3, a4, a5, a6);
            const top = secStack.at(-1);
            if (top && top.inHit === 0 && top.selfChance === undefined && a0 === 'ModifySecondaries') {
              top.list = Array.isArray(ret) ? ret : null;
              top.idx = 0;
            }
            return ret;
          } finally { aliveCheckDepth = savedAlive; }
        };
        const origBoost = battle.boost;
        battle.boost = function (...args) {
          aliveCheckDepth++;
          try { return origBoost.apply(this, args); } finally { aliveCheckDepth--; }
        };
        const origSingle = battle.singleEvent;
        battle.singleEvent = function (eventid, effect, state, target, source, sourceEffect, relayVar, customCallback) {
          const savedAlive = aliveCheckDepth;
          aliveCheckDepth = 0;
          try {
            const holder = target?.side ? target : state?.target;
            moves.observe(this.field, holder);
            const hasHandler = (customCallback ?? effect?.[`on${eventid}`]) !== undefined;
            if (!effectObj || !hasHandler || !isOurs(effect, holder, state, source) || eventid === 'TakeItem') {
              const ret = origSingle.call(this, eventid, effect, state, target, source, sourceEffect, relayVar, customCallback);
              moves.observe(this.field, holder);
              return ret;
            }
            const modBefore = battle.event?.modifier;
            const logBefore = battle.log.length;
            const evBefore = oeAt.length;
            const trapBefore = target?.side ? `${target.trapped}|${target.maybeTrapped}` : null;
            const expectedRet = relayVar === undefined ? true : relayVar;
            const readMovesBefore = xReadUnknownMoves;
            const volBefore = target?.side && target.moveSlots ? snapVolatiles(target) : null;
            const disBefore = target?.side && target.moveSlots ? snapDisabled(target) : null;
            xReadUnknownMoves = readMovesBefore;
            ourDepth++;
            let ret;
            try { ret = origSingle.call(this, eventid, effect, state, target, source, sourceEffect, relayVar, customCallback); } finally { ourDepth--; }
            moves.observe(this.field, holder);
            if (capturedMon && holder === capturedMon && battle.log.length > logBefore) ourLines.push([logBefore, battle.log.length]);
            const readMovesAfter = xReadUnknownMoves;
            const volChanged = volBefore !== null && snapVolatiles(target) !== volBefore;
            const disChanged = disBefore !== null && snapDisabled(target) !== disBefore;
            xReadUnknownMoves = readMovesAfter;
            if (battle.event?.modifier !== modBefore || battle.log.length !== logBefore || ret !== expectedRet
              || (trapBefore !== null && `${target.trapped}|${target.maybeTrapped}` !== trapBefore)) {
              markActed(battle, logBefore, evBefore);
              if (capturedMon && holder === capturedMon) holderActed = true;
            }
            if ((volChanged || disChanged) && capturedMon && holder === capturedMon) {
              lockActed = true;
              if (volChanged) volatileLockAt = Math.min(volatileLockAt, logBefore);
              else disableLockAt = logBefore;
            }
            return ret;
          } finally {
            aliveCheckDepth = savedAlive;
          }
        };
        beforeImmediateLeads(battle, attach);
      }
      if (!hookedMons && stream.battle?.sides?.every(s => s?.pokemon?.length)) attach();
      // Check for Unavailable choice right after submitting a choice command!
      if (chunks.length > chunksBefore) {
        const battle = stream.battle;
        refusedTurn = battle?.turn ?? -1;
        divCmdIdx = ci;
        const confirmed = base.observedChoices.get(targetPid)?.get(refusedTurn);
        if (confirmed?.size && capturedMon && battle?.sides?.[targetSide]?.activeRequest?.active) {
          const pos = battle.sides[targetSide].active.indexOf(capturedMon);
          const reqMoves = pos >= 0 ? battle.sides[targetSide].activeRequest.active[pos]?.moves : null;
          // When every move is disabled Showdown replaces the request's
          // move list. The underlying slot still names what disabled it.
          if (reqMoves && [...confirmed].some(mid => reqMoves.some(rm => toID(rm.id || rm.move) === mid && rm.disabled)
            || (lockActed && effectObj && !reqMoves.some(rm => toID(rm.id || rm.move) === mid)
              && capturedMon.moveSlots.some(m => m.id === mid && m.disabled === true && m.disabledSource === effectObj.name)))) {
            refusedMoveDisabled = true;
          }
        }
        break;
      }
      // A run with forced dice that shows otherwise before the candidate
      // acted is read no further: whether the replay rules it out is read
      // off that line below.
      if (opts.preForced && !acted && volatileLockAt === Infinity && disableLockAt === Infinity && stream.battle) {
        const battle = stream.battle;
        const vis = visibleLinesOf(battle.log, channel);
        for (; checkedVis < vis.length; checkedVis++) {
          if (vis[checkedVis] === base.visLines[checkedVis]) continue;
          // A move line Showdown can still amend is read again once it stops.
          const open = battle.lastMoveLine;
          if (open >= 0 && !moveLineFinal.has(open) && visibleLinesOf(battle.log.slice(0, open), channel).length === checkedVis) break;
          stoppedAt = checkedVis;
          break;
        }
        if (stoppedAt >= 0) break;
      } else if (acted && stream.battle && ci + 1 < patchedInput.length && stream.battle.log.length !== prevCheckedLogLen
        && (!forceDice || [...forceDice.keys()].every(k => k < dice.length))) {
        const battle = stream.battle;
        prevCheckedLogLen = battle.log.length;
        const vis = visibleLinesOf(battle.log, channel);
        for (; checkedVis < vis.length && checkedVis < base.visLines.length && vis[checkedVis] === base.visLines[checkedVis]; checkedVis++);
        if (checkedVis < vis.length && checkedVis < base.trustedLen) {
          const exp = base.visLines[checkedVis];
          const act = vis[checkedVis];
          const open = battle.lastMoveLine;
          const openBlocked = open >= 0 && !moveLineFinal.has(open) && visibleLinesOf(battle.log.slice(0, open), channel).length <= checkedVis;
          const amendBlocked = act.startsWith('|move|') && checkedVis + 1 >= vis.length;
          const tIdx = base.lineTurn[Math.min(checkedVis, base.lineTurn.length - 1)] ?? 0;
          const preActBlocked = opts.preForced
            && checkedVis < visibleLinesOf(battle.log.slice(0, Math.min(actedAt, volatileLockAt, disableLockAt)), channel).length;
          if (!openBlocked && !amendBlocked && !preActBlocked
            && !(exp && act && (sameButHp(exp, act) || amountOnly(exp, act) || isClosedOrderSwap(exp, act, base.wantTurns[tIdx] || [])))) {
            stoppedAfterAct = true;
            break;
          }
        }
      }
    }
    // Every input line read, none refused: no die is left to draw.
    readAll = stoppedAt < 0 && !stoppedAfterAct && divCmdIdx < 0;
    rawLog = [...(stream.battle?.log || [])];
  } catch {
    if (!rawLog.length && stream.battle?.log) rawLog = [...stream.battle.log];
  } finally {
    if (dice && Object.hasOwn(dice, 'push')) delete dice.push;
    try { stream.destroy?.(); } catch {}
  }

  // The raw log's length at which its visible line `k` is written whole: the
  // shortest prefix whose own visible line `k` is that line. A prefix cut
  // inside a split record shows its marker, never the line.
  const rawAtVisible = (vis, k) => {
    let lo = 1;
    let hi = rawLog.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const v = visibleLinesOf(rawLog.slice(0, mid), channel);
      if (v.length > k && v[k] === vis[k]) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  // A forced die the run never drew at its value is no outcome tried.
  if (forceDice && [...forceDice].some(([k, v]) => k >= dice.length || dice[k].value !== v)) {
    return { contradicted: false, why: 'forced-die-unapplied', otherLooked: new Map(), diceTrace: dice, actRawLine: 0, actRawChoice: 0 };
  }
  // Whether a forced run's line `k`, shown before the candidate acted, is one
  // the replay rules out: 'proved' only when nothing else could show the
  // replay's line there - not an HP figure, an order, a hidden stat read that
  // turn, or a die drawn after the forced ones ('die': its outcomes are tried
  // in turn), before the line was written or, for a move line Showdown amends
  // in place, before it stopped amending it - and 'explainable' otherwise.
  const preDivergence = (vis, k) => {
    const expected = base.visLines[k];
    const actual = vis[k];
    const divRaw = rawAtVisible(vis, k);
    // The teammate values every read of the run asked for: a verdict that
    // discards the run stands on them as one that keeps it does.
    const preDiv = { contradicted: false, firstDiv: k, diceTrace: dice, actRawLine: divRaw, actRawChoice: divRaw, otherLooked: scopedOtherLooked(0, Infinity), otherMoveInfo, seenTerrains };
    if (expected === undefined || actual === undefined) return { ...preDiv, preDiv: 'explainable', why: 'pre-dice-truncated' };
    // A line taken out moves the indices the dice were marked with.
    if (logSpliced) return { ...preDiv, preDiv: 'explainable', why: 'pre-dice-log-spliced' };
    // A move line Showdown can still edit depends on every die drawn until it
    // stops: one still open in a run read no further could change on a die
    // not drawn.
    const lineAt = divRaw - 1;
    const open = lineAt === curBattle?.lastMoveLine && !moveLineFinal.has(lineAt);
    if (open && !readAll) return { ...preDiv, preDiv: 'explainable', why: 'pre-dice-open-move-line' };
    const dependsTo = open ? Infinity : moveLineFinal.has(lineAt) ? moveLineFinal.get(lineAt) + 1 : divRaw;
    // Past the lines the rebuild shares with the replay, nothing is proved.
    if (k >= base.trustedLen) return { ...preDiv, preDiv: 'explainable', why: 'pre-dice-past-reach' };
    if (sameButHp(expected, actual) || amountOnly(expected, actual)) return { ...preDiv, preDiv: 'explainable', why: 'pre-dice-hp' };
    const turnIdx = base.lineTurn[Math.min(k, base.lineTurn.length - 1)] ?? 0;
    if (isClosedOrderSwap(expected, actual, base.wantTurns[turnIdx] || [])) return { ...preDiv, preDiv: 'explainable', why: 'pre-dice-order' };
    let turnAt = 0;
    for (let r = Math.min(divRaw, rawLog.length) - 1; r >= 0; r--) if (rawLog[r].startsWith('|turn|')) { turnAt = r; break; }
    const lastForced = Math.max(...forceDice.keys());
    const lastForcedAt = dice[lastForced]?.mark?.at ?? -1;
    const hpEventAfterForced = lastForcedAt >= 0 && unknownHpEvents.some(at => at >= lastForcedAt && at < dependsTo);
    const statBlocks = hiddenStatReads.some(([at, , stat, dmgStat]) => {
      if (at >= dependsTo || at < turnAt || stat === 'spe') return false;
      // A calculateStat inside a non-Substitute getDamage that finished before
      // the forced die only affects HP/damage amounts; if neither damage/heal
      // nor an unknown maxhp read occurred after the forced die, it cannot
      // alter the forced die's divergence.
      if (dmgStat && lastForcedAt >= 0 && at <= lastForcedAt && !hpEventAfterForced) return false;
      return true;
    });
    if (statBlocks) return { ...preDiv, preDiv: 'explainable', why: 'pre-dice-stat' };
    // A ruled-out prefix stands on every lookup through the last
    // possible amendment. Later handlers cannot change that prefix.
    preDiv.otherLooked = scopedOtherLooked(0, dependsTo - 1);
    const later = [];
    for (let j = lastForced + 1; j < dice.length; j++) {
      const d = dice[j];
      if (d.mark.at >= dependsTo || d.damageEndAt >= dependsTo) continue;
      if (d.deadQuickClaw && !anyQuickClawEver) {
        for (const pid of d.deadQuickClaw) {
          let s = preDiv.otherLooked.get(pid);
          if (!s) preDiv.otherLooked.set(pid, s = new Set());
          s.add('#item:quickclaw');
        }
        continue;
      }
      later.push(dieOthers(d));
    }
    if (later.some(o => o === null)) return { ...preDiv, preDiv: 'explainable', why: 'pre-dice-fraction' };
    // The branch's own sweep must reach every die the line depends on, up to
    // where Showdown stops amending it, not only those before it was written.
    if (later.some(o => o.length)) return { ...preDiv, actRawLine: dependsTo, actRawChoice: dependsTo, preDiv: 'die', why: 'pre-dice-later-die' };
    return { ...preDiv, preDiv: 'proved', why: 'pre-dice-ruled-out' };
  };
  if (stoppedAt >= 0) return preDivergence(visibleLinesOf(rawLog, channel), stoppedAt);
  const candVis = visibleLinesOf(rawLog, channel);
  let divIdx = 0;
  while (divIdx < base.visLines.length && divIdx < candVis.length && base.visLines[divIdx] === candVis[divIdx]) divIdx++;
  const prefixMatches = divIdx === candVis.length;
  const logChanged = divIdx < base.visLines.length || divIdx < candVis.length;
  // Where the candidate first acted or locked a choice, before an unplaced
  // act moves it to the start.
  const lockAt = Math.min(volatileLockAt, disableLockAt);
  const choiceActAt = Math.min(acted ? actedAt : Infinity, lockAt);
  // The log changed with no act or lock seen: where the candidate acted is unknown.
  const actUnplaced = logChanged && !acted && !lockActed;
  if (actUnplaced) { acted = true; actedAt = 0; actedEventIdx = 0; }
  else if (!acted && lockActed && lockAt < Infinity) { actedAt = lockAt; }

  // Where the candidate first acted, for the sweep of the dice before it:
  // on the line path its act, on the choice path its act or lock.
  const actRawLine = actedAt;
  const actUseMoveLine = actUseMoveId;
  // A lock is an act: the dice before it are swept as the ones before an act,
  // the ones after it as the ones after, on one boundary.
  const actRawChoice = choiceActAt === Infinity ? 0 : choiceActAt;
  const lockMoveId = volatileLockAt <= disableLockAt ? volatileLockMoveId : disableLockMoveId;
  const actUseMoveChoice = choiceActAt === Infinity ? 0 : (acted && actedAt <= lockAt ? actUseMoveId : lockMoveId);
  // With no act or lock seen, every line the run shows otherwise came before it.
  const actVisMin = !opts.preForced ? 0
    : choiceActAt === Infinity ? Infinity : visibleLinesOf(rawLog.slice(0, choiceActAt), channel).length;
  // A forced run that shows otherwise before the candidate acted: a run cut
  // short with every line it shows the replay's is read on as any other.
  const emitted = k => {
    const r = rawAtVisible(candVis, k) - 1;
    return ourLines.some(([a, b]) => a <= r && r < b);
  };
  let reordered = false;
  if (opts.preForced && divIdx < actVisMin && !prefixMatches) {
    const extra = logSpliced || xReadHp.size ? -1 : openingActivation(base, candVis, divIdx, actVisMin, emitted);
    if (extra < 0) return preDivergence(candVis, divIdx);
    divIdx = extra;
    reordered = true;
  }
  const baseInfo = {
    acted, effectActed, xReadHp, xReadMaxHp, xReadStat, xReadUnknownMoves, xDrewRng, otherLooked: new Map(), otherMoveInfo, seenTerrains, divIdx, divCmdIdx,
    diceTrace: dice, actRawLine, actRawChoice, actUseMoveLine, actUseMoveChoice, firstDiv: divIdx, actVisMin, targetLooked, targetMoveInfo, anyQuickClawEver,
  };

  const sameDiePurpose = (a, b) => {
    if (!a || !b) return false;
    if (a.purpose === diePurpose(b)) return true;
    // PRNG.shuffle inside speedSort shifts [from, to) indices when another handler joins the array.
    return a.to >= 0 && b.to >= 0 && a.mark.who === b.mark.who && a.mark.move === b.mark.move && (a.to - a.from) === (b.to - b.from);
  };

  const othersOf = dieOthers;
  const sameDraw = (a, b) => a.seq === b.seq && a.from === b.from && a.to === b.to && a.chance === b.chance && a.chanceNum === b.chanceNum;
  // The dice after the candidate acted (at `actAt`) that a contradiction read
  // before `endAt` stands on: each is tried at every outcome, every mix of
  // them a run, or the run is one a top run forced dice into, which covers
  // only the draws that top run swept, each the same draw. Undefined when
  // they all hold the contradiction.
  const diceVerdict = (actAt, endAt, skip = () => false) => {
    const post = [];
    for (let k = 0; k < dice.length; k++) {
      const d = dice[k];
      if (d.mark.at >= endAt || d.mark.at < actAt || d.damageEndAt >= endAt) continue;
      if (d.deadQuickClaw && !anyQuickClawEver) {
        for (const pid of d.deadQuickClaw) {
          let s = childLooked.get(pid);
          if (!s) childLooked.set(pid, s = new Set());
          s.add('#item:quickclaw');
        }
        continue;
      }
      if (skip(d)) continue;
      const others = othersOf(d);
      if (others === null) return { ...baseInfo, contradicted: false, why: `post-act-fraction (${diePurpose(d)}@${d.mark.at})` };
      if (others.length) post.push({ seq: k, from: d.from, to: d.to, chance: d.chance, chanceNum: d.chanceNum, vals: others });
    }
    if (opts.sweptDice) {
      const unswept = post.filter(d => !opts.sweptDice.some(x => sameDraw(x, d)));
      if (unswept.length) return { ...baseInfo, contradicted: false, why: `post-dice-unswept (${unswept.length})` };
      return undefined;
    }
    sweptHere = post;
    if (!post.length) return undefined;
    // Three dice and 64 runs always, up to five dice and 512 runs when the
    // caller gives a work budget to stop on.
    const runs = post.reduce((n, d) => n * (d.vals.length + 1), 1) - 1;
    if (post.length > (opts.within ? 5 : 3) || runs > (opts.within ? 512 : 64)) {
      return { ...baseInfo, contradicted: false, why: `post-dice>3 (${runs} runs, acted at ${actAt}, read to ${endAt}: ${post.map(d => `${dice[d.seq].purpose ?? diePurpose(dice[d.seq])}@${dice[d.seq].mark.at}`)})` };
    }
    const combos = post.reduce((acc, d) => acc.flatMap(m => [m, ...d.vals.map(v => new Map([...m, [d.seq, v]]))]), [new Map()])
      .filter(m => m.size);
    for (const fd of combos) {
      if (opts.within && !opts.within()) return { ...baseInfo, contradicted: false, why: 'post-dice budget' };
      const altEv = eventsNow();
      const alt = guardedClosedCandidate(formatid, dex, base, candSets, channel, known, targetSide, targetIdx, field, val, extraPatches, { ...opts, forceDice: new Map([...(opts.forceDice || []), ...fd]), sweptDice: post });
      count('closed runs after the act, dice forced events', eventsNow() - altEv);
      if (alt.preDiv === 'proved') {
        mergeLooked(childLooked, alt.otherLooked);
        mergeMoveInfo(childMoveInfo, alt.otherMoveInfo);
        mergeSet(childTerrains, alt.seenTerrains);
        continue;
      }
      if (!alt.contradicted) return { ...baseInfo, contradicted: false, why: `post-dice-alt (${alt.why})` };
      childrenOurs &&= (alt.ours || (alt.extraQuiet && alt.kind === 'line'));
      mergeLooked(childLooked, alt.otherLooked);
      mergeMoveInfo(childMoveInfo, alt.otherMoveInfo);
      mergeSet(childTerrains, alt.seenTerrains);
    }
    return undefined;
  };
  let sweptHere = [];
  let childrenOurs = true;
  // What the teammates were asked for on the runs this one's verdict stands on.
  const childLooked = new Map();
  const childMoveInfo = new Map();
  const childTerrains = new Set();
  const withChildren = looked => { const out = new Map(); mergeLooked(out, looked); mergeLooked(out, childLooked); return out; };
  const withChildMoveInfo = () => { const out = new Map(); mergeMoveInfo(out, otherMoveInfo); mergeMoveInfo(out, childMoveInfo); return out; };
  const withChildTerrains = () => { const out = new Set(seenTerrains); mergeSet(out, childTerrains); return out; };

  // Case 1: Refused confirmed observed move choice (Choice lock / Assault Vest / etc.).
  const fainting = l => /\|0 fnt(?:\||$)/.test(l);
  const amountAlike = (a, b) => (sameButHp(a, b) || amountOnly(a, b)) && !fainting(a) && !fainting(b);
  const prefixAmountAlike = prefixMatches || (Boolean(effectObj) && candVis.length <= base.visLines.length
    && candVis.every((line, k) => base.visLines[k] === line || amountAlike(base.visLines[k], line)));
  if (refusedMoveDisabled && prefixAmountAlike && candVis.length > base.trustedLen) {
    return { ...baseInfo, contradicted: false, why: 'past-reach' };
  }
  if (refusedMoveDisabled && prefixAmountAlike && (prefixMatches || holderActed || lockActed)) {
    if (xReadStat || xReadUnknownMoves || xDrewRng || xReadHp.size > 0) {
      return { ...baseInfo, contradicted: false, why: 'choice-guard-read' };
    }
    // Verify no earlier die diverged before the refused choice.
    if (!opts.preForced && dice.some((d, k) => !sameDiePurpose(base.baseDice[k], d))) {
      return { ...baseInfo, contradicted: false, why: 'choice-pre-dice' };
    }
    const unresolved = diceVerdict(choiceActAt === Infinity ? 0 : choiceActAt, Infinity,
      d => (!prefixMatches && d.from === 16 && d.to === -1) || (d.isDamageRoll && !d.hitSub));
    if (unresolved) return unresolved;
    return { ...baseInfo, otherLooked: withChildren(scopedOtherLooked(actedEventIdx, rawLog.length, true)), otherMoveInfo: withChildMoveInfo(), seenTerrains: withChildTerrains(), contradicted: true, kind: 'choice', turn: refusedTurn, ours: childrenOurs && (holderActed || lockActed) };
  }
  // A refused choice the replay never showed (a flinch, a stand-in for a
  // choice the log hides) says nothing about the candidate: the real player
  // may have chosen otherwise. Only an earlier visible line can refute it.
  if (divCmdIdx >= 0 && prefixMatches) {
    const seen = [...(base.observedChoices.get(targetPid)?.get(refusedTurn) || [])];
    return { ...baseInfo, contradicted: false, refusedTurn, why: `unshown-refusal (turn ${refusedTurn}, shown ${seen}, disabled ${refusedMoveDisabled}, ${chunks.at(-1)?.split('\n').find(l => l.includes('|error|'))})` };
  }

  if (!logChanged) return { ...baseInfo, contradicted: false, why: 'same-log' };

  let expected = base.visLines[divIdx];
  let actual = candVis[divIdx];
  let afterSameHp = false;
  const effName = effectObj?.name || '';
  const effTag = effName ? `${isAbility ? 'ability' : 'item'}: ${effName}` : '';

  // Allow stepping past a non-faint sameButHp line within the SAME move/action
  // ONLY to catch an explicit self-effect line like Life Orb recoil / Shell Bell heal.
  if (expected && actual && sameButHp(expected, actual) && !expected.includes('0 fnt') && !actual.includes('0 fnt') && effName) {
    const isActionBoundary = l => /^\|(turn|move|switch|drag|upkeep|faint)\|/.test(String(l || ''));
    const targetName = candSets[targetSide][targetIdx].name || candSets[targetSide][targetIdx].species;
    const targetSideStr = `p${targetSide + 1}`;
    for (let k = divIdx + 1; k < candVis.length; k++) {
      const ck = candVis[k];
      if (isActionBoundary(ck)) break;
      const parts = ck.split('|');
      const tags = tagsOfLine(ck);
      const isOurLine = identSide(parts[2]) === targetSideStr && identName(parts[2]) === targetName
        && (tags.from === effTag || (['-enditem', '-item', '-ability'].includes(parts[1]) && toID(parts[3]) === effectObj.id));
      if (isOurLine && ck !== base.visLines[k]) {
        const turnIdx = base.lineTurn[Math.min(divIdx, base.lineTurn.length - 1)] ?? 0;
        if (!base.wantTurns[turnIdx]?.includes(ck)) {
          divIdx = k;
          expected = base.visLines[k];
          actual = ck;
          afterSameHp = true;
          break;
        }
      }
    }
  }

  if (!expected && !actual) return { ...baseInfo, contradicted: false, why: 'no-lines' };
  if (divIdx >= base.trustedLen) return { ...baseInfo, contradicted: false, why: 'past-reach' };
  // Another HP amount says nothing: another spread or roll could print the
  // replay's. Past amounts alone, with no faint, a later line the candidate's
  // own handler printed still refutes it (checked below): the dice up to it
  // are the rebuild's, and an HP the replay did not show that changed the
  // course would have printed a line of its own first.
  let pastHp = false;
  if (expected && actual && (sameButHp(expected, actual) || amountOnly(expected, actual))) {
    const fainting = l => /\|0 fnt(?:\||$)/.test(l);
    const amountAlike = (a, b) => (sameButHp(a, b) || amountOnly(a, b)) && !fainting(a) && !fainting(b);
    if (!effectObj || afterSameHp || !amountAlike(expected, actual)) return { ...baseInfo, contradicted: false, why: 'hp-only' };
    let k = divIdx;
    while (k < base.visLines.length && k < candVis.length
      && (base.visLines[k] === candVis[k] || amountAlike(base.visLines[k], candVis[k]))) k++;
    if (k >= base.trustedLen || (k >= base.visLines.length && k >= candVis.length)) {
      return { ...baseInfo, contradicted: false, why: 'hp-only' };
    }
    divIdx = k;
    expected = base.visLines[k];
    actual = candVis[k];
    if (!expected || !actual || sameButHp(expected, actual) || amountOnly(expected, actual)) {
      return { ...baseInfo, contradicted: false, why: 'hp-only' };
    }
    pastHp = true;
  }
  const turnIdx = base.lineTurn[Math.min(divIdx, base.lineTurn.length - 1)] ?? 0;
  const wantTurn = base.wantTurns[turnIdx] || [];
  if (expected && actual && isClosedOrderSwap(expected, actual, wantTurn)) {
    return { ...baseInfo, contradicted: false, why: 'order-swap' };
  }
  if (xReadStat || xReadUnknownMoves || xDrewRng) {
    return { ...baseInfo, contradicted: false, why: 'x-read-stat-moves-rng' };
  }

  // A handler can change an already printed move line. The proof
  // cannot stop at that line: what made the move vulnerable to the
  // handler (its priority, for example) may have been decided earlier.
  // Use the handler's own announcement immediately after it instead,
  // with all lookups through the announcement.
  let divRawAt = rawAtVisible(candVis, divIdx);
  const amended = divRawAt <= actedAt && actual?.startsWith('|move|');
  if (amended) {
    const next = candVis[divIdx + 1];
    if (logSpliced || !next || next.startsWith('|move|') ||
        divIdx + 1 >= base.trustedLen || wantTurn.includes(next) || !emitted(divIdx + 1) ||
        rawAtVisible(candVis, divIdx + 1) !== divRawAt + 1) {
      return { ...baseInfo, contradicted: false, why: 'amended-line' };
    }
    divRawAt++;
    divIdx++;
    expected = base.visLines[divIdx];
    actual = next;
  }
  if (pastHp) {
    const ours = ourLines.some(([a, b]) => divRawAt - 1 >= a && divRawAt - 1 < b);
    // The candidate's own HP read stands only where its own HP lines were
    // the rebuild's: the witnesses below start from them.
    const targetSet = candSets[targetSide][targetIdx];
    const isTarget = line => {
      const who = String(line || '').split('|')[2];
      return identSide(who) === `p${targetSide + 1}` && identName(who) === (targetSet.name || targetSet.species);
    };
    const ownHpMoved = candVis.slice(0, divIdx).some((line, k) => line !== base.visLines[k] && (isTarget(line) || isTarget(base.visLines[k])));
    if (!ours || [...xReadHp].some(pid => pid !== targetPid) || (xReadHp.size && ownHpMoved)) {
      return { ...baseInfo, contradicted: false, why: 'hp-then-other' };
    }
  }
  let actTurnAt = 0;
  if (!actUnplaced) {
    for (let k = Math.min(actedAt, rawLog.length) - 1; k >= 0; k--) {
      if (rawLog[k].startsWith('|turn|')) { actTurnAt = k; break; }
    }
  }
  // A line the candidate's own handler printed, reading no hidden stat, HP
  // or die (each guarded on its own), stands: a stat read before it changes only
  // amounts, the order or a faint, and each of those shows first.
  const oursLine = ourLines.some(([a, b]) => divRawAt - 1 >= a && divRawAt - 1 < b);
  const lastForced = forceDice?.size ? Math.max(...forceDice.keys()) : -1;
  const lastForcedAt = lastForced >= 0 ? (dice[lastForced]?.mark?.at ?? -1) : -1;
  const hpEventAfterForced = lastForcedAt >= 0 && unknownHpEvents.some(at => at >= lastForcedAt && at < divRawAt);
  if (!oursLine && hiddenStatReads.some(([at, afterAct, stat, dmgStat]) => at < divRawAt
    && (afterAct || actUnplaced || (stat !== 'spe' && at >= actTurnAt))
    && !(dmgStat && lastForcedAt >= 0 && at <= lastForcedAt && !hpEventAfterForced))) {
    return { ...baseInfo, contradicted: false, why: 'hidden-stat-read' };
  }
  if (divCmdIdx < 0) {
    divCmdIdx = 0;
    for (let ci = 0; ci < cmdRawStart.length; ci++) {
      if (cmdRawStart[ci] < divRawAt) divCmdIdx = ci;
      else break;
    }
  }

  // Verify no die BEFORE actedAt diverged, and check any post-act dice before divRawAt.
  // A run whose earlier dice were forced draws what its outcomes lead to:
  // the sweep that forced them reads every outcome of each.
  const preActBad = !opts.preForced && dice.some((d, k) => d.mark.at < actedAt && !sameDiePurpose(base.baseDice[k], d));
  if (preActBad) return { ...baseInfo, contradicted: false, why: 'pre-act-dice' };
  const unresolved = diceVerdict(actedAt, divRawAt, d =>
    ((afterSameHp || pastHp) && d.from === 16 && d.to === -1)
    || (d.isDamageRoll && !d.hitSub && lastForcedAt >= 0 && d.damageEndAt <= lastForcedAt && !hpEventAfterForced));
  if (unresolved) return unresolved;

  // Verify HP reads (if X read any unknown Pokemon's HP).
  if (xReadHp.size > 0 && !hpInject && !ohkoBoost) {
    if ([...xReadHp].some(pid => pid !== targetPid)) {
      return { ...baseInfo, contradicted: false, why: 'hp-read-other' };
    }
    const hpState = base.hpBeforeLine(targetPid, divIdx);
    const targetName = candSets[targetSide][targetIdx].name || candSets[targetSide][targetIdx].species;
    const targetSideStr = `p${targetSide + 1}`;
    const isOhkoFromFull = !hpState.everDamaged
      && expected && (expected.startsWith(`|-damage|${targetSideStr}`) || expected.startsWith(`|faint|${targetSideStr}`))
      && identName(expected.split('|')[2]) === targetName
      && (expected.includes('0 fnt') || expected.startsWith('|faint|'))
      && actual && ['|-enditem|', '|-ability|', '|-activate|'].some(p => actual.startsWith(p));

    // Recompute exact boundary (M, h) witnesses via Showdown's own getHealth() (cached on base!).
    const witnesses = base.witnessesFor(targetSide, targetIdx, candSets[targetSide][targetIdx], hpState.lastHpStr, hpState.everDamaged, xReadMaxHp.size > 0);
    if (!witnesses?.length) return { ...baseInfo, contradicted: false, why: 'no-hp-witness' };
    for (const [M, h] of witnesses) {
      if (opts.within && !opts.within()) return { ...baseInfo, contradicted: false, why: 'budget' };
      const inj = hpState.lastHpVisIdx >= 0 && hpState.everDamaged
        ? { M, h, afterHpVisIdx: hpState.lastHpVisIdx, afterHpLine: hpState.lastHpLine, afterHpKind: hpState.lastHpLine.split('|')[1] }
        : { M, h, beforeCmdIdx: Math.max(0, divCmdIdx) };
      const wEv = eventsNow();
      const wRes = guardedClosedCandidate(formatid, dex, base, candSets, channel, known, targetSide, targetIdx, field, val, extraPatches, {
        ...opts, hpInject: inj, ohkoBoost: isOhkoFromFull, sweptDice: opts.sweptDice || sweptHere,
      });
      count('closed runs with an HP witness events', eventsNow() - wEv);
      if (!wRes.contradicted) return { ...baseInfo, contradicted: false, why: 'hp-witness-alt' };
      childrenOurs &&= wRes.ours;
      mergeLooked(childLooked, wRes.otherLooked);
      mergeMoveInfo(childMoveInfo, wRes.otherMoveInfo);
      mergeSet(childTerrains, wRes.seenTerrains);
    }
  }

  // Whether the candidate's own handler printed the line that differs: a
  // run that changed other values too refutes only by such a line.
  // Removing the old effect can change a line before the new one
  // acts. Include every earlier lookup in that case, since another
  // hidden item or ability may restore the missing effect.
  const reads = scopedOtherLooked(reordered || divRawAt <= actedAt || amended ? 0 : actedEventIdx, divRawAt - 1);
  return { ...baseInfo, otherLooked: withChildren(reads), otherMoveInfo: withChildMoveInfo(), seenTerrains: withChildTerrains(), contradicted: true, kind: 'line', divIdx, expected, actual, ours: oursLine && childrenOurs, extraQuiet: Boolean(extraTargets) && !extraTouched };
}

// Pure numeric modifier hooks that only shift damage, stats, accuracy or crit
// ratios without printing lines, refusing choices or mutating battle state
// cannot produce a Stage 2A refutation on their own.
const PURE_MOD_HOOKS = new Set([
  'onBasePower', 'onModifyAtk', 'onModifySpA', 'onModifyDef', 'onModifySpD', 'onModifySpe',
  'onModifyDamage', 'onSourceModifyDamage', 'onModifyCritRatio', 'onModifyAccuracy', 'onSourceModifyAccuracy',
]);
const NON_MOD_ACTION = /\b(?:add|damage|heal|boost|setStatus|trySetStatus|cureStatus|disableMove|addVolatile|eatItem|useItem|takeItem|setItem|forceSwitch|trapped|faint|setWeather|setTerrain|addSideCondition|addSlotCondition|addPseudoWeather|removeVolatile)\b/;
const STATIC_DEX_META = new WeakMap();

// Extract the condition of a function whose entire body is a single
// `if (<cond>) { ... }` statement with no `else` or trailing statements.
function wholeBodyIfCondition(src) {
  const openBrace = src.indexOf('{');
  const closeBrace = src.lastIndexOf('}');
  if (openBrace < 0 || closeBrace <= openBrace) return null;
  const body = src.slice(openBrace + 1, closeBrace).trim();
  if (!body.startsWith('if')) return null;
  let p = 2;
  while (p < body.length && /\s/.test(body[p])) p++;
  if (body[p] !== '(') return null;
  let depth = 0;
  const condStart = p + 1;
  let condEnd = -1;
  for (; p < body.length; p++) {
    if (body[p] === '(') depth++;
    else if (body[p] === ')') {
      depth--;
      if (depth === 0) { condEnd = p; break; }
    }
  }
  if (condEnd < 0) return null;
  let b = condEnd + 1;
  while (b < body.length && /\s/.test(body[b])) b++;
  if (body[b] !== '{') return null;
  let bDepth = 0;
  let bEnd = -1;
  for (; b < body.length; b++) {
    if (body[b] === '{') bDepth++;
    else if (body[b] === '}') {
      bDepth--;
      if (bDepth === 0) { bEnd = b; break; }
    }
  }
  if (bEnd < 0 || body.slice(bEnd + 1).trim().length > 0) return null;
  return body.slice(condStart, condEnd).trim();
}

function splitTopLevel(expr, op) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 && expr.startsWith(op, i)) {
      parts.push(expr.slice(start, i).trim());
      i += op.length - 1;
      start = i + 1;
    }
  }
  parts.push(expr.slice(start).trim());
  return parts;
}

function isPureSpeciesClause(clause) {
  let c = clause.trim();
  while (c.startsWith('(') && c.endsWith(')')) {
    let depth = 0, wrapped = true;
    for (let i = 0; i < c.length - 1; i++) {
      if (c[i] === '(') depth++;
      else if (c[i] === ')') { depth--; if (depth === 0) { wrapped = false; break; } }
    }
    if (!wrapped) break;
    c = c.slice(1, -1).trim();
  }
  const disjuncts = splitTopLevel(c, '||');
  return disjuncts.length > 0 && disjuncts.every(d => /\b(?:baseSpecies|species)\b/.test(d));
}

function staticDexMeta(dex) {
  let meta = STATIC_DEX_META.get(dex);
  if (meta) return meta;
  const typeMutators = new Set();
  const catMutators = new Set();
  const terrainSetters = new Set();
  const weatherSetters = new Set();
  for (const [kind, table] of [['ability', dex.abilities], ['item', dex.items]]) {
    for (const eff of table.all()) {
      for (const k of Object.keys(eff)) {
        if (!k.startsWith('on') || typeof eff[k] !== 'function') continue;
        const s = String(eff[k]);
        if (k.includes('ModifyType')) typeMutators.add(`${kind}:${eff.id}`);
        if (k.includes('ModifyMove')) {
          if (/\btype\b/.test(s)) typeMutators.add(`${kind}:${eff.id}`);
          if (/\bcategory\b/.test(s)) catMutators.add(`${kind}:${eff.id}`);
        }
        if (/\bsetTerrain\s*\(/.test(s)) terrainSetters.add(`${kind}:${eff.id}`);
        if (/\bsetWeather\s*\(/.test(s)) weatherSetters.add(`${kind}:${eff.id}`);
      }
    }
  }
  const itemGuards = new Map();
  for (const item of dex.items.all()) {
    if (!item?.exists || item.condition) continue;
    const fns = Object.keys(item).filter(k => k.startsWith('on') && typeof item[k] === 'function');
    if (!fns.length) continue;
    const atkHook = fns.find(k => k === 'onBasePower' || k === 'onModifyAtk' || k === 'onModifySpA');
    if (atkHook && fns.every(k => k === atkHook || k === 'onTakeItem')) {
      const src = String(item[atkHook]);
      const cond = wholeBodyIfCondition(src);
      if (cond) {
        const tm = /^move\??\.type\s*===\s*["']([A-Z][a-z]+)["']$/.exec(cond);
        if (tm) {
          itemGuards.set(item.id, { kind: 'atkType', type: tm[1], events: new Set([atkHook.slice(2)]), pure: !NON_MOD_ACTION.test(src) });
          continue;
        }
        const cm = /^move\??\.category\s*===\s*["'](Physical|Special)["']$/.exec(cond);
        if (cm) {
          itemGuards.set(item.id, { kind: 'atkCat', cat: cm[1], events: new Set([atkHook.slice(2)]), pure: !NON_MOD_ACTION.test(src) });
          continue;
        }
      }
    }
    if (fns.length === 1 && fns[0] === 'onSourceTryPrimaryHit') {
      const src = String(item.onSourceTryPrimaryHit);
      const gm = /if\s*\(\s*target\s*===\s*source\s*\|\|\s*move\.category\s*===\s*["']Status["'][^)]*\)\s*return;\s*if\s*\(\s*move\.type\s*===\s*["']([A-Z][a-z]+)["']\s*&&\s*source\.useItem\(\)\s*\)\s*\{/.exec(src);
      if (gm) {
        itemGuards.set(item.id, { kind: 'atkType', type: gm[1], events: new Set(['SourceTryPrimaryHit']), pure: false });
        continue;
      }
    }
    if (fns.includes('onSourceModifyDamage') && fns.every(k => k === 'onSourceModifyDamage' || k === 'onEat')) {
      const src = String(item.onSourceModifyDamage);
      const cond = wholeBodyIfCondition(src);
      if (cond) {
        const tm = /^move\??\.type\s*===\s*["']([A-Z][a-z]+)["'](?:\s*&&|$)/.exec(cond);
        if (tm) {
          itemGuards.set(item.id, { kind: 'defType', type: tm[1], events: new Set(['SourceModifyDamage']), pure: false });
          continue;
        }
      }
    }
    if (fns.includes('onDamagingHit') && fns.every(k => k === 'onDamagingHit' || k === 'onEat')) {
      const src = String(item.onDamagingHit);
      const cond = wholeBodyIfCondition(src);
      if (cond) {
        const tm = /^move\??\.type\s*===\s*["']([A-Z][a-z]+)["']$/.exec(cond);
        if (tm) {
          itemGuards.set(item.id, { kind: 'defType', type: tm[1], events: new Set(['DamagingHit']), pure: false });
          continue;
        }
        const cm = /^move\??\.category\s*===\s*["'](Physical|Special)["'](?:\s*&&|$)/.exec(cond);
        if (cm) {
          itemGuards.set(item.id, { kind: 'defCat', cat: cm[1], events: new Set(['DamagingHit']), pure: false });
          continue;
        }
        if (/^this\.checkMoveMakesContact\(\s*move\s*,\s*source\s*,\s*target\s*\)$/.test(cond)) {
          itemGuards.set(item.id, { kind: 'defendContact', events: new Set(['DamagingHit']), pure: false });
          continue;
        }
      }
    }
    if (fns.length === 2 && fns.includes('onBasePower') && fns.includes('onModifyMove')) {
      const c1 = wholeBodyIfCondition(String(item.onBasePower));
      const mSrc = String(item.onModifyMove);
      const mOk = /^move\??\.flags\[["']punch["']\]$/.test(wholeBodyIfCondition(mSrc) || '')
        || /\{\s*if\s*\(\s*move\.flags\[["']punch["']\]\s*\)\s*delete\s+move\.flags\[["']contact["']\];\s*\}/.test(mSrc);
      if (c1 && /^move\??\.flags\[["']punch["']\]$/.test(c1) && mOk) {
        itemGuards.set(item.id, { kind: 'attackPunch', events: new Set(['BasePower', 'ModifyMove']), pure: false });
        continue;
      }
    }
    if (fns.length === 2 && fns.includes('onImmunity') && fns.includes('onTryHit')) {
      const iSrc = String(item.onImmunity);
      const tCond = wholeBodyIfCondition(String(item.onTryHit));
      if (/if\s*\(\s*type\s*===\s*["']sandstorm["']\s*\|\|\s*type\s*===\s*["']hail["']\s*\|\|\s*type\s*===\s*["']powder["']\s*\)\s*return\s+false;/.test(iSrc)
        && tCond && /^move\??\.flags\[["']powder["']\]\s*&&/.test(tCond)) {
        itemGuards.set(item.id, { kind: 'powderWeather', events: new Set(['Immunity', 'TryHit']), pure: false });
        continue;
      }
    }
    if (fns.length === 1 && fns[0] === 'onAfterMoveSecondarySelf') {
      const cond = wholeBodyIfCondition(String(item.onAfterMoveSecondarySelf));
      if (cond && /^move\??\.flags\[["']sound["']\]$/.test(cond)) {
        itemGuards.set(item.id, { kind: 'soundMove', events: new Set(['AfterMoveSecondarySelf']), pure: false });
        continue;
      }
    }
    if (fns.length === 1 && fns[0] === 'onAfterBoost') {
      const src = String(item.onAfterBoost);
      if (/if\s*\(\s*effect\.name\s*===\s*["']Intimidate["']\s*\)/.test(src)
        && !/\b(?:useItem|eatItem|boost|heal|damage|add|setStatus|addVolatile)\b/.test(src.slice(0, src.indexOf('Intimidate')))) {
        itemGuards.set(item.id, { kind: 'intimidate', events: new Set(['AfterBoost']), pure: false });
        continue;
      }
    }
    if (fns.includes('onUpdate') && fns.every(k => k === 'onUpdate' || k === 'onEat' || k === 'onAfterSetStatus')) {
      const uSrc = String(item.onUpdate);
      const cond = wholeBodyIfCondition(uSrc);
      if (cond) {
        const stParts = splitTopLevel(cond, '||');
        const statuses = stParts.map(p => /^pokemon\.status\s*===\s*["']([a-z]+)["']$/.exec(p)?.[1]).filter(Boolean);
        if (statuses.length === stParts.length && statuses.length > 0 && !fns.includes('onAfterSetStatus')) {
          itemGuards.set(item.id, { kind: 'status', statuses: new Set(statuses), events: new Set(['Update']), pure: false });
          continue;
        }
        if (/^pokemon\.volatiles\[["']confusion["']\]$/.test(cond) && !fns.includes('onAfterSetStatus')) {
          itemGuards.set(item.id, { kind: 'confusion', events: new Set(['Update']), pure: false });
          continue;
        }
        if (/^pokemon\.status\s*\|\|\s*pokemon\.volatiles\[["']confusion["']\]$/.test(cond)) {
          itemGuards.set(item.id, { kind: 'anyStatus', events: new Set(['Update', 'AfterSetStatus']), pure: false });
          continue;
        }
      }
      if (!fns.includes('onAfterSetStatus')
        && /if\s*\(\s*!pokemon\.hp\s*\)\s*return;\s*if\s*\(\s*pokemon\.moveSlots\.some\([^)]*=>\s*move\.pp\s*===\s*0\s*\)\s*\)\s*\{\s*pokemon\.eatItem\(\);\s*\}/.test(uSrc)) {
        itemGuards.set(item.id, { kind: 'zeroPP', events: new Set(['Update']), pure: false });
        continue;
      }
      if (fns.length === 1) {
        const mm = /const\s+conditions\s*=\s*\[([^\]]+)\];\s*for\s*\(\s*const\s+firstCondition\s+of\s+conditions\s*\)\s*\{\s*if\s*\(\s*pokemon\.volatiles\[firstCondition\]\s*\)/.exec(uSrc);
        if (mm) {
          const vols = [...mm[1].matchAll(/["']([a-z]+)["']/g)].map(x => x[1]);
          if (vols.length) {
            itemGuards.set(item.id, { kind: 'volatiles', volatiles: vols, events: new Set(['Update']), pure: false });
            continue;
          }
        }
      }
    }
    if (fns.length === 2 && fns.includes('onStart') && fns.includes('onTerrainChange')) {
      const c1 = wholeBodyIfCondition(String(item.onStart));
      const c2 = wholeBodyIfCondition(String(item.onTerrainChange));
      const t1 = c1 && /^!pokemon\.ignoringItem\(\)\s*&&\s*this\.field\.isTerrain\(["']([a-z]+)["']\)$/.exec(c1)?.[1];
      const t2 = c2 && /^this\.field\.isTerrain\(["']([a-z]+)["']\)$/.exec(c2)?.[1];
      if (t1 && t1 === t2) {
        itemGuards.set(item.id, { kind: 'terrain', terrain: t1, events: new Set(['Start', 'TerrainChange']), pure: false });
        continue;
      }
    }
    if (fns.length === 2 && fns.includes('onStart') && fns.includes('onAnyPseudoWeatherChange')) {
      const c1 = wholeBodyIfCondition(String(item.onStart));
      const pw1 = c1 && /^!pokemon\.ignoringItem\(\)\s*&&\s*this\.field\.getPseudoWeather\(["']([a-z]+)["']\)$/.exec(c1)?.[1];
      const pw2 = /if\s*\(\s*this\.field\.getPseudoWeather\(["']([a-z]+)["']\)\s*\)/.exec(String(item.onAnyPseudoWeatherChange))?.[1];
      if (pw1 && pw1 === pw2) {
        itemGuards.set(item.id, { kind: 'pseudoWeather', pseudoWeather: pw1, events: new Set(['Start', 'AnyPseudoWeatherChange']), pure: false });
        continue;
      }
    }
    if (fns.includes('onStart') && fns.includes('onUpdate') && fns.every(k => k === 'onStart' || k === 'onUpdate' || k === 'onTakeItem')) {
      const uSrc = String(item.onUpdate);
      if (/pokemon\.hasAbility\(["']protosynthesis["']\)/.test(uSrc) && /pokemon\.hasAbility\(["']quarkdrive["']\)/.test(uSrc)
        && !/\b(?:useItem|eatItem|boost|heal|damage|add|setStatus|addVolatile)\b/.test(uSrc.slice(0, uSrc.indexOf('protosynthesis')))) {
        itemGuards.set(item.id, { kind: 'paradoxAbility', events: new Set(['Start', 'Update']), pure: false });
        continue;
      }
    }
    if (fns.length === 3 && fns.includes('onStart') && fns.includes('onUpdate') && fns.includes('onEnd')) {
      const wRe = /\[\s*["']sunnyday["']\s*,\s*["']raindance["']\s*,\s*["']desolateland["']\s*,\s*["']primordialsea["']\s*\]\.includes\(\s*this\.field\.effectiveWeather\(\)\s*\)/;
      if (wRe.test(String(item.onStart)) && wRe.test(String(item.onUpdate)) && wRe.test(String(item.onEnd))) {
        itemGuards.set(item.id, { kind: 'weather', weathers: ['sunnyday', 'raindance', 'desolateland', 'primordialsea'], events: new Set(['Start', 'Update', 'End']), pure: false });
        continue;
      }
    }
    if (fns.includes('onStart') && fns.every(k => ['onStart', 'onAnySwitchIn', 'onAnyAfterMega', 'onAnyAfterMove', 'onResidual', 'onUse'].includes(k))) {
      const sSrc = String(item.onStart);
      if (/for\s*\(\s*i\s+in\s+pokemon\.boosts\s*\)\s*\{\s*if\s*\(\s*pokemon\.boosts\[i\]\s*<\s*0\s*\)/.test(sSrc)
        && fns.filter(k => k !== 'onStart' && k !== 'onUse').every(k => /this\.effect\.onStart\.call\(/.test(String(item[k])))) {
        itemGuards.set(item.id, { kind: 'negBoost', events: new Set(['Start', 'AnySwitchIn', 'AnyAfterMega', 'AnyAfterMove', 'Residual']), pure: false });
        continue;
      }
    }
    if (fns.includes('onAfterBoost') && fns.every(k => ['onAfterBoost', 'onAnySwitchIn', 'onAnyAfterMega', 'onAnyAfterMove', 'onResidual', 'onUseItem', 'onUse', 'onEnd'].includes(k))) {
      const aSrc = String(item.onAfterBoost);
      if (/for\s*\(\s*i\s+in\s+boost\s*\)\s*\{\s*if\s*\(\s*boost\[i\]\s*<\s*0\s*\)\s*\{\s*this\.effectState\.eject\s*=\s*true;/.test(aSrc)
        && ['onAnySwitchIn', 'onAnyAfterMega', 'onAnyAfterMove', 'onResidual'].filter(k => fns.includes(k)).every(k => /if\s*\(\s*!this\.effectState\.eject\s*\)\s*return;/.test(String(item[k])))) {
        itemGuards.set(item.id, { kind: 'negBoost', events: new Set(['AfterBoost', 'AnySwitchIn', 'AnyAfterMega', 'AnyAfterMove', 'Residual', 'End']), pure: false });
        continue;
      }
    }
    if (fns.includes('onFoeAfterBoost') && fns.every(k => ['onFoeAfterBoost', 'onAnySwitchIn', 'onAnyAfterMega', 'onAnyAfterTerastallization', 'onAnyAfterMove', 'onResidual', 'onUse', 'onEnd'].includes(k))) {
      const fSrc = String(item.onFoeAfterBoost);
      if (/if\s*\(\s*boost\[i\]\s*>\s*0\s*\)\s*\{[^}]*this\.effectState\.ready\s*=\s*true;/.test(fSrc)
        && ['onAnySwitchIn', 'onAnyAfterMega', 'onAnyAfterTerastallization', 'onAnyAfterMove', 'onResidual'].filter(k => fns.includes(k)).every(k => /if\s*\(\s*!this\.effectState\.ready\s*\)\s*return;/.test(String(item[k])))) {
        itemGuards.set(item.id, { kind: 'foePosBoost', events: new Set(['FoeAfterBoost', 'AnySwitchIn', 'AnyAfterMega', 'AnyAfterTerastallization', 'AnyAfterMove', 'Residual', 'End']), pure: false });
        continue;
      }
    }
    const hpHook = fns.includes('onUpdate') ? 'onUpdate' : fns.includes('onResidual') ? 'onResidual' : null;
    if (hpHook && fns.every(k => k === hpHook || k === 'onEat' || k === 'onTryEatItem')) {
      const cond = wholeBodyIfCondition(String(item[hpHook]));
      if (cond) {
        const parts = splitTopLevel(cond, '||');
        if (parts.length && parts.every(p => splitTopLevel(p, '&&').some(c => /^pokemon\.hp\s*<=?\s*pokemon\.maxhp\s*\/\s*[2-9]\d*$/.test(c)))) {
          itemGuards.set(item.id, { kind: 'damaged', events: new Set([hpHook.slice(2)]), pure: false });
          continue;
        }
      }
    }
    if (fns.length === 2 && fns.includes('onFractionalPriority') && fns.includes('onEat')) {
      const src = String(item.onFractionalPriority);
      const hpIdx = src.indexOf('pokemon.hp');
      if (hpIdx >= 0 && /pokemon\.hp\s*<=\s*pokemon\.maxhp\s*\/\s*[2-9]\d*/.test(src)
        && !/\b(?:useItem|eatItem|boost|heal|damage|add|setStatus|addVolatile)\b/.test(src.slice(0, hpIdx))) {
        itemGuards.set(item.id, { kind: 'damaged', events: new Set(['FractionalPriority']), pure: false });
        continue;
      }
    }
    if (item.itemUser?.length) {
      const workFns = fns.filter(k => k !== 'onTakeItem');
      const nums = new Set(item.itemUser.map(n => dex.species.get(n)?.num).filter(n => typeof n === 'number' && n !== 0));
      if (workFns.length && nums.size && workFns.every(k => {
        const cond = wholeBodyIfCondition(String(item[k]));
        if (!cond) return false;
        return splitTopLevel(cond, '&&').some(isPureSpeciesClause);
      })) {
        itemGuards.set(item.id, {
          kind: 'user',
          nums,
          events: new Set(workFns.map(k => k.slice(2))),
          pure: workFns.every(k => PURE_MOD_HOOKS.has(k) && !NON_MOD_ACTION.test(String(item[k]))),
        });
      }
    }
  }
  meta = { typeMutators, catMutators, terrainSetters, weatherSetters, itemGuards };
  STATIC_DEX_META.set(dex, meta);
  return meta;
}

function emptyMoveInfo() {
  return {
    attackTypes: new Set(),
    attackCats: new Set(),
    attackVarType: false,
    attackVarCat: false,
    defendTypes: new Set(),
    defendCats: new Set(),
    defendVarType: false,
    defendVarCat: false,
    seenNums: new Set(),
    transformed: false,
    seenStatuses: new Set(),
    seenVolatiles: new Set(),
    seenConfusion: false,
    seenDamaged: false,
    seenZeroPP: false,
    seenNegBoost: false,
    seenSoundMove: false,
    seenIntimidate: false,
    defendContact: false,
    attackPunch: false,
    seenPowder: false,
  };
}

function recordMoveEvent(info, role, move, dex = null) {
  if (!info || !move || move.effectType !== 'Move') return;
  if (role === 'attack') {
    if (move.type) info.attackTypes.add(move.type);
    if (move.category) info.attackCats.add(move.category);
    if (move.flags?.sound) info.seenSoundMove = true;
    if (move.flags?.punch || dex?.moves?.get(move.id)?.flags?.punch) info.attackPunch = true;
    if (move.onModifyType || (typeof move.onModifyMove === 'function' && /\btype\b/.test(String(move.onModifyMove)))) info.attackVarType = true;
    if (typeof move.onModifyMove === 'function' && /\bcategory\b/.test(String(move.onModifyMove))) info.attackVarCat = true;
  } else {
    if (move.type) info.defendTypes.add(move.type);
    if (move.category) info.defendCats.add(move.category);
    if (move.flags?.contact || dex?.moves?.get(move.id)?.flags?.contact) info.defendContact = true;
    if (move.onModifyType || (typeof move.onModifyMove === 'function' && /\btype\b/.test(String(move.onModifyMove)))) info.defendVarType = true;
    if (typeof move.onModifyMove === 'function' && /\bcategory\b/.test(String(move.onModifyMove))) info.defendVarCat = true;
  }
}

function stage2ARefutable(dex, field, val, looked) {
  if (field !== 'item' || !val) return true;
  const item = dex.items.get(val);
  if (!item?.exists || !looked) return false;
  if (looked.has(`#item:${item.id}`) || looked.has('#item:*')) return true;
  const checkObj = (obj) => {
    if (!obj) return false;
    for (const k of Object.keys(obj)) {
      if (!k.startsWith('on') || k.length <= 2) continue;
      if (!looked.has(k.slice(2))) continue;
      const fn = obj[k];
      if (!PURE_MOD_HOOKS.has(k) || (typeof fn === 'function' && NON_MOD_ACTION.test(String(fn)))) return true;
    }
    return false;
  };
  return checkObj(item) || checkObj(item.condition);
}

function refuteClosedEquipment({
  formatid, dex, built, bestSets, observed, channel, known, fielded, survivingItems, survivingAbilities, itemClause, deadline, eventCap = 600_000,
  eventCapMax = eventCap, wholeValuesOnly = false, battleDate = null,
}) {
  const startEv = eventsNow();
  const base = baselineClosedReplay(formatid, built, bestSets, observed, channel, known);
  const guesses = formatGuesses(formatid, battleDate);
  const formatItemFreq = new Map();
  if (guesses?.sets) {
    for (const entry of Object.values(guesses.sets)) {
      const items = entry?.items || [];
      for (let idx = 0; idx < items.length; idx++) {
        const id = toID(items[idx]);
        if (id) formatItemFreq.set(id, (formatItemFreq.get(id) || 0) + (items.length - idx));
      }
    }
  }
  // Static Showdown dex metadata: identify items whose sole looked-up handlers
  // are guarded by an unencountered move type, category or species (inert in 0
  // events) or a matched pure numeric modifier (no Stage 2A refutation or inert
  // proof possible, preserving identical Stage 2B classes).
  const dexMeta = staticDexMeta(dex);
  let anyTypeMutator = false;
  let anyCatMutator = false;
  let anyImposter = false;
  let anyTerrainSetter = false;
  let anyWeatherSetter = false;
  let anyParadoxAbility = false;
  const checkMutator = (kind, val) => {
    const id = toID(val);
    if (!id) return;
    const key = `${kind}:${id}`;
    if (dexMeta.typeMutators.has(key)) anyTypeMutator = true;
    if (dexMeta.catMutators.has(key)) anyCatMutator = true;
    if (dexMeta.terrainSetters.has(key)) anyTerrainSetter = true;
    if (dexMeta.weatherSetters.has(key)) anyWeatherSetter = true;
    if (kind === 'ability' && id === 'imposter') anyImposter = true;
    if (kind === 'ability' && (id === 'protosynthesis' || id === 'quarkdrive')) anyParadoxAbility = true;
  };
  for (const team of bestSets) {
    for (const set of team) {
      checkMutator('ability', set.ability);
      checkMutator('item', set.item);
    }
  }
  for (const { s, i } of fielded) {
    const pid = `p${s + 1}:${i}`;
    for (const a of survivingAbilities.get(pid) || []) checkMutator('ability', a);
    for (const it of survivingItems.get(pid) || []) checkMutator('item', it);
  }
  const STATEFUL_GUARDS = new Set(['status', 'confusion', 'anyStatus', 'terrain', 'damaged', 'zeroPP', 'volatiles', 'soundMove', 'pseudoWeather', 'negBoost', 'intimidate', 'weather', 'foePosBoost', 'defendContact', 'attackPunch', 'powderWeather']);
  const staticGuardStatus = (val, looked, moveInfo, terrains = base.seenTerrains, forOther = false, baseInert = true, pid = null) => {
    if (!val || !looked || !moveInfo) return null;
    const id = toID(val);
    const guard = dexMeta.itemGuards.get(id);
    if (!guard) return null;
    if (!baseInert && STATEFUL_GUARDS.has(guard.kind)) return null;
    if (looked.has('#item:*') || looked.has(`#item:${id}`) || looked.has('#grounded')
      || looked.has('TakeItem') || looked.has('EatItem') || looked.has('Fling')) return null;
    const item = dex.items.get(id);
    if (!item?.exists || item.condition) return null;
    let matchedGuard = false;
    for (const k of Object.keys(item)) {
      if (!k.startsWith('on') || k.length <= 2 || typeof item[k] !== 'function') continue;
      const evName = k.slice(2);
      if (!looked.has(evName)) continue;
      if (!guard.events.has(evName)) return null;
      matchedGuard = true;
    }
    if (!matchedGuard) return null;
    if (guard.kind === 'atkType') {
      if (anyTypeMutator || moveInfo.attackVarType) return null;
      if (!moveInfo.attackTypes.has(guard.type)) return 'inert';
      if (guard.pure && !stage2ARefutable(dex, 'item', val, looked)) return 'activePure';
      return null;
    }
    if (guard.kind === 'atkCat') {
      if (anyCatMutator || moveInfo.attackVarCat) return null;
      if (!moveInfo.attackCats.has(guard.cat)) return 'inert';
      if (guard.pure && !stage2ARefutable(dex, 'item', val, looked)) return 'activePure';
      return null;
    }
    if (guard.kind === 'defType') {
      if (anyTypeMutator || moveInfo.defendVarType) return null;
      if (!moveInfo.defendTypes.has(guard.type)) return 'inert';
      return null;
    }
    if (guard.kind === 'defCat') {
      if (anyCatMutator || moveInfo.defendVarCat) return null;
      if (!moveInfo.defendCats.has(guard.cat)) return 'inert';
      return null;
    }
    if (guard.kind === 'status') {
      if (![...guard.statuses].some(st => moveInfo.seenStatuses.has(st))) return 'inert';
      return null;
    }
    if (guard.kind === 'confusion') {
      if (!moveInfo.seenConfusion) return 'inert';
      return null;
    }
    if (guard.kind === 'anyStatus') {
      if (!looked.has('AfterSetStatus') && !moveInfo.seenStatuses.size && !moveInfo.seenConfusion) return 'inert';
      return null;
    }
    if (guard.kind === 'zeroPP') {
      if (!moveInfo.seenZeroPP) return 'inert';
      return null;
    }
    if (guard.kind === 'volatiles') {
      if (!guard.volatiles.some(v => moveInfo.seenVolatiles.has(v))) return 'inert';
      return null;
    }
    if (guard.kind === 'soundMove') {
      if (!moveInfo.seenSoundMove) return 'inert';
      return null;
    }
    if (guard.kind === 'negBoost') {
      if (!moveInfo.seenNegBoost) return 'inert';
      return null;
    }
    if (guard.kind === 'intimidate') {
      if (!moveInfo.seenIntimidate) return 'inert';
      return null;
    }
    if (guard.kind === 'foePosBoost') {
      if (!pid) return null;
      const foeTag = pid.startsWith('p1:') ? 'pb:p2' : 'pb:p1';
      if (!terrains?.has(foeTag)) return 'inert';
      return null;
    }
    if (guard.kind === 'defendContact') {
      if (!moveInfo.defendContact) return 'inert';
      return null;
    }
    if (guard.kind === 'attackPunch') {
      if (!moveInfo.attackPunch) return 'inert';
      return null;
    }
    if (guard.kind === 'powderWeather') {
      if (anyWeatherSetter) return null;
      if (!moveInfo.seenPowder && !terrains?.has('w:sandstorm') && !terrains?.has('w:hail')) return 'inert';
      return null;
    }
    if (guard.kind === 'paradoxAbility') {
      if (!anyParadoxAbility) return 'inert';
      return null;
    }
    if (guard.kind === 'terrain') {
      if (anyTerrainSetter) return null;
      if (!terrains?.has(`t:${guard.terrain}`)) return 'inert';
      return null;
    }
    if (guard.kind === 'pseudoWeather') {
      if (!terrains?.has(`p:${guard.pseudoWeather}`)) return 'inert';
      return null;
    }
    if (guard.kind === 'weather') {
      if (anyWeatherSetter) return null;
      if (!guard.weathers.some(w => terrains?.has(`w:${w}`))) return 'inert';
      return null;
    }
    if (guard.kind === 'damaged') {
      if (!moveInfo.seenDamaged) return 'inert';
      return null;
    }
    if (guard.kind === 'user') {
      if (anyImposter || moveInfo.transformed || !moveInfo.seenNums.size) return null;
      if (![...moveInfo.seenNums].some(n => guard.nums.has(n))) return 'inert';
      return null;
    }
    return null;
  };
  const priorItemsOf = (s, i) => (guesses?.sets
    ? new Map((guesses.sets[broughtSpecies(dex, bestSets[s][i].species)]?.items || []).map((id, idx) => [toID(id), idx]))
    : null);
  const isPriorityItem = (val, looked, priorItems) => {
    const id = toID(val);
    return Boolean(priorItems?.has(id) || (formatItemFreq.get(id) || 0) > 0 || effectMatchesLooked(dex, 'item', val, looked, { direct: true }));
  };

  // The budget grows with the question: a run per value a slot's handlers
  // were looked up for (an item once per ability of its holder), each about
  // the base replay's cost, up to `eventCapMax`.
  const runCost = Math.max(1, eventsNow() - startEv);
  const runsFor = new Map();
  const priorityRunsFor = new Map();
  for (const { s, i } of fielded) {
    const pid = `p${s + 1}:${i}`;
    const looked = base.lookedByPid.get(pid);
    const moveInfo = base.moveInfoByPid.get(pid);
    const abilities = (survivingAbilities.get(pid) || []).length || 1;
    const priorItems = priorItemsOf(s, i);
    for (const field of ['ability', 'item']) {
      const list = (field === 'item' ? survivingItems : survivingAbilities).get(pid) || [];
      if (list.length <= 1) continue;
      const bearing = list.filter(v => v && effectMatchesLooked(dex, field, v, looked)
        && (field !== 'item' || !staticGuardStatus(v, looked, moveInfo, base.seenTerrains, false, true, pid))
        && (!wholeValuesOnly || stage2ARefutable(dex, field, v, looked)));
      runsFor.set(`${pid}|${field}`, 1 + bearing.length * (field === 'item' ? abilities : 1));
      if (field === 'item') {
        const pri = bearing.filter(v => isPriorityItem(v, looked, priorItems)).length;
        priorityRunsFor.set(pid, 1 + pri * abilities);
      }
    }
  }
  const totalRuns = [...runsFor.values()].reduce((a, b) => a + b, 0);
  const totalPriorityItemRuns = [...priorityRunsFor.values()].reduce((a, b) => a + b, 0);
  eventCap = Math.max(eventCap, Math.min(eventCapMax, Math.ceil(runCost * totalRuns * 1.25)));
  if (globalThis.process?.env?.ENCOREABLE_CLOSED_DEBUG) {
    process.stderr.write(`[closed 2A] budget ${eventCap} (a run ${runCost}, ${totalRuns} runs, at most ${eventCapMax})\n`);
  }
  if (globalThis.process?.env?.ENCOREABLE_CLOSED_DEBUG) {
    process.stderr.write(`[closed 2A] base replay shares ${base.trustedLen} of ${base.visLines.length} lines with the replay\n`);
  }
  const unprobedItems = new Map();
  const provedInertItems = new Map();
  const provedInertAbilities = new Map();
  const refutedPairs = new Map(); // pid -> Set<"itemId|abilId">
  const markPairRefuted = (pid, itemId, abilId) => {
    let s = refutedPairs.get(pid);
    if (!s) refutedPairs.set(pid, s = new Set());
    s.add(`${itemId}|${abilId}`);
  };
  let refutedCount = 0;
  const debug = globalThis.process?.env?.ENCOREABLE_CLOSED_DEBUG
    ? (pid, field, val, why) => process.stderr.write(`[closed 2A] ${pid} ${field} ${val || '(none)'}: ${why}\n`) : () => {};

  // Whether a contradiction `r0`, read with the candidate `val` (and the
  // holder's own other field as `own` patches give it), holds under every
  // combination of the values the other hidden slots could hold that bear
  // on it.
  const proveRefuted = (s, i, field, val, r0, own = [], within = () => Date.now() < deadline && (eventsNow() - startEv) < eventCap) => {
    const ownFixed = field === 'item' || own.some(([os, oi]) => os === s && oi === i);
    // The team the run `r0` played: the rebuild's with `own` patched in (the
    // holder's other field, teammates an Item Clause repair moved). Each
    // other slot's values are tried against the value it held there.
    const teams = bestSets.map(team => team.map(set => ({ ...set })));
    for (const [os, oi, p] of own) Object.assign(teams[os][oi], p);
    teams[s][i][field] = val;
    // What the teammates were asked for on every run the proof stands on: a
    // run that asks for more widens the combinations, and they are tried again.
    const lookedAll = new Map();
    mergeLooked(lookedAll, r0.otherLooked);
    const moveInfoAll = new Map();
    mergeMoveInfo(moveInfoAll, r0.otherMoveInfo);
    const terrainsAll = new Set(r0.seenTerrains || []);
    const tried = new Set();
    for (;;) {
    const otherSlots = [];
    for (const { s: os, i: oi } of fielded) {
      const opid = `p${os + 1}:${oi}`;
      const oLook = lookedAll.get(opid);
      const oInfo = moveInfoAll.get(opid);
      for (const ofield of ['ability', 'item']) {
        if (os === s && oi === i && (ofield === field || ownFixed)) continue;
        const oList = (ofield === 'item' ? survivingItems : survivingAbilities).get(opid) || [];
        if (oList.length <= 1) continue;
        const oBase = teams[os][oi][ofield] || '';
        const bears = v => Boolean(v && effectMatchesLooked(dex, ofield, v, oLook)
          && (ofield !== 'item' || staticGuardStatus(v, oLook, oInfo, terrainsAll, true, true, opid) !== 'inert'));
        const active = oList.filter(bears);
        const baseBears = bears(oBase);
        if (!active.length && !baseBears) continue;
        // Values with no handler for anything the run looked at all play
        // alike: one of them stands for the rest, beside the base and
        // every value that bears.
        const inert = oList.find(v => v && toID(v) !== toID(oBase) && !effectMatchesLooked(dex, ofield, v, oLook))
          || oList.find(v => v && toID(v) !== toID(oBase) && !bears(v));
        const bearingVals = [oBase, ...(oList.includes('') ? [''] : []), ...active, ...(inert && baseBears ? [inert] : [])];
        const unique = [...new Map(bearingVals.map(v => [toID(v), v])).values()];
        const bearing = new Set([...active, ...(baseBears ? [oBase] : [])].map(toID));
        if (unique.length > 1) otherSlots.push({ s: os, i: oi, pid: opid, field: ofield, base: oBase, vals: unique, bearing });
      }
    }
    const comboCount = otherSlots.reduce((n, sl) => n * sl.vals.length, 1);
    if (comboCount > 64) return { refuted: false, why: `combos ${comboCount}: ${otherSlots.map(o => `${o.pid}.${o.field}x${o.vals.length}`).join(' ')}` };
    const combos = otherSlots.reduce((acc, sl) => acc.flatMap(c => sl.vals.map(v => [...c, [sl, v]])), [[]]);
    const listOf = (os, oi, f) => (f === 'item' ? survivingItems : survivingAbilities).get(`p${os + 1}:${oi}`);
    let grew = false;
    for (const combo of combos) {
      if (!within()) return { refuted: false, why: 'combo budget' };
      // The team this assignment plays, whole: every value on its slot's list,
      // and Item Clause passed. A team that breaks it is no assignment when
      // its fixed items alone break it (the candidate, values that bear,
      // slots with one value left); a value standing for quiet ones may break
      // it while another of them would not, and then that one is played.
      const played = teams.map(team => team.map(set => ({ ...set })));
      for (const [sl, v] of combo) played[sl.s][sl.i][sl.field] = v;
      for (const { s: os, i: oi } of fielded) {
        for (const f of ['item', 'ability']) {
          const list = listOf(os, oi, f);
          if (list && !list.some(v => toID(v) === toID(played[os][oi][f] || ''))) {
            return { refuted: false, why: `plays ${f} ${played[os][oi][f] || '(none)'} on p${os + 1}:${oi}, off its list` };
          }
        }
      }
      const completion = [];
      if (itemClause && itemClauseProblems(formatid, played[s])?.length) {
        const fixedIdx = new Set([
          ...(field === 'item' ? [i] : []),
          ...combo.filter(([sl, v]) => sl.s === s && sl.field === 'item' && v && sl.bearing.has(toID(v))).map(([sl]) => sl.i),
          ...fielded.filter(({ s: os, i: oi }) => os === s && !(oi === i && field === 'item') && listOf(os, oi, 'item')?.length === 1)
            .map(({ i: oi }) => oi),
        ]);
        const fixed = [...fixedIdx].map(oi => played[s][oi]);
        if (itemClauseProblems(formatid, fixed)?.length) continue;
        // The fixed items pass: a quiet stand-in breaks it. Another value on
        // that slot's list that bears on nothing the run looked at stands in
        // instead, and the team it makes is played; with none, nothing is proved.
        const holders = [...fixed];
        for (let oi = 0; oi < played[s].length; oi++) {
          if (fixedIdx.has(oi)) continue;
          const set = played[s][oi];
          if (!itemClauseProblems(formatid, [...holders, set])?.length) { holders.push(set); continue; }
          const oLook = lookedAll.get(`p${s + 1}:${oi}`);
          const sl = combo.find(([c]) => c.s === s && c.i === oi && c.field === 'item')?.[0];
          const swap = (listOf(s, oi, 'item') || [])
            .filter(v => toID(v) !== toID(set.item || '') && !(v && (sl?.bearing.has(toID(v)) || effectMatchesLooked(dex, 'item', v, oLook))))
            .find(v => !itemClauseProblems(formatid, [...holders, { ...set, item: v }])?.length);
          if (swap === undefined) {
            return { refuted: false, why: `item clause with a quiet stand-in, none legal: ${JSON.stringify(combo.map(([c, v]) => [c.pid, c.field, v]))}` };
          }
          played[s][oi] = { ...set, item: swap };
          holders.push(played[s][oi]);
          completion.push([s, oi, { item: swap }]);
        }
        if (itemClauseProblems(formatid, played[s])?.length) {
          return { refuted: false, why: `item clause with a quiet stand-in: ${JSON.stringify(combo.map(([c, v]) => [c.pid, c.field, v]))}` };
        }
      }
      const patches = [
        ...combo.filter(([sl, v]) => toID(v) !== toID(sl.base) && !completion.some(([cs, ci]) => cs === sl.s && ci === sl.i && sl.field === 'item'))
          .map(([sl, v]) => [sl.s, sl.i, { [sl.field]: v }]),
        ...completion,
      ];
      if (!patches.length) continue;
      const key = JSON.stringify(patches);
      if (tried.has(key)) continue;
      tried.add(key);
      const changed = [...own, ...patches];
      let rc = guardedClosedCandidate(formatid, dex, base, bestSets, channel, known, s, i, field, val, changed, { within });
      // A teammate can expose this very assignment before the original
      // candidate gets to act. Guard that teammate from the start on the
      // same whole team, with its own dice, HP and lookup proof. Only a
      // concrete value that bears can do this, never a quiet stand-in.
      if (rc.contradicted && !rc.ours && rc.kind === 'line') {
        for (const [sl, v] of combo) {
          if (!sl.bearing.has(toID(v)) || toID(v) === toID(sl.base)) continue;
          if (!within()) return { refuted: false, why: 'combo budget' };
          const alt = guardedClosedCandidate(formatid, dex, base, bestSets, channel, known,
            sl.s, sl.i, sl.field, v, [[s, i, { [field]: val }], ...changed], { within });
          if (alt.contradicted && alt.ours && alt.kind === 'line' && alt.divIdx === rc.divIdx && alt.actual === rc.actual) {
            rc = alt;
            count('closed assignments refuted by a teammate');
            break;
          }
        }
      } else if (!rc.contradicted && rc.refusedTurn >= 0 && typeof rc.why === 'string' && rc.why.startsWith('unshown-refusal')) {
        for (const [sl, v] of combo) {
          if (!sl.bearing.has(toID(v)) || toID(v) === toID(sl.base)) continue;
          if (!within()) return { refuted: false, why: 'combo budget' };
          const alt = guardedClosedCandidate(formatid, dex, base, bestSets, channel, known,
            sl.s, sl.i, sl.field, v, [[s, i, { [field]: val }], ...changed], { within });
          if (alt.contradicted && alt.ours && alt.kind === 'choice' && alt.turn === rc.refusedTurn) {
            rc = alt;
            count('closed assignments refuted by a teammate');
            break;
          }
        }
      }
      if (!rc.contradicted || !rc.ours) return { refuted: false, why: `combo (${rc.why ?? "not the candidate's line"}): ${JSON.stringify(patches)}` };
      if (mergeLooked(lookedAll, rc.otherLooked)) grew = true;
      if (mergeMoveInfo(moveInfoAll, rc.otherMoveInfo)) grew = true;
      if (mergeSet(terrainsAll, rc.seenTerrains)) grew = true;
    }
    if (!grew) return { refuted: true };
    }
  };

  const makeSlotRunner = (s, i, field, slotCap) => {
    const pid = `p${s + 1}:${i}`;
    const survMap = field === 'item' ? survivingItems : survivingAbilities;
    const curList = survMap.get(pid) || [];
    if (curList.length <= 1) return null;
    let slotUsed = 0;
    const looked = base.lookedByPid.get(pid);
    const baseMoveInfo = base.moveInfoByPid.get(pid);
    const baseVal = bestSets[s][i][field] || '';
    const inertSet = field === 'item'
      ? (provedInertItems.get(pid) || (provedInertItems.set(pid, new Set()), provedInertItems.get(pid)))
      : (provedInertAbilities.get(pid) || (provedInertAbilities.set(pid, new Set()), provedInertAbilities.get(pid)));

    const damagedCache = new Map();
    const wasDamaged = p => {
      if (!damagedCache.has(p)) damagedCache.set(p, base.hpBeforeLine(p, base.visLines.length).everDamaged);
      return damagedCache.get(p);
    };
    const valBears = r => r.effectActed || r.xReadStat || r.xDrewRng || r.xReadUnknownMoves
      || [...r.xReadHp].some(wasDamaged);
    let curCap = slotCap;
    let activeStart = -1;
    const slotElapsed = () => slotUsed + (activeStart >= 0 ? eventsNow() - activeStart : 0);
    const withinBudget = () => Date.now() < deadline && (eventsNow() - startEv) < eventCap && slotElapsed() < curCap;

    // The rebuild's own value under each of the holder's abilities, a run
    // each: what its handlers were asked for there, when it reached the end.
    const holderAbilities = field === 'item'
      ? [...new Map((survivingAbilities.get(pid) || [bestSets[s][i].ability || '']).map(v => [toID(v), v])).values()]
      : [null];
    const baseAbil = bestSets[s][i].ability || '';
    const onlyNeedOne = wholeValuesOnly && holderAbilities.length > 1 &&
      holderAbilities.some(abil => toID(abil) === toID(baseAbil));
    const baseRuns = new Map();
    const baseRun = abil => {
      const key = abil === null ? '' : toID(abil);
      if (!baseRuns.has(key)) {
        const own = abil !== null && toID(abil) !== toID(bestSets[s][i].ability || '') ? [[s, i, { ability: abil }]] : [];
        const ev = eventsNow();
        const nested = activeStart >= 0;
        if (!nested) activeStart = ev;
        try {
          baseRuns.set(key, withinBudget() ? guardedClosedCandidate(formatid, dex, base, bestSets, channel, known, s, i, field, baseVal, own) : null);
        } finally {
          const spent = eventsNow() - ev;
          if (!nested) { slotUsed += spent; activeStart = -1; }
          count('closed 2A base value runs events', spent);
        }
      }
      return baseRuns.get(key);
    };
    // A value no handler of which Showdown asked for does nothing: under the
    // rebuild's ability, by the base replay; under another, by that
    // ability's own run, which must reach the replay's end.
    const unasked = val => !effectMatchesLooked(dex, field, val, looked) && holderAbilities.every(abil => {
      if (abil === null || toID(abil) === toID(bestSets[s][i].ability || '')) return true;
      const rb = baseRun(abil);
      return Boolean(rb) && !rb.contradicted && rb.divIdx >= base.visLines.length
        && !effectMatchesLooked(dex, field, val, rb.targetLooked);
    });
    const staticInert = (val, baseInert = true) => field === 'item' && Boolean(val)
      && staticGuardStatus(val, looked, baseMoveInfo, base.seenTerrains, false, baseInert, pid) === 'inert'
      && holderAbilities.every(abil => {
        if (abil === null || toID(abil) === toID(bestSets[s][i].ability || '')) return true;
        const rb = baseRun(abil);
        return Boolean(rb) && !rb.contradicted && rb.divIdx >= base.visLines.length
          && (!effectMatchesLooked(dex, 'item', val, rb.targetLooked)
            || staticGuardStatus(val, rb.targetLooked, rb.targetMoveInfo, rb.seenTerrains, false, baseInert, pid) === 'inert');
      });
    const staticActivePure = (val, baseInert = true) => field === 'item' && Boolean(val)
      && staticGuardStatus(val, looked, baseMoveInfo, base.seenTerrains, false, baseInert, pid) === 'activePure'
      && holderAbilities.every(abil => {
        if (abil === null || toID(abil) === toID(bestSets[s][i].ability || '')) return true;
        const rb = baseRun(abil);
        return Boolean(rb) && !rb.contradicted && rb.divIdx >= base.visLines.length
          && !stage2ARefutable(dex, 'item', val, rb.targetLooked)
          && (!effectMatchesLooked(dex, 'item', val, rb.targetLooked)
            || staticGuardStatus(val, rb.targetLooked, rb.targetMoveInfo, rb.seenTerrains, false, baseInert, pid) === 'activePure');
      });

    // Whether the rebuild's own value did anything: one that did nothing
    // plays as every other value that does nothing.
    if (baseVal) {
      if (unasked(baseVal) || staticInert(baseVal)) {
        inertSet.add(toID(baseVal));
      } else if (withinBudget()) {
        // Quiet to the replay's end under each of the holder's abilities.
        const quiet = holderAbilities.every(abil => {
          const rb = baseRun(abil);
          return Boolean(rb) && !valBears(rb) && rb.divIdx >= base.visLines.length;
        });
        if (quiet) inertSet.add(toID(baseVal));
      }
    }

    const baseIsInert = !baseVal || inertSet.has(toID(baseVal));

    const refutedIds = new Set();
    const comboBlocked = [];
    const itemEquiv = field === 'item' && !itemClause ? itemEquivMap(dex) : null;
    const equivOutcome = itemEquiv ? new Map() : null;
    const canShareEquiv = (id) => {
      if (!itemEquiv || !id) return undefined;
      const eq = itemEquiv.get(id);
      if (eq === undefined) return undefined;
      if (looked?.has('#item:*') || looked?.has(`#item:${id}`)) return undefined;
      for (const abil of holderAbilities) {
        if (abil === null || toID(abil) === toID(bestSets[s][i].ability || '')) continue;
        const rb = baseRun(abil);
        if (!rb || rb.contradicted || rb.divIdx < base.visLines.length
          || rb.targetLooked?.has('#item:*') || rb.targetLooked?.has(`#item:${id}`)) return undefined;
      }
      return eq;
    };
    const runValues = (values, capOverride = null) => {
      if (capOverride !== null) curCap = capOverride;
      activeStart = eventsNow();
      try {
      for (const val of values) {
        const valId = toID(val);
        if (valId === toID(baseVal) || refutedIds.has(valId)) continue;
        if (val && unasked(val)) {
          inertSet.add(valId);
          debug(pid, field, val, 'never looked at');
          continue;
        }
        if (val && staticInert(val, baseIsInert)) {
          inertSet.add(valId);
          count('closed items statically inert by guard');
          debug(pid, field, val, 'statically inert by guard');
          continue;
        }
        const eq = equivOutcome && val ? canShareEquiv(valId) : undefined;
        if (eq !== undefined && equivOutcome.has(eq)) {
          const cached = equivOutcome.get(eq);
          count('closed 2A mechanically identical items reused');
          if (cached.inert) inertSet.add(valId);
          if (cached.allRefuted) {
            refutedCount++;
            refutedIds.add(valId);
            count(`closed ${field} refuted by simulator`);
            debug(pid, field, val, 'refuted via mechanically identical peer');
          } else {
            for (const abilId of cached.refutedAbils) markPairRefuted(pid, valId, abilId);
            debug(pid, field, val, `kept via mechanically identical peer${cached.inert ? ' (inert)' : ''}`);
          }
          continue;
        }
        if (val && staticActivePure(val, baseIsInert)) {
          count('closed pure modifiers skipped by matched guard');
          debug(pid, field, val, 'active pure modifier skipped');
          continue;
        }
        if (wholeValuesOnly && field === 'item' && val && !stage2ARefutable(dex, field, val, looked)
          && holderAbilities.every(abil => {
            if (abil === null || toID(abil) === toID(bestSets[s][i].ability || '')) return true;
            const rb = baseRun(abil);
            return Boolean(rb) && !rb.contradicted && rb.divIdx >= base.visLines.length
              && !stage2ARefutable(dex, field, val, rb.targetLooked);
          })) {
          debug(pid, field, val, 'pure modifier skipped');
          continue;
        }
        if (!withinBudget()) {
          if (field === 'item' && val) {
            if (!unprobedItems.has(pid)) unprobedItems.set(pid, new Set());
            unprobedItems.get(pid).add(toID(val));
          }
          debug(pid, field, val, `budget (slot ${slotElapsed()} of ${curCap}, stage ${eventsNow() - startEv} of ${eventCap})`);
          continue;
        }
        const valEv = eventsNow();
        // Bound any single item's pre/post-dice and teammate sweep so one
        // expensive sweep cannot consume the slot's budget and starve later
        // priority items (Assault Vest, Life Orb, Leftovers, Choice items).
        const perValCap = field === 'item' ? Math.max(30 * runCost, Math.floor(curCap / 3)) : curCap;
        const valWithin = () => withinBudget() && (eventsNow() - valEv) < perValCap;
        const r0 = guardedClosedCandidate(formatid, dex, base, bestSets, channel, known, s, i, field, val, [], { within: valWithin });
        // An item is tried with each of its holder's own abilities: a pair
        // goes when its run contradicts the replay under every combination
        // of the other hidden slots, and the item when every pair goes. It
        // does nothing only if it does nothing with every one of them.
        // The EV pass consumes only whole-value exclusions. An open
        // run with the rebuild's surviving ability already keeps the
        // item. Do not claim it was inert under the untried abilities.
        const pairs = onlyNeedOne && !r0.contradicted ? [baseAbil] : holderAbilities;
        let bearsAny = Boolean(val && valBears(r0));
        // Whether every run, under each of the holder's abilities, reached the
        // replay's end: a run that stopped proves nothing past the stop.
        let ranOut = pairs === holderAbilities && r0.divIdx >= base.visLines.length;
        let pairsLeft = 0;
        const tryPair = (abil) => {
          const own = field === 'item' && toID(abil) !== toID(baseAbil) ? [[s, i, { ability: abil }]] : [];
          const r = own.length ? guardedClosedCandidate(formatid, dex, base, bestSets, channel, known, s, i, field, val, own, { within: valWithin }) : r0;
          if (own.length && valBears(r)) bearsAny = true;
          if (r.divIdx < base.visLines.length) ranOut = false;
          if (!r.contradicted) return { refuted: false, why: r.why, at: r.divIdx };
          if (own.length && !r.ours) return { refuted: false, why: `not the item's own line (${JSON.stringify(r.expected)} -> ${JSON.stringify(r.actual)})`, at: r.divIdx };
          const pEv = eventsNow();
          try { return proveRefuted(s, i, field, val, r, own, valWithin); } finally { count('closed 2A proofs over the other hidden slots events', eventsNow() - pEv); }
        };
        const outcomes = [];
        for (const abil of pairs) {
          if (!valWithin()) { outcomes.push({ abil, refuted: false, why: 'budget' }); bearsAny = true; continue; }
          outcomes.push({ abil, ...tryPair(abil) });
        }
        // A run that stopped early proves nothing of what the value would do
        // after: it does nothing only if its run reached the replay's end.
        if (val && !bearsAny && ranOut) {
          inertSet.add(valId);
          debug(pid, field, val, `plays as inert (acted ${r0.effectActed})`);
        }
        const refutedOutcomes = outcomes.filter(o => o.refuted);
        const capped = outcomes.some(o => o.why === 'budget' || /budget|pre-dice>|post-dice>|combos /.test(o.why || ''));
        if (eq !== undefined && !capped && !r0.targetLooked?.has('#item:*') && !r0.targetLooked?.has(`#item:${valId}`)) {
          equivOutcome.set(eq, {
            inert: Boolean(val && !bearsAny && ranOut),
            allRefuted: refutedOutcomes.length === outcomes.length,
            refutedAbils: refutedOutcomes.map(o => toID(o.abil)),
          });
        }
        if (refutedOutcomes.length === outcomes.length) {
          debug(pid, field, val, `refuted (${r0.kind ?? 'by pairs'} ${JSON.stringify(r0.expected)} -> ${JSON.stringify(r0.actual)}${field === 'item' ? `, with ${holderAbilities.length} abilities` : ''})`);
          refutedCount++;
          refutedIds.add(valId);
          count(`closed ${field} refuted by simulator`);
          count('closed 2A value runs, refuted events', eventsNow() - valEv);
          continue;
        }
        count(`closed 2A value runs, kept${capped ? ' at a cap' : ''} events`, eventsNow() - valEv);
        for (const o of refutedOutcomes) markPairRefuted(pid, toID(val), toID(o.abil));
        const keptOutcomes = outcomes.filter(o => !o.refuted);
        if (field === 'item' && keptOutcomes.length && keptOutcomes.every(o => typeof o.why === 'string' && o.why.startsWith('combo') && !o.why.includes('budget'))) {
          comboBlocked.push(val);
        }
        pairsLeft = outcomes.length - refutedOutcomes.length;
        debug(pid, field, val, `kept: ${keptOutcomes.map(o => `${o.abil ?? ''} ${o.why}${o.at !== undefined && !['same-log', 'hp-only'].includes(o.why) ? ` at ${o.at}` : ''}`).join('; ')}${refutedOutcomes.length ? ` (pairs refuted with ${refutedOutcomes.map(o => o.abil)})` : ''}${pairsLeft ? '' : ''}`);
      }
      } finally {
        if (activeStart >= 0) { slotUsed += eventsNow() - activeStart; activeStart = -1; }
      }
      const kept = curList.filter(v => !refutedIds.has(toID(v)));
      if (kept.length) survMap.set(pid, kept);
    };

    if (field === 'ability') return { runAll: () => runValues(curList) };

    // Read each item's callbacks once to rank it. Keep the same stable
    // order within all three passes, even where the budget ends early.
    const priorItems = priorItemsOf(s, i);
    const ranked = curList.map(val => {
      const id = toID(val);
      return {
        val,
        refutable: stage2ARefutable(dex, field, val, looked),
        prior: priorItems?.get(id) ?? 1e6,
        frequency: formatItemFreq.get(id) || 0,
      };
    });
    ranked.sort((a, b) => b.refutable - a.refutable || a.prior - b.prior || b.frequency - a.frequency);
    const entryList = [], restPriorityList = [], tailList = [];
    for (const { val } of ranked) {
      if (!isPriorityItem(val, looked, priorItems)) {
        tailList.push(val);
        continue;
      }
      const it = val && dex.items.get(val);
      if (it?.exists && (typeof it.onStart === 'function' || typeof it.onSwitchIn === 'function'
        || typeof it.onTerrainChange === 'function' || typeof it.onDisableMove === 'function')) entryList.push(val);
      else restPriorityList.push(val);
    }
    return {
      runEntry: () => { if (entryList.length) runValues(entryList); },
      runPriority: () => runValues(restPriorityList),
      runComboRetry: () => {
        if (!comboBlocked.length) return;
        const todo = comboBlocked.splice(0).filter(v => !refutedIds.has(toID(v)));
        if (todo.length) runValues(todo);
      },
      runTail: cap => runValues(tailList, cap),
      hasTail: tailList.length > 0,
    };
  };

  // The caller closes the base: Stage 2B's probes still read HP witnesses
  // off its battle, which closing destroys.
  try {
    for (const { s, i } of fielded) {
      const pid = `p${s + 1}:${i}`;
      const cap = Math.max(100_000, Math.floor(eventCap * (runsFor.get(`${pid}|ability`) || 0) / Math.max(1, totalRuns)));
      makeSlotRunner(s, i, 'ability', cap)?.runAll();
    }
    // Two-phase item scheduling: test entry-announcement items across all slots
    // first so teammates' Air Balloon/Booster Energy/Seeds are eliminated before
    // combo proofs, then remaining priority items, then re-check combo-blocked
    // items once teammates' lists have shrunk, then the long tail.
    const itemRunners = [];
    const remainingAfterAbil = Math.max(100_000, eventCap - (eventsNow() - startEv));
    for (const { s, i } of fielded) {
      const pid = `p${s + 1}:${i}`;
      const pShare = Math.floor(remainingAfterAbil * (priorityRunsFor.get(pid) || 0) / Math.max(1, totalPriorityItemRuns));
      const pCap = Math.max(80_000, pShare);
      const runner = makeSlotRunner(s, i, 'item', pCap);
      if (runner) itemRunners.push(runner);
    }
    const beforeItems = refutedCount;
    for (const runner of itemRunners) runner.runEntry();
    for (const runner of itemRunners) runner.runPriority();
    if (refutedCount > beforeItems) {
      for (let round = 0; round < 2; round++) {
        const before = refutedCount;
        for (const runner of itemRunners) runner.runComboRetry();
        if (refutedCount === before) break;
      }
    }
    for (const runner of itemRunners) {
      if (runner.hasTail) runner.runTail(eventCap);
    }
  } catch (error) {
    base.close();
    throw error;
  }

  // The caller closes `base` when it has no more candidates to try.
  return { base, unprobedItems, provedInertItems, provedInertAbilities, refutedPairs, refutedCount, prove: proveRefuted };
}

function propagateClosedItemClause(sets, known, survivingItems, itemClause) {
  if (!itemClause) return false;
  let changedAny = false;
  for (let changed = true; changed;) {
    changed = false;
    for (const [s, team] of sets.entries()) {
      if (known?.[s]) continue;
      const locked = new Map(); // itemId -> ownerPid
      for (let i = 0; i < team.length; i++) {
        const pid = `p${s + 1}:${i}`;
        const items = survivingItems.get(pid);
        if (items?.length === 1 && items[0]) locked.set(toID(items[0]), pid);
      }
      if (!locked.size) continue;
      for (let i = 0; i < team.length; i++) {
        const pid = `p${s + 1}:${i}`;
        const items = survivingItems.get(pid);
        if (!items || items.length <= 1) continue;
        const next = items.filter(it => !it || !locked.has(toID(it)) || locked.get(toID(it)) === pid);
        if (next.length && next.length < items.length) {
          survivingItems.set(pid, next);
          changed = true;
          changedAny = true;
        }
      }
    }
  }
  return changedAny;
}

/**
 * One Pokemon's evidence passes, a nature at a time, each read once for all
 * the natures that give the same on everything the pass read of its nature
 * (`natureRead`) and that start from the same knowledge. `pass` runs one.
 * `ENCOREABLE_VERIFY_NATURES` runs every nature and compares.
 */
function natureReader(dex, id) {
  const verify = !!globalThis.process?.env?.ENCOREABLE_VERIFY_NATURES;
  const done = [];
  const alike = (a, b, bits) => {
    if (bits & NATURE_ITSELF) return false;
    const [x, y] = [a, b].map(n => dex.natures.get(n));
    return Object.entries(NATURE_STATS).every(([s, bit]) => !(bits & bit)
      || ((x.plus === s) === (y.plus === s) && (x.minus === s) === (y.minus === s)));
  };
  const said = p => JSON.stringify([
    (r => r && [Array.from(r.keys).sort((x, y) => x - y), FLAT.map(s => Array.from(r.flat[s])),
      Object.entries(r.ties || {}).map(([n, t]) => [n, Array.from(t)]).sort(), [...(r.lent || [])].sort()])(p.recs.find(x => x.id === id)),
    (p.checks || []).map(c => [c.turn, c.what, c.reason]),
    (p.events || []).map(e => [e.turn, e.what, e.cuts.find(c => c.id === id) || null]),
  ]);
  return async (nature, sub, pass) => {
    const from = done.find(d => alike(d.nature, nature, d.pass.natureRead) && sameNatureKnowledge(d.sub, sub));
    if (from && !verify) {
      count('nature passes shared by natures that read alike');
      creditReused(from.events);
      return { pass: from.pass, shared: true };
    }
    // The caller narrows its knowledge in place once the pass is read.
    const before = cloneKnowledge(new Map([[id, sub]])).get(id);
    const start = readingEvents() + reusedRowEvents;
    const read = await pass();
    const events = readingEvents() + reusedRowEvents - start;
    if (from && said(from.pass) !== said(read)) {
      throw new Error(`VERIFY_NATURES: ${id} reads otherwise as ${nature} than as ${from.nature} (read ${from.pass.natureRead})`);
    }
    if (!from && read.natureRead !== undefined && !read.hiddenTaint) done.push({ nature, sub: before, pass: read, events });
    return { pass: read, shared: false };
  };
}

async function settleClosedFocus({
  inputLog, observed, channel, baseKnowledge, focusId, hidden, cache = new Map(), simCache, disguiseCandidates, deadline,
  eventDeadline = Infinity, maxPasses = 2, naturePasses = true, unchangedSkipIds = null, focusSet = null, beforeTurn,
}) {
  const kn = cloneKnowledge(baseKnowledge);
  let cutShort = false;
  const activeHidden = hidden && Object.keys(hidden).length ? hidden : null;
  let orders = [];
  let anyMoved = false;
  let prevMovedNatures = null;
  for (let pass = 0; pass < maxPasses; pass++) {
    if (pass > 0 && (Date.now() >= deadline || readingEvents() >= eventDeadline)) break;
    const basePass = await readEvidence({
      inputLog, observed, channel, knowledge: kn, cache, simCache, record: false,
      joints: false, hidden: activeHidden, natureHits: { project: focusId || true }, disguiseCandidates, focusSet, beforeTurn,
    });
    orders = basePass.orders || [];
    let moved = false;
    for (const r of basePass.recs) {
      if (focusId && r.id !== focusId) continue;
      moved = intersectKnowledge(kn.get(r.id), r.keys, r.flat, r.ties, null, r.natureSupport) || moved;
    }
    moved = orderSpeeds(kn, orders) || moved;
    for (const [id, k] of kn) if (!focusId || id === focusId) moved = tighten(k) || moved;

    const targetIds = !naturePasses ? [] : focusId
      ? [focusId].filter(id => basePass.recs.some(r => r.id === id && r.seen && r.needsNaturePass))
      : basePass.recs.filter(r => r.seen && r.needsNaturePass).map(r => r.id);

    let subMovedAny = false;
    const nextMovedNatures = new Map();
    const recById = unchangedSkipIds ? new Map(basePass.recs.map(r => [r.id, r])) : null;
    for (const id of targetIds) {
      const k = kn.get(id);
      if (!k?.natures || isEmptiedKn(k)) continue;
      if (pass === 0 && !moved && unchangedSkipIds) {
        const rec = recById.get(id);
        const touched = unchangedSkipIds.has(id)
          || [...(rec?.partners || []), ...(rec?.coupled || [])].some(p => unchangedSkipIds.has(p))
          || orders.some(o => (o.fast === id && unchangedSkipIds.has(o.slow)) || (o.slow === id && unchangedSkipIds.has(o.fast)));
        if (!touched) continue;
      }
      const runOnly = pass > 0 && !moved ? prevMovedNatures?.get(id) : null;
      if (pass > 0 && !moved && !runOnly?.size) continue;
      let subMoved = false;
      const movedSet = new Set();
      const readNature = natureReader(Dex, id);
      for (const [nat, sub] of k.natures) {
        if (isEmptiedKn(sub)) continue;
        if (runOnly && !runOnly.has(nat)) continue;
        if (Date.now() >= deadline || readingEvents() >= eventDeadline) { cutShort = true; break; }
        const passKn = new Map(kn);
        passKn.set(id, sub);
        const { pass: subPass } = await readNature(nat, sub, () => readEvidence({
          inputLog, observed, channel, knowledge: passKn, cache, simCache, record: false,
          joints: false, hidden: activeHidden, natureHits: id, natureOf: id, disguiseCandidates, focusSet, beforeTurn,
        }));
        const r = subPass.recs.find(x => x.id === id);
        if (r && intersectKnowledge(sub, r.keys, r.flat, r.ties)) {
          tighten(sub);
          subMoved = true;
          movedSet.add(nat);
        }
      }
      if (subMoved) {
        syncKnowledge(k);
        subMovedAny = true;
        nextMovedNatures.set(id, movedSet);
      }
    }
    if (subMovedAny) {
      orderSpeeds(kn, orders);
      for (const [id, k] of kn) if (!focusId || id === focusId) tighten(k);
    }
    if (moved || subMovedAny) anyMoved = true;
    prevMovedNatures = nextMovedNatures;
    if (!moved && !subMovedAny) break;
    if (focusId && isEmptiedKn(kn.get(focusId))) break;
  }
  const focusKn = focusId ? kn.get(focusId) : null;
  return { knowledge: kn, focusKn, orders, empty: focusId ? isEmptiedKn(focusKn) : false, moved: anyMoved, cutShort };
}

// Every closed Stage 2 budget, times this.
const STAGE2_SCALE = 1;
// Stage 2's budgets grow with the question, independently of the climb
// to the witness. Include the measured cost of repeated equipment rows
// so sharing the work across natures does not starve the later proofs.
const STAGE2_QUESTION = 2;
// A quick rebuild from a VGC player's view still leaves a few classes worth
// reading to the end. A spectator's are too many for a floor to finish, and in
// the other formats it narrowed nothing.
const STAGE2_LEAST = 10_000_000;
const rowWork = new WeakMap();
const priorReading = best => (best?.work?.events || 0) + (rowWork.get(best)?.adjustment || 0);
const stage2Question = (best, least = 1) => {
  const prior = priorReading(best) + (rowWork.get(best)?.reused || 0);
  const events = Math.max(least, STAGE2_QUESTION * prior);
  count('closed stage 2 budget basis', events);
  return events;
};
// A Stage 2B read: one evidence pass, its hits read over the natures left
// open, none read again a nature at a time. Reading each class so leaves
// more narrowed for the events than reading fewer classes to the end.
const QUICK_READ = { maxPasses: 1, naturePasses: false };

function groupedItems(dex, items, separate) {
  const groups = [];
  // Spread similar callbacks across groups so that the product
  // of relevant alternatives is likelier to fit for each hit.
  const signature = item => Object.keys(dex.items.get(item)).filter(k => k.startsWith('on')).sort().join();
  const rest = [];
  for (const item of items) {
    if (separate.has(toID(item))) groups.push({ item });
    else rest.push({ item, key: signature(item) });
  }
  rest.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  // The number of groups only orders the work. Each prepared hit
  // still checks its entire product of relevant answers or declines.
  const pools = Array.from({ length: Math.min(7, rest.length) }, () => []);
  for (const [k, { item }] of rest.entries()) pools[k % pools.length].push(item);
  for (const pool of pools) groups.push({ pool });
  return groups;
}

// Two equipment classes may leave exactly the same spread tables. Check
// the individual natures too: equal unions can hide different restrictions.
// sameNatureKnowledge declines keyed pair ties it cannot compare.
function sameClassKnowledge(a, b) {
  if (a === b) return true;
  const same = (x, y) => x.nature === y.nature && x.budgeted === y.budgeted && sameNatureKnowledge(x, y);
  if (a.natures?.size !== b.natures?.size || !same(a, b)) return false;
  if (a.natures) {
    const others = b.natures.entries();
    for (const [name, sub] of a.natures) {
      const [other, there] = others.next().value;
      if (name !== other || !same(sub, there)) return false;
    }
  }
  return true;
}

// For one group and one bound only. A class changes by replacing its
// knowledge, never by editing a shared table. A split can therefore keep
// the original on one side and intersect the other independently.
function byClassKnowledge(read) {
  const results = new Map();
  return kn => {
    if (!results.has(kn)) results.set(kn, read(kn));
    else count('closed item group class reads shared');
    return results.get(kn);
  };
}

// How many whole teams a one-sided game's opening tries, and the events the
// equipment climb may then take before the rest of that search.
const OPENING_TRIALS = 48;
const FIRST_GUESS_EVENTS = 3_000_000;
const CLIMB_EVENTS = 8_000_000;
// Without either team to go by the climb is the last resort, and would not end.
const SPECTATOR_CLIMB_EVENTS = 40_000_000;

async function inferClosed(options, { absorb, work, warnings, lost, limits, blank }) {
  const { formatid, known, observed, channel = 1, budgetScale = 1, deadline = Infinity, wide = false, start = 'default' } = options;
  const player = expandedFormat(formatid) || closedPlayerView(formatid, channel);
  const stage2Least = !expandedFormat(formatid) && player ? STAGE2_LEAST : 1;
  const usage = player ? closedUsageFor(formatid, options.battleDate, options.usageFormat) : null;
  const dex = Dex.forFormat(formatid);
  const lines = observed.filter(l => typeof l === 'string');
  const { itemClause } = formatItems(formatid);
  const baseOf = sp => toID(dex.species.get(String(sp || '').replace(/-\*$/, '')).baseSpecies || sp);

  // The spectator has neither team to anchor an equipment search. Try
  // one legal completion of each priority pool first, under each reading of who
  // came in where a Pokemon could have been the Illusion user. Keep the original
  // pools intact for when the trial falls short.
  const spectator = /^gen9championsvgc2026regmd(?:bo3)?$/.test(baseFormat(formatid)) && channel === 0 &&
    !known.some(Boolean) && !options.pin && !options.forced?.length &&
    options.sets.every(team => team.every(set => set.boxes));
  // With one side known, open with a few of the same trials, then the likeliest
  // equipment, and hand what neither rebuilds to the rest of that search.
  const oneSided = player && !expandedFormat(formatid) && known.some(Boolean) && !options.pin &&
    !options.forced?.length && !wide && start === 'default' &&
    options.sets.every((team, s) => known[s] || team.every(set => set.boxes));
  const propose = !options.pin && (expandedFormat(formatid) || spectator || oneSided) &&
    !trainingFor(formatid).evs ? async (sets, forced = options.forced) => inferOnce({
      ...options, sets, forced, hypotheses: false, noRestarts: true, readings: false, joints: false,
      proposeOnly: true, hidden: null, truth: null, parallel: null, deferSharedAttacks: true, readAhead: true,
      maxRounds: 6, maxProbes: 160, spend: { rebuilds: 18 * budgetScale, fruitless: new Set() },
      eventDeadline: Math.min(options.eventDeadline ?? Infinity, readingEvents() + 550_000 * budgetScale),
    }) : null;
  let playback = expandedFormat(formatid) ? await searchReadings(options, propose) : null;
  if (spectator) {
    const trial = await searchReadings(options, propose, { priorityPools: true });
    if (trial?.built.report.complete) {
      count('closed legal spectator starts rebuilt');
      playback = trial;
    }
  }
  let currentSets = cloneTeamsWithBoxes(playback?.sets || options.sets);
  const fielded = [];
  const ruled = new Map();
  for (const [s, team] of currentSets.entries()) {
    if (known?.[s] || !team.some(x => x?.boxes)) continue;
    const side = `p${s + 1}`;
    for (const [i, set] of team.entries()) {
      if (!set?.boxes) continue;
      const key = `${s}:${i}`;
      ruled.set(key, new Set());
      const entered = couldDisguise(dex, set) || lines.some((l) => {
        const p = l.split('|');
        return ['switch', 'drag', 'replace'].includes(p[1]) && identSide(p[2]) === side
          && (identName(p[2]) === (set.name || set.species) || baseOf(p[3]?.split(',')[0]) === baseOf(set.species));
      });
      if (entered) fielded.push({ s, i, key });
    }
  }

  const available = closedEquipmentCandidates(formatid, dex, usage, options.sets, options.pin);
  // Teams that rebuild the log can hold what few people use, where nothing
  // common plays it (an Incineroar that enters without Intimidate). What such a
  // team holds outside the usage cut is possible, whatever its share: the item
  // it held, and of the few abilities a species has, every one. The log says
  // nothing about what a Pokemon that stayed on the bench holds.
  const beyond = new Set();
  const candidatesFor = (s, i, field, teams = currentSets) => available(s, i, field, teams, beyond.size
    ? value => beyond.has(`${s}:${i}:${field}`) || beyond.has(`${s}:${i}:${field}:${toID(value)}`) : null);
  const admit = (teams) => {
    for (const { s, i } of fielded) {
      const set = teams[s][i];
      for (const field of ['item', 'ability']) {
        if (set.boxes?.[field] !== 'assumed' || candidatesFor(s, i, field, teams).some(x => toID(x) === toID(set[field]))) continue;
        beyond.add(field === 'item' ? `${s}:${i}:item:${toID(set.item)}` : `${s}:${i}:ability`);
      }
    }
  };
  if (usage && playback?.built.report.complete) admit(currentSets);
  if (playback && trainingFor(formatid).evs) {
    return inferEVs(options, playback, { candidatesFor, fielded, refute: refuteClosedEquipment, itemClause });
  }
  // The final pass can stop before the first ambiguous entrance.
  // Never reuse an earlier order from a search under one disguise.
  const disguises = fielded.filter(({ s, i }) => couldDisguise(dex, currentSets[s][i]));
  const identities = disguises.length ? currentSets.flatMap((team, s) => team.flatMap((set, i) =>
    couldDisguise(dex, set) ? [illusionEntrances(lines, formatid, `p${s + 1}`, i)] : [])) : [];
  const finalBefore = Math.min(...identities.map(x => x.before));
  // An ability a failed rebuild announced only affects the search order.
  const searchAbilities = (s, i) => {
    const allowed = candidatesFor(s, i, 'ability');
    const untried = allowed.filter(ability => !ruled.get(`${s}:${i}`)?.has(toID(ability)));
    if (untried.length) return untried;
    return usage ? allowed : [currentSets[s][i].ability];
  };
  // The damage and speed unions use the same candidates as the search, with
  // all in-cut abilities included even if a failed rebuild tried one.
  const hiddenOf = (teams) => {
    const out = {};
    for (const [s, team] of teams.entries()) {
      if (known?.[s]) continue;
      for (const [i, set] of team.entries()) {
        if (!set?.boxes) continue;
        const items = set.boxes.item === 'assumed' ? candidatesFor(s, i, 'item', teams) : null;
        const abilities = set.boxes.ability === 'assumed' ? candidatesFor(s, i, 'ability', teams) : null;
        if ((items && items.length > 1) || (abilities && abilities.length > 1)) {
          out[`p${s + 1}:${i}`] = {
            ...(items && items.length > 1 ? { items } : {}),
            ...(abilities && abilities.length > 1 ? { abilities } : {}),
          };
        }
      }
    }
    return out;
  };

  const setsSig = candSets => fielded.map(({ s, i }) => `${s}:${i}:${toID(candSets[s][i].ability)}:${toID(candSets[s][i].item)}`).join('|');
  const cache = new Map();
  // The climb pauses at `pause` events while the team search has teams left.
  let pause = Infinity;
  const going = () => Date.now() < deadline && readingEvents() < pause;
  const runHypothesis = async (candSets, extra = {}) => {
    const sig = `${setsSig(candSets)}${extra.noRestarts === false ? '|full' : extra.final ? '|final' : ''}`;
    // Unused slots cannot change the playback but can violate Item Clause.
    const key = player && candSets.some(team => itemClauseProblems(formatid, team)?.length) ? `${sig}|item-clause` : sig;
    if (cache.has(key)) return cache.get(key);
    if (player) options.onProgress?.(`closed equipment: ${sig}`);
    const freshSpend = { rebuilds: FALLBACK_TOTAL * budgetScale, fruitless: new Set() };
    const res = absorb(await inferSpreads({
      ...options,
      sets: candSets,
      hypotheses: false,
      parallel: null,
      noRestarts: extra.noRestarts ?? true,
      // Skip the unpruned final reading during the climb: when a complete
      // witness is settled, Stage 2A refutes impossible equipment first and
      // the final reading runs once on the pruned hidden sets.
      skipFinal: !extra.final,
      spend: freshSpend,
      hidden: hiddenOf(candSets), finalBefore,
      joints: false,
      pauseAt: pause,
    }));
    if (res.complete && usage && hasIneligibleEquipment(res.sets || candSets, known, available)) {
      Object.assign(res, { complete: false, stop: 'equipment-cut' });
    }
    const out = !res.complete && announcedAbilityOf(res.built.report.diffs[0], candSets, observed, formatid);
    if (out) {
      ruled.get(`${out.side}:${out.index}`)?.add(toID(out.ability));
      res.ruledOutAbility = out;
    }
    if (!extra.final) res.finalSkipped = true;
    const diff = res.built.report.diffs[0];
    if (player) options.onProgress?.(`closed equipment result: ${res.complete ? 'rebuilt' : `turn ${diff?.turn ?? '?'} at line ${diff?.index ?? '?'} (${res.stop})`}`);
    if (!res.complete && readingEvents() >= pause) res.cutShort = true;
    else cache.set(key, res);
    return res;
  };

  const furtherReach = (a, b) => {
    if (a.complete !== b.complete) return a.complete;
    const ra = [a.built.report.diffs[0]?.turn ?? -1, a.built.report.diffs[0]?.index ?? -1];
    const rb = [b.built.report.diffs[0]?.turn ?? -1, b.built.report.diffs[0]?.index ?? -1];
    return ra[0] !== rb[0] ? ra[0] > rb[0] : ra[1] > rb[1];
  };

  // Phase A: a set of items and abilities that rebuilds the log, to read the
  // evidence on. Only where the search looks: nothing here narrows anything.
  // It steps past every entry-announced ability the replay did not print, then
  // climbs, each step trying the changes whose probe on the last rebuild's
  // choices and dice still follows the replay at least as far as that rebuild,
  // allowing different HP amounts when searching under a usage cut. Exact reach
  // orders the guesses.
  let exhausted = false;
  const hookCount = effect => Object.entries(effect || {}).filter(([name, value]) => name.startsWith('on') && typeof value === 'function').length;
  const itemHooks = value => {
    const item = dex.items.get(value);
    return hookCount(item) + hookCount(item.condition);
  };
  const rank = (set, field, candidates) => {
    const shares = closedUsageShares(usage, dex, set, field);
    const weight = value => shares?.[toID(value)] || 0;
    // Penalize items with several simulator callbacks when choosing the initial scaffold.
    const priority = ({ value, hooks }) => weight(value) / Math.max(1, hooks ** 2);
    return candidates.map(value => ({ value, hooks: field === 'item' ? itemHooks(value) : 0 }))
      .sort((a, b) => priority(b) - priority(a) || weight(b.value) - weight(a.value) || a.hooks - b.hooks)
      .map(({ value }) => value);
  };
  const select = (set, field, candidates) => {
    if (candidates.some(value => toID(value) === toID(set[field]))) return {};
    if (candidates.length) return { [field]: rank(set, field, candidates)[0] };
    // A stand-in without an in-cut candidate supplies no evidence.
    exhausted = true;
    return {};
  };
  // Repair a conflicting guess without changing any slot's candidate pool.
  // Hold a probed item fixed, then try the most constrained slots first.
  const withItemClause = (teams, changedSide = -1, changedIndex = -1) => !player ? teams : teams.map((team, s) => {
    if (known?.[s] || !itemClauseProblems(formatid, team)?.length) return team;
    const movable = (set, i) => set.boxes?.item === 'assumed' && (s !== changedSide || i !== changedIndex);
    const holders = team.filter((set, i) => !movable(set, i));
    if (itemClauseProblems(formatid, holders)?.length) return team;
    const slots = team.flatMap((set, i) => {
      if (!movable(set, i)) return [];
      const candidates = rank(set, 'item', candidatesFor(s, i, 'item', teams))
        .sort((a, b) => Number(toID(b) === toID(set.item)) - Number(toID(a) === toID(set.item)))
        .map(item => item === set.item ? set : cloneSetWithBoxes(set, { item }))
        .filter(candidate => !itemClauseProblems(formatid, [...holders, candidate])?.length);
      return [{ i, candidates }];
    }).sort((a, b) => a.candidates.length - b.candidates.length);
    const assign = (todo, held, next, at = 0) => {
      if (at === todo.length) return true;
      const { i, candidates } = todo[at];
      for (const set of candidates) {
        if (itemClauseProblems(formatid, [...held, set])?.length) continue;
        held.push(set);
        next[i] = set;
        if (assign(todo, held, next, at + 1)) return true;
        held.pop();
      }
      return false;
    };
    // Only the slots whose item now clashes move; the rest keep theirs. Moving
    // every slot let a teammate the change pushed off its item take another
    // one's (an unbrought Annihilape's Choice Scarf, given to Politoed, sent
    // it to Dragapult's Focus Sash and Dragapult back to Life Orb), turning
    // the change into one already rebuilt.
    const kept = [...holders];
    const keep = team.slice();
    const clashing = [];
    for (const slot of slots) {
      const set = team[slot.i];
      if (itemClauseProblems(formatid, [...kept, set])?.length) clashing.push(slot);
      else kept.push(set);
    }
    if (assign(clashing, kept, keep)) return keep;
    const next = team.slice();
    return assign(slots, [...holders], next) ? next : team;
  });
  const itemGuess = (s, i, patch) => withItemClause(
    cloneTeamsWithBoxes(bestSets, (cs, ci) => (cs === s && ci === i ? patch : {})), s, i,
  );
  const startOf = teams => withItemClause(usage ? cloneTeamsWithBoxes(teams, (s, i, set) => (
    !known?.[s] && set.boxes?.item === 'assumed' ? select(set, 'item', candidatesFor(s, i, 'item', teams)) : {}
  )) : teams);
  let bestSets = startOf(currentSets);
  let best;
  const moveVetoes = new Map();
  const readPlayback = async () => {
    best = absorb(await inferSpreads({
      ...options, sets: bestSets, playback, forced: playback.built.forced, hypotheses: false, noRestarts: true, readings: false,
      finalIfRebuilt: true, hidden: hiddenOf(bestSets), finalBefore, joints: false, moveVetoes,
    }));
    // The team replays whatever its bench holds, and a slot the usage cut
    // leaves nothing for still makes the reading partial.
    if (player && usage && best.complete && bestSets.some((team, s) => !known?.[s] && team.some((set, i) =>
      ['item', 'ability'].some(field => set.boxes?.[field] === 'assumed' && !candidatesFor(s, i, field, bestSets).length)))) {
      Object.assign(best, { complete: false, stop: 'equipment-cut' });
    }
  };
  const firstGuess = async () => {
    for (;;) {
      bestSets = cloneTeamsWithBoxes(bestSets, (s, i, set) => {
        if (known?.[s] || set.boxes?.ability !== 'assumed') return {};
        const abilities = searchAbilities(s, i);
        if (usage) return select(set, 'ability', abilities);
        return abilities.some(a => toID(a) === toID(set.ability)) ? {} : { ability: abilities[0] };
      });
      currentSets = bestSets;
      best = await runHypothesis(bestSets);
      if (exhausted || !best.ruledOutAbility || best.cutShort || Date.now() >= deadline) break;
      const { side, index } = best.ruledOutAbility;
      if (!searchAbilities(side, index).some(a => toID(a) !== toID(bestSets[side][index].ability)
        && !ruled.get(`${side}:${index}`)?.has(toID(a)))) break;
    }
  };

  // A guess holding an ability a rebuild announced and the replay did not
  // print steps past it, as the first guess does, rather than being dropped.
  const pastRuled = teams => cloneTeamsWithBoxes(teams, (s, i, set) => {
    if (known?.[s] || set?.boxes?.ability !== 'assumed' || !ruled.get(`${s}:${i}`)?.has(toID(set.ability))) return {};
    const untried = searchAbilities(s, i).filter(a => !ruled.get(`${s}:${i}`).has(toID(a)));
    return untried.length ? { ability: usage ? rank(set, 'ability', untried)[0] : untried[0] } : {};
  });
  const abilitiesOf = teams => teams.map(team => team.map(set => toID(set?.ability)).join('|')).join('||');
  const rebuildPastRuled = async (cand) => {
    cand = pastRuled(cand);
    let tried = await runHypothesis(cand);
    while (tried.ruledOutAbility && going()) {
      const next = pastRuled(cand);
      if (abilitiesOf(next) === abilitiesOf(cand)) break;
      cand = next;
      tried = await runHypothesis(cand);
    }
    return { cand, tried };
  };
  // Promising changes a step left unbuilt when it stopped early.
  const skipped = [];
  const climbSteps = 4;
  let step = 0;
  const climbStep = async () => {
    const waiting = [...skipped];
    const baseLines = battleLines(best.built.rawLog || []);
    const baseReach = reachOf(best.built.rawLog || [], observed, channel);
    const candidates = [];
    const coupled = [];
    const activeAbilsBySlot = new Map();
    const activeItemsBySlot = new Map();
    const reshapedAbilsBySlot = new Map();
    const reshapedItemsBySlot = new Map();
    const promising = pr => pr.acted && !pr.impossible && !reachedFurther(baseReach, pr.hpReach);
    // Whether a probe's log differs from the last rebuild's by the line that
    // rebuild stopped at: a change that leaves every line through it as it was
    // bore on nothing the evidence read there.
    const bears = pr => pr.reach.turn !== baseReach.turn || pr.reach.index !== baseReach.index
      || pr.reach.actual !== baseReach.actual;
    // How far the last rebuild itself reads past lines that differ only in
    // HP, as its probes read: a change whose probe reads no further than that
    // (every item Heatran holds unused) gained nothing there.
    const baseHp = usage && baseReach.expected && baseReach.actual && sameButHp(baseReach.expected, baseReach.actual)
      ? reachOf(best.built.rawLog || [], observed, channel, true) : baseReach;
    // Where the last rebuild stopped on the order two Pokemon moved in, a
    // change that acted on that order can let a spread reorder them, which
    // its probe, on the last rebuild's spreads, need not show.
    const orderStop = orderOnly(baseReach.expected, baseReach.actual);
    // A change its probe cannot judge (Choice Scarf, under which the choice
    // lock refused a move of the last rebuild) but that acted on that order
    // is ranked with the promising changes, not left to the fallback, after
    // those that acted on it and whose probes could judge them (Tatsugiri's
    // Choice Scarf after Regidrago's). Only a change on one of the two
    // Pokemon the stopping lines name: one on a third (Regieleki's Choice
    // Scarf, when Basculegion moved after Arcanine) moves neither. On any
    // other stop, a change on a Pokemon the stopping lines name whose probe
    // the simulator refused a choice of the last rebuild under (Assault Vest
    // on the Archaludon whose damage the replay shows otherwise, refusing its
    // Protect) joins them too, after the changes that bore on the stop,
    // unless its probe first missed a line the change printed itself (Life
    // Orb recoil the replay never shows) or the end of its log, where the
    // refusal lost the replay.
    const named = (s, i) => [baseReach.expected, baseReach.actual].some((line) => {
      const who = String(line || '').split('|')[2];
      return identSide(who) === `p${s + 1}` && identName(who) === (bestSets[s][i].name || bestSets[s][i].species);
    });
    const printed = (line, name) => String(line || '').split('|')
      .some(part => toID(part.replace(/^\[from\]\s*(item|ability):\s*/, '')) === toID(name));
    const ordersOn = (pr, s, i, name) => reshapes(pr) && named(s, i) && (orderStop ? pr.orderActed
      : pr.refused && Boolean(pr.hpReach.actual) && !printed(pr.hpReach.actual, name));
    const ranked = (pr, s, i) => ({
      reach: pr.reach, hpReach: pr.hpReach, bears: bears(pr), gains: reachedFurther(pr.hpReach, baseHp), speedly: orderStop && pr.orderActed,
      named: named(s, i),
    });
    // A change that acted and first missed only the amount a line shows (a
    // faint included), the order two Pokemon moved in, or the target of a
    // move (Choice Scarf moving Politoed first, after which Dragapult's Curse
    // took another random target), may need another spread or die, which the
    // probe holds fixed.
    const reshaped = [];
    const share = (set, field, value) => closedUsageShares(usage, dex, set, field)?.[toID(value)] || 0;
    // A change under which the simulator refused a choice of the last
    // rebuild (Choice Band where that rebuild chose another move on a turn
    // the replay never showed) took the replay off those choices: its probe
    // says nothing about the change, which joins the fallback too.
    const reshapes = pr => pr.acted && !pr.impossible && (amountOnly(pr.hpReach.expected, pr.hpReach.actual)
      || orderOnly(pr.hpReach.expected, pr.hpReach.actual) || targetOnly(pr.hpReach.expected, pr.hpReach.actual)
      || pr.refused);
    // A rebuild that proved its sets impossible left some Pokemon no spread.
    // Changes to those Pokemon go first among changes that reach as far: an
    // item that reads another of its hits otherwise (Dragon Fang on an earlier
    // Dragon Energy) can free the stat the stopping hit could not fit.
    const emptiedIds = new Set(best.stop === 'impossible' ? best.emptiedIds || [] : []);
    const slots = [...fielded].sort((a, b) => Number(emptiedIds.has(`p${b.s + 1}:${b.i}`)) - Number(emptiedIds.has(`p${a.s + 1}:${a.i}`)));
    for (const { s, i, key } of slots) {
      const actA = [];
      const reshA = [];
      for (const a of searchAbilities(s, i)) {
        if (toID(a) === toID(bestSets[s][i].ability)) continue;
        const pr = await probeCandidate(formatid, best.built, baseLines, bestSets, observed, channel, s, i, { ability: a }, Boolean(usage));
        if (pr.impossible) { ruled.get(key)?.add(toID(a)); continue; }
        if (promising(pr) || ordersOn(pr, s, i, a)) {
          actA.push(a);
          candidates.push({ ...ranked(pr, s, i), unjudged: !promising(pr), cand: cloneTeamsWithBoxes(bestSets, (cs, ci) => (cs === s && ci === i ? { ability: a } : {})) });
        } else if (reshapes(pr)) {
          reshA.push(a);
          reshaped.push({ weight: share(bestSets[s][i], 'ability', a), cand: cloneTeamsWithBoxes(bestSets, (cs, ci) => (cs === s && ci === i ? { ability: a } : {})) });
        }
        for (const q of pr.allyQueries) {
          const match = searchAbilities(s, q.allyIndex).find(x => toID(x) === q.abilityId);
          if (match && toID(match) !== toID(bestSets[s][q.allyIndex].ability)) {
            coupled.push({ ...ranked(pr, s, i), cand: cloneTeamsWithBoxes(bestSets, (cs, ci) => (
              cs === s && ci === i ? { ability: a } : cs === s && ci === q.allyIndex ? { ability: match } : {}
            )) });
          }
        }
      }
      activeAbilsBySlot.set(key, actA);
      reshapedAbilsBySlot.set(key, reshA);
      const actI = [];
      const reshI = [];
      // A probe replays the last rebuild's dice. Where the held item decided
      // one (Wide Lens on a hit that would otherwise miss), the slot with no
      // item stops short of that rebuild, and so does every item whose probe
      // stops there the same way: the probe says nothing about it.
      const bare = bestSets[s][i].item
        ? (await probeCandidate(formatid, best.built, baseLines, bestSets, observed, channel, s, i, { item: '' }, false)).reach
        : null;
      const unjudged = pr => bare && reachedFurther(baseReach, bare)
        && pr.reach.turn === bare.turn && pr.reach.index === bare.index && pr.reach.actual === bare.actual;
      // Items whose probes print the same log, with the same events seen
      // acting, behaved alike on these choices and dice (every Mega Stone another
      // species holds): the most used of them is rebuilt with the promising
      // changes, the rest wait in the fallback. Dragon Fang and Bright Powder
      // can print the same log, but one changes a damage calculation the
      // evidence reads and the other an accuracy check.
      const alike = new Map();
      const fallbackAlike = new Map();
      // An item that did nothing on the probe printed what the held one did,
      // which can still have been what the rebuild could not get past (a
      // Focus Sash ruling out the knockout the replay shows). Such items are
      // alike to the probe: the most used of them waits in the fallback.
      let inert = null;
      for (const item of candidatesFor(s, i, 'item')) {
        if (toID(item) === toID(bestSets[s][i].item)) continue;
        const pr = await probeCandidate(formatid, best.built, baseLines, bestSets, observed, channel, s, i, { item }, Boolean(usage));
        const weight = share(bestSets[s][i], 'item', item);
        if (!pr.acted && !pr.impossible && bestSets[s][i].item && (!inert || weight > inert.weight)) inert = { item, weight };
        if (promising(pr) || ordersOn(pr, s, i, item)) {
          const same = `${pr.actedOn}\n${pr.log}`;
          if (!alike.has(same)) alike.set(same, []);
          alike.get(same).push({ item, weight, ...ranked(pr, s, i), unjudged: !promising(pr) });
        } else if (reshapes(pr) || unjudged(pr) || (pr.acted && !pr.impossible && await pr.shifted())) {
          reshI.push(item);
          const same = `${pr.actedOn}\n${pr.log}`;
          if (!fallbackAlike.has(same)) fallbackAlike.set(same, []);
          fallbackAlike.get(same).push({ item, weight });
        }
      }
      for (const group of fallbackAlike.values()) {
        for (const [k, { item, weight }] of group.sort((a, b) => b.weight - a.weight).entries()) {
          reshaped.push({ weight, echo: k > 0, cand: itemGuess(s, i, { item }) });
        }
      }
      if (inert) {
        reshI.push(inert.item);
        reshaped.push({ weight: inert.weight, cand: itemGuess(s, i, { item: inert.item }) });
      }
      for (const group of alike.values()) {
        const [first, ...rest] = group.sort((a, b) => b.weight - a.weight);
        actI.push(first.item);
        candidates.push({ reach: first.reach, hpReach: first.hpReach, bears: first.bears, gains: first.gains, speedly: first.speedly, named: first.named, unjudged: first.unjudged, cand: itemGuess(s, i, { item: first.item }) });
        for (const { item, weight } of rest) {
          reshI.push(item);
          reshaped.push({ weight, echo: true, cand: itemGuess(s, i, { item }) });
        }
      }
      activeItemsBySlot.set(key, actI);
      reshapedItemsBySlot.set(key, reshI);
    }
    candidates.push(...coupled);
    for (const { s, i, key } of slots) {
      const actA = activeAbilsBySlot.get(key) || [];
      const actI = activeItemsBySlot.get(key) || [];
      for (const a of actA) {
        for (const item of actI) {
          candidates.push({ reach: baseReach, hpReach: baseReach, bears: false, gains: false, cand: itemGuess(s, i, { ability: a, item }) });
        }
      }
      // An ability and an item that each moved the replay along, one of them
      // only short of an amount or an order its probe held fixed (Adaptability
      // with the Focus Sash that lets it hit as hard as the replay shows), are
      // tried together in the fallback too.
      const pairs = [
        ...actA.flatMap(a => (reshapedItemsBySlot.get(key) || []).map(item => [a, item])),
        ...(reshapedAbilsBySlot.get(key) || []).flatMap(a => actI.map(item => [a, item])),
      ];
      for (const [a, item] of pairs) {
        const weight = share(bestSets[s][i], 'ability', a) * share(bestSets[s][i], 'item', item);
        reshaped.push({ weight, cand: itemGuess(s, i, { ability: a, item }) });
      }
    }
    // The probe holds the spreads fixed, so a change that reads further past
    // lines that differ only in HP than the last rebuild did goes first, the
    // furthest first, whatever line it first missed: the real Assault Vest
    // first missed an HP figure two turns before the stop, while a Life Orb
    // got one line further and stopped on its own recoil. Then the changes
    // that bore on the lines through the stop, by how far they read, and
    // last those that bore on none (every item Heatran holds unused, ahead
    // of which the real Adaptability turned the stopping hit into a
    // knockout). Before both, on a stop in the order two Pokemon moved in,
    // the changes that acted on that order.
    const further = (x, y) => (reachedFurther(x, y) ? -1 : reachedFurther(y, x) ? 1 : 0);
    const bearing = (x, y) => Number(y.bears) - Number(x.bears);
    // A change promoted from the fallback on another stop (a refused choice
    // on a Pokemon the stopping lines name) goes after the changes on such a
    // Pokemon whose probes printed the stop unchanged (Kingambit's real
    // Assault Vest, before the Choice Band that refused its Protect), and
    // ahead of the unchanged ones on any other.
    const refusals = candidates.some(c => c.unjudged && !c.speedly);
    const tier = c => (c.speedly ? (c.unjudged ? 1 : 0) : c.unjudged ? 4 : c.bears ? 2 : refusals && !c.named ? 5 : 3);
    candidates.sort((x, y) => Number(y.gains) - Number(x.gains) || (x.gains
      ? further(x.hpReach, y.hpReach) || bearing(x, y) || further(x.reach, y.reach)
      : tier(x) - tier(y) || bearing(x, y) || further(x.hpReach, y.hpReach) || further(x.reach, y.reach)));
    let nextBest = null;
    let nextSets = null;
    const consider = async (guess) => {
      const { cand, tried } = await rebuildPastRuled(guess);
      if (tried.ruledOutAbility || tried.cutShort) return false;
      if (tried.complete) { nextBest = tried; nextSets = cand; return true; }
      if (furtherReach(tried, nextBest || best)) { nextBest = tried; nextSets = cand; }
      return false;
    };
    // Up to the first that reaches further: the next step probes again from
    // it, which costs less than rebuilding every other promising change here.
    // The rest wait. On the last step, which no step follows, all go.
    const last = step === climbSteps - 1;
    for (const [k, { cand }] of candidates.entries()) {
      if (!going() || await consider(cand)) break;
      if (!last && nextBest) {
        skipped.push(...candidates.slice(k + 1).map(c => c.cand));
        break;
      }
    }
    // Where none of this step's promising changes reaches further, the step
    // the climb came by may have been a dead end (Choice Specs getting past
    // one turn on choices the lock then rejects): the promising changes the
    // earlier steps left waiting go before this step's fallback, in order,
    // up to the first that reaches further than this step's start.
    while (!nextBest && skipped.length && going()) {
      if (await consider(skipped.shift())) break;
    }
    // Only when nothing probed reached further, most used first, up to the
    // first that does. A change whose probe matched another's on the same
    // Pokemon, log and events alike (every Mega Stone another species holds),
    // says the least and goes last.
    if (!nextBest) {
      for (const { cand } of reshaped.sort((a, b) => Number(Boolean(a.echo)) - Number(Boolean(b.echo)) || b.weight - a.weight)) {
        if (!going() || await consider(cand) || nextBest) break;
      }
    }
    // A probe replays the last rebuild's dice, so an ability that draws one of
    // its own (Poison Touch on a contact move) moves every later die and its
    // probe cannot say how far it would get. Abilities are few: when nothing
    // else reached further, each untried one is rebuilt, most used first, up
    // to the first that does.
    if (!nextBest) {
      const untried = fielded.flatMap(({ s, i }) => searchAbilities(s, i)
        .filter(a => toID(a) !== toID(bestSets[s][i].ability))
        .map(a => ({ weight: share(bestSets[s][i], 'ability', a), cand: cloneTeamsWithBoxes(bestSets, (cs, ci) => (cs === s && ci === i ? { ability: a } : {})) })));
      for (const { cand } of untried.sort((a, b) => b.weight - a.weight)) {
        if (!going() || await consider(cand) || nextBest) break;
      }
    }
    // A pause leaves the step to be taken again, from what it has rebuilt.
    if (readingEvents() >= pause && !nextBest?.complete) {
      skipped.splice(0, skipped.length, ...waiting);
      return;
    }
    step = nextBest ? step + 1 : climbSteps;
    if (!nextBest) return;
    best = nextBest;
    bestSets = nextSets;
    currentSets = bestSets;
  };
  let restarted = false;
  const climb = async () => {
    if (!best || best.cutShort) await firstGuess();
    while (!exhausted && !best.complete && step < climbSteps && going()) await climbStep();
    // A climb that gave up from where it went rebuilds the changes its early
    // stops skipped, which a step that built all its promising changes would
    // have tried, up to the first that rebuilds the log.
    while (!exhausted && !best.complete && skipped.length && going()) {
      const { cand, tried } = await rebuildPastRuled(skipped[0]);
      if (tried.cutShort) return;
      skipped.shift();
      if (tried.complete && !tried.ruledOutAbility) {
        best = tried;
        bestSets = cand;
        currentSets = bestSets;
      }
    }
    if (!restarted && !exhausted && !best.complete && !wide && start === 'default' && going()) {
      const full = await runHypothesis(bestSets, { noRestarts: false });
      restarted = !full.cutShort;
      if (restarted && furtherReach(full, best)) best = full;
    }
  };
  const adopt = (trial, how) => {
    count(how);
    playback = trial;
    currentSets = cloneTeamsWithBoxes(trial.sets);
    if (usage) admit(currentSets);
    exhausted = false;
    bestSets = startOf(currentSets);
  };
  if (!playback) {
    if (oneSided && FIRST_GUESS_EVENTS) {
      pause = readingEvents() + FIRST_GUESS_EVENTS * budgetScale;
      await firstGuess();
      pause = Infinity;
    }
    let teamSearch = null;
    if (oneSided && !best?.complete) {
      const trial = await searchReplay(options, propose, { priorityPools: true, opening: OPENING_TRIALS });
      if (trial?.built.report.complete) adopt(trial, 'closed openings rebuilt');
      else teamSearch = trial?.more;
    }
    if (!playback && !best?.complete) {
      if (teamSearch || spectator) pause = readingEvents() + (spectator ? SPECTATOR_CLIMB_EVENTS : CLIMB_EVENTS) * budgetScale;
      await climb();
      pause = Infinity;
    }
    if (teamSearch && !best.complete && Date.now() < deadline) {
      const trial = await teamSearch();
      if (trial.built.report.complete) adopt(trial, 'closed team searches rebuilt');
      else await climb();
    }
  }
  // Determine whether the witness from Phase A is settled BEFORE running the
  // final evidence pass, so settled battles run Stage 2A equipment refutation
  // first and run only one final reading on the pruned hidden lists.
  const builtPhaseA = playback ? playback.built : best?.built;
  const playbackItemConflict = Boolean(playback?.built.report.complete)
    && (options.pin || ((expandedFormat(formatid) || closedPlayerView(formatid, channel)) && bestSets.some(team => team.some(set => set?.boxes))))
    && bestSets.some(team => itemClauseProblems(formatid, team)?.length);
  const playbackEquipCut = Boolean(playback && player && usage && playback.built.report.complete
    && bestSets.some((team, s) => !known?.[s] && team.some((set, i) =>
      ['item', 'ability'].some(field => set.boxes?.[field] === 'assumed' && !candidatesFor(s, i, field, bestSets).length))));
  const phaseAComplete = playback
    ? Boolean(playback.built.report.complete) && !playbackItemConflict && !playbackEquipCut
    : Boolean(best?.complete);

  // The simulator follows the revealed actor back to its entrance.
  // Equipment refutations still use raw names, so keep them out of
  // a battle with a replacement or a switch-in as the Illusion user.
  const before = Math.min(finalBefore, forcedBefore(lines, builtPhaseA?.forced));
  const settled = !exhausted && phaseAComplete && (!disguises.length || before === Infinity);
  const prefix = !exhausted && phaseAComplete && finalBefore < Infinity && before > 0;
  const statsOnly = disguises.length && (!player || identities.length > 1 || !identities[0].previewOnly);
  const runStage2 = settled && !statsOnly;
  let equipment = null;
  if (!runStage2) {
    if (playback) await readPlayback();
    // The guess the climb ends on without a rebuild is read once more with its
    // final reading, which the climb spared every guess during the search.
    if (!playback && best.finalSkipped) {
      best = await runHypothesis(bestSets, { final: true });
    }
    if (!best.complete) limits.add('searches');
    options.onProgress?.(`closed sheet: ${best.complete ? 'rebuilt' : 'not rebuilt'}, ${settled ? 'narrowed under every hidden item and ability' : prefix ? `identified through turn ${before - 1}` : 'every spread kept'}`);
    if (prefix) {
      best.checks.push({ turn: before, what: 'Identities', reason: 'a possible disguise makes attribution uncertain from here' });
    } else if (!settled) {
    for (const p of best.pokemon) {
      if (p.known) continue;
      const kn = best.knowledge.get(p.id);
      if (!kn || !blank.has(p.id)) continue;
      uniteKnowledge(kn, blank.get(p.id));
      tighten(kn);
      Object.assign(p, summarise(kn), { afterEvents: spreadsLeft(kn), contains: (evs, nature = null) => containsSpread(kn, evs, nature) });
    }
    Object.assign(best, { events: [], orders: [] });
    // A rebuild that stopped short still plays the replay's own lines up to
    // where it stopped. An item or ability refuted inside them is refuted:
    // the proof reads no line past them. Spreads stay as they are.
    const partial = !exhausted && !best.complete && best.built?.inputLog && player && !disguises.length;
    if (partial && Date.now() < deadline) {
      const priorEvents = stage2Question(best, stage2Least);
      const survivingItems = new Map();
      const survivingAbilities = new Map();
      for (const [s, team] of bestSets.entries()) {
        if (known?.[s]) continue;
        for (const [i, set] of team.entries()) {
          const pid = `p${s + 1}:${i}`;
          survivingItems.set(pid, set.boxes?.item === 'assumed' ? candidatesFor(s, i, 'item', bestSets) : [set.item || '']);
          survivingAbilities.set(pid, set.boxes?.ability === 'assumed' ? candidatesFor(s, i, 'ability', bestSets) : [set.ability || '']);
        }
      }
      propagateClosedItemClause(bestSets, known, survivingItems, itemClause);
      const { refutedCount, base: partialBase } = refuteClosedEquipment({
        formatid, dex, built: best.built, bestSets, observed, channel, known, fielded, survivingItems, survivingAbilities, itemClause, deadline,
        eventCap: STAGE2_SCALE * Math.min(1_000_000, Math.max(300_000, Math.floor(priorEvents * 0.15))),
        eventCapMax: STAGE2_SCALE * Math.max(1_000_000, Math.floor(priorEvents * 0.5)),
        battleDate: options.battleDate,
      });
      partialBase.close();
      propagateClosedItemClause(bestSets, known, survivingItems, itemClause);
      if (refutedCount) count('closed equipment refuted before an incomplete rebuild stopped', refutedCount);
      equipment = new Map();
      for (const p of best.pokemon) {
        if (p.known) continue;
        const items = survivingItems.get(p.id) || [''];
        const abilities = survivingAbilities.get(p.id) || [];
        equipment.set(p.id, { items, abilities, classes: [{ items, abilities, knowledge: best.knowledge.get(p.id) }] });
      }
    }
    }
  } else {
    // In singles, measure the unfiltered reading first. A short replay
    // can otherwise spend most of its work on a long list of legal items.
    // In doubles, remove proved contradictions before reading combinations
    // of hidden equipment on the field.
    const doubles = Dex.formats.get(formatid).gameType === 'doubles';
    const readFirst = playback && !doubles;
    if (readFirst) await readPlayback();
    const stageStartEvents = eventsNow();
    const stage2aPrior = readFirst ? stage2Question(best, stage2Least) :
      Math.max(stage2Least, STAGE2_QUESTION * priorReading(best));
    const stage2aEventCap = STAGE2_SCALE * Math.min(1_000_000, Math.max(300_000, Math.floor(stage2aPrior * 0.15)));
    // A doubles replay can reach this point without any reading. Let
    // callback counts size its probes up to the VGC player allowance.
    const stage2aEventCapMax = STAGE2_SCALE * Math.max(1_000_000, Math.floor(stage2aPrior * 0.5),
      playback && !readFirst ? STAGE2_LEAST / 2 : 0);

    const survivingItems = new Map();
    const survivingAbilities = new Map();
    for (const [s, team] of bestSets.entries()) {
      if (known?.[s]) continue;
      for (const [i, set] of team.entries()) {
        const pid = `p${s + 1}:${i}`;
        survivingItems.set(pid, set.boxes?.item === 'assumed' ? candidatesFor(s, i, 'item', bestSets) : [set.item || '']);
        survivingAbilities.set(pid, set.boxes?.ability === 'assumed' ? candidatesFor(s, i, 'ability', bestSets) : [set.ability || '']);
      }
    }
    propagateClosedItemClause(bestSets, known, survivingItems, itemClause);

    const { base: refBase, unprobedItems, provedInertItems, provedInertAbilities, refutedPairs, refutedCount, prove } = refuteClosedEquipment({
      formatid, dex, built: builtPhaseA, bestSets, observed, channel, known, fielded, survivingItems, survivingAbilities, itemClause, deadline,
      eventCap: stage2aEventCap,
      eventCapMax: stage2aEventCapMax,
      battleDate: options.battleDate,
    });
    propagateClosedItemClause(bestSets, known, survivingItems, itemClause);
    const stage2aEvents = eventsNow() - stageStartEvents;
    count('closed stage 2A events', stage2aEvents);

    // With `holdsOne`, the excluded Pokemon is a class of one item: Item
    // Clause keeps that item off its teammates, so their hidden lists drop it.
    const prunedHiddenOf = (teams, excludePid = null, holdsOne = false) => {
      const out = {};
      const [hs, hi] = excludePid ? [Number(excludePid[1]) - 1, Number(excludePid.split(':')[1])] : [-1, -1];
      const holder = holdsOne && teams[hs]?.[hi]?.item ? teams[hs][hi] : null;
      for (const [s, team] of teams.entries()) {
        if (known?.[s]) continue;
        for (const [i, set] of team.entries()) {
          const pid = `p${s + 1}:${i}`;
          if (pid === excludePid) continue;
          const listed = survivingItems.get(pid);
          const items = holder && s === hs && listed
            ? listed.filter(it => !it || !itemClauseProblems(formatid, [holder, { ...set, item: it }])?.length)
            : listed;
          const abilities = survivingAbilities.get(pid);
          const itemList = items && items.length > 1 ? items
            : (items && items.length === 1 && toID(items[0]) !== toID(set?.item) ? [items[0], set?.item || ''] : null);
          const abilList = abilities && abilities.length > 1 ? abilities
            : (abilities && abilities.length === 1 && toID(abilities[0]) !== toID(set?.ability) ? [abilities[0], set?.ability || ''] : null);
          if (itemList || abilList) {
            out[pid] = {
              ...(itemList ? { items: itemList } : {}),
              ...(abilList ? { abilities: abilList } : {}),
            };
          }
        }
      }
      return out;
    };
    const diffPatches = (candSets) => {
      const out = [];
      for (let cs = 0; cs < candSets.length; cs++) {
        for (let ci = 0; ci < candSets[cs].length; ci++) {
          const a = candSets[cs][ci];
          const b = bestSets[cs][ci];
          if (!a || !b) continue;
          const patch = {};
          if (toID(a.item) !== toID(b.item)) patch.item = a.item || '';
          if (toID(a.ability) !== toID(b.ability)) patch.ability = a.ability || '';
          if (Object.keys(patch).length) out.push([cs, ci, patch]);
        }
      }
      return out;
    };
    const clampTo = (kn, bound) => {
      if (!kn || isEmptiedKn(kn)) return cloneOneKn(bound);
      const out = cloneOneKn(bound);
      if (intersectKnowledge(out, kn.keys, kn.dom, kn.ties, kn.natures)) tighten(out);
      return isEmptiedKn(out) ? cloneOneKn(bound) : out;
    };

    // Shared caches across readings of the same input log. In the Stage 2B
    // passes: `simCache` carries pure tables and per-hidden simMemo buckets,
    // and `cacheByLog` keeps one cache per input log (raw log, memo, and
    // per-assignment damage rows) so repeated reads on the base log or on a
    // reread swap log never replay or recompute rows. The key is the log
    // itself: what it was patched with does not tell two logs apart.
    const simCache = new Map();
    const cacheByLog = new Map();
    const baseLogKey = builtPhaseA.inputLog.join('\n');
    const cacheFor = (inputLog) => {
      const key = inputLog.join('\n');
      let c = cacheByLog.get(key);
      if (!c) {
        if (cacheByLog.size >= 16) {
          for (const k of cacheByLog.keys()) {
            if (k !== baseLogKey) { cacheByLog.delete(k); break; }
          }
        }
        cacheByLog.set(key, c = new Map(builtPhaseA.rawLog && builtPhaseA.inputLog === inputLog ? [['scaffold', builtPhaseA]] : []));
      }
      return c;
    };
    const disguiseCandidates = new Set();
    const prunedBaseHidden = prunedHiddenOf(bestSets);

    if (!readFirst) {
      // One final reading on the Stage-2A-pruned hidden lists.
      const climbEvents = playback ? 0 : priorReading(best);
      const climbChecks = playback ? [] : (best?.checks || []);
      const finalPlayback = playback || {
        built: best.built, sets: bestSets, picks: best.picks, finalOnly: true,
        work: { rounds: 0, rebuilds: 0, probes: 0, fallback: 0, backtracks: 0, dieBacktracks: 0, passes: 0 },
      };
      const basePassCache = cacheFor(builtPhaseA.inputLog);
      const readRes = absorb(await inferSpreads({
        ...options, sets: bestSets, playback: finalPlayback, forced: builtPhaseA.forced,
        hypotheses: false, noRestarts: true, readings: false,
        finalIfRebuilt: true, hidden: prunedBaseHidden, joints: false, moveVetoes,
        simCache, finalCache: basePassCache,
      }));
      if (!playback) {
        readRes.work.events = (readRes.work.events || 0) + climbEvents;
        if (climbChecks.length) readRes.checks = [...climbChecks, ...(readRes.checks || [])];
      }
      best = readRes;
    }
    options.onProgress?.(`closed sheet: rebuilt, narrowed under every hidden item and ability`);

    const priorEvents = readFirst ? stage2aPrior : stage2Question(best, stage2Least);
    const stage2bEventCap = STAGE2_SCALE * Math.min(2_500_000, Math.max(1_000_000, Math.floor(priorEvents * 0.3)));
    // Stage 2B starts after the equipment checks and the final reading.
    const stage2bFrom = eventsNow(), stage2bStart = readingEvents();
    let stage2EventDeadline = stage2bStart + stage2bEventCap;
    const withinStage2 = () => Date.now() < deadline && readingEvents() < stage2EventDeadline;

    let prunedBaseKn = cloneKnowledge(best.knowledge);
    if (readFirst && refutedCount && withinStage2()) {
      // The final reading already ran. A single pass can now use any
      // exclusions proved since then, retaining every earlier bound.
      const settled = await settleClosedFocus({
        inputLog: best.built.inputLog, observed: lines, channel, baseKnowledge: prunedBaseKn,
        focusId: null, hidden: prunedBaseHidden, cache: cacheFor(best.built.inputLog), simCache,
        disguiseCandidates, deadline, eventDeadline: stage2EventDeadline, ...QUICK_READ,
      });
      for (const [id, kn] of prunedBaseKn) {
        if (!kn.known) prunedBaseKn.set(id, clampTo(settled.knowledge.get(id), kn));
      }
      if (settled.orders?.length) best.orders = settled.orders;
    }
    // Order-independent signature of a hidden equipment map so reordering a
    // slot's surviving list without removing any item/ability does not trigger
    // redundant Stage 2B rereads or break `sameHiddenAsFinal`.
    const hiddenSig = h => JSON.stringify(Object.keys(h).sort().map(id => [
      id,
      h[id].items ? [...h[id].items].map(toID).sort() : null,
      h[id].abilities ? [...h[id].abilities].map(toID).sort() : null,
    ]));
    const prunedBaseHiddenSig = hiddenSig(prunedBaseHidden);
    const preStage2BSpreads = new Map([...prunedBaseKn].filter(([, k]) => !k.known).map(([id, k]) => [id, spreadsLeft(k)]));

    // Stage 2B: Partition each fielded unknown Pokemon's surviving (item, ability) pairs into behavioral classes.
    const equipClasses = new Map(); // pid -> [{ items, abilities, knowledge, orders? }]
    const stage2bComplete = new Set();
    const focusSetFor = (() => {
      if (disguiseCandidates?.size || (best.coupled ?? Infinity) < Infinity || !best.hitPartners?.size
        || ![...best.hitPartners.values()].some(v => v?.length)) return () => null;
      if (lines.some(l => /^\|-(?:transform|copyboost|swapboost)|(?:Guard|Power|Speed) Swap|Pain Split|Baton Pass/.test(l))) return () => null;
      const adj = new Map();
      const addEdge = (a, b) => {
        if (!a || !b || a === b) return;
        if (prunedBaseKn.get(a)?.known || prunedBaseKn.get(b)?.known) return;
        let sa = adj.get(a); if (!sa) adj.set(a, sa = new Set()); sa.add(b);
        let sb = adj.get(b); if (!sb) adj.set(b, sb = new Set()); sb.add(a);
      };
      for (const map of [best.partners, best.hitPartners]) {
        if (!map) continue;
        for (const [id, list] of map) for (const oid of list || []) addEdge(id, oid);
      }
      const memo = new Map();
      return (pid) => {
        if (!pid) return null;
        if (memo.has(pid)) return memo.get(pid);
        const comp = new Set([pid]);
        const q = [pid];
        while (q.length) {
          const cur = q.pop();
          for (const nxt of adj.get(cur) || []) {
            if (!comp.has(nxt)) { comp.add(nxt); q.push(nxt); }
          }
        }
        memo.set(pid, comp);
        return comp;
      };
    })();
    const MAX_EQUIP_CLASSES = 48;
    const doublesSpectator = doubles && !known.some(Boolean);
    let stage2bChanged = false;
    // Each class that fits gets prefix evidence and a replay check.
    // None is rebuilt.
    const splitPokemon = [];

    // Each fielded Pokemon's surviving pairs, partitioned into classes that
    // play alike: values proved inert on the replay share one class.
    const partitionOf = (s, i) => {
      const pid = `p${s + 1}:${i}`;
      const items = survivingItems.get(pid) || [''];
      const abilities = survivingAbilities.get(pid) || [bestSets[s][i].ability || ''];
      const baseItem = bestSets[s][i].item || '';
      const baseAbil = bestSets[s][i].ability || '';
      const inertI = provedInertItems.get(pid) || new Set();
      const inertA = provedInertAbilities.get(pid) || new Set();
      const rPairs = refutedPairs.get(pid) || new Set();

      // With neither side known, a long item list rarely fits in the class
      // budget. Keep its full union and spend the reads on small partitions.
      if (doublesSpectator && items.length > 8) {
        count('closed spectator item lists kept together');
        return { pid, items, abilities, trivial: true };
      }
      if (items.length <= 1 && abilities.length <= 1) return { pid, items, abilities, trivial: true };

      // Collapse ONLY equipment proved inert on the full replay into one inert class,
      // and mechanically identical bearing items (not asked by ID) into one class;
      // any distinct or untested item/ability stays separate so budget cuts stay 100% sound.
      const inertItems = items.filter(it => it && inertI.has(toID(it)));
      const bearingItems = items.filter(it => !it || !inertI.has(toID(it)));
      const itemEquiv = itemEquivMap(dex);
      const lookedPid = refBase.lookedByPid.get(pid);
      const wildItemPid = Boolean(lookedPid?.has('#item:*'));
      const teamHeld = new Set(bestSets[s].filter((_, ti) => ti !== i).map(set => toID(set.item)).filter(Boolean));
      const bearingItemGroups = [];
      const equivBuckets = new Map();
      for (const it of bearingItems) {
        const id = toID(it);
        const eq = id && !wildItemPid && !lookedPid?.has(`#item:${id}`) ? itemEquiv.get(id) : undefined;
        if (eq !== undefined) {
          // Only collapse peers that share the exact same Stage 2A pair refutations.
          const pairSig = abilities.map(a => (rPairs.has(`${id}|${toID(a)}`) ? '0' : '1')).join('');
          const bKey = `${eq}|${pairSig}`;
          let bucket = equivBuckets.get(bKey);
          if (!bucket) { bucket = []; equivBuckets.set(bKey, bucket); bearingItemGroups.push(bucket); }
          bucket.push(it);
        } else {
          bearingItemGroups.push([it]);
        }
      }
      const itemGroups = [
        ...(inertItems.length ? [{ list: inertItems, rep: inertItems.find(x => toID(x) === toID(baseItem)) ?? inertItems[0] }] : []),
        ...bearingItemGroups.map(list => ({
          list,
          rep: list.find(x => toID(x) === toID(baseItem)) ?? list.find(x => !teamHeld.has(toID(x))) ?? list[0],
        })),
      ];
      const inertAbils = abilities.filter(a => a && inertA.has(toID(a)));
      const bearingAbils = abilities.filter(a => !a || !inertA.has(toID(a)));
      const abilGroups = [
        ...(inertAbils.length ? [{ list: inertAbils, rep: inertAbils.find(x => toID(x) === toID(baseAbil)) ?? inertAbils[0] }] : []),
        ...bearingAbils.map(a => ({ list: [a], rep: a })),
      ];

      const rawClasses = [];
      for (const ig of itemGroups) {
        for (const ag of abilGroups) {
          const validItems = ig.list.filter(it => ag.list.some(a => !rPairs.has(`${toID(it)}|${toID(a)}`)));
          const validAbils = ag.list.filter(a => ig.list.some(it => !rPairs.has(`${toID(it)}|${toID(a)}`)));
          if (!validItems.length || !validAbils.length) continue;
          const repItem = validItems.find(x => toID(x) === toID(ig.rep)) ?? validItems[0];
          const repAbil = validAbils.find(x => toID(x) === toID(ag.rep)) ?? validAbils[0];
          rawClasses.push({ items: validItems, abilities: validAbils, repItem, repAbil });
        }
      }
      // The rebuild's own equipment first: its swapped log is the rebuild's,
      // read before the budget runs short.
      const own = c => c.items.some(it => toID(it) === toID(baseItem)) && c.abilities.some(a => toID(a) === toID(baseAbil));
      rawClasses.sort((a, b) => Number(own(b)) - Number(own(a)));
      if (rawClasses.length > MAX_EQUIP_CLASSES) {
        // Read groups the first pass covered, including inert items
        // and the rebuild's own group, before spending a teammate's
        // budget on unprobed items. Keep the latter wide by ability.
        const skipped = unprobedItems.get(pid);
        const tail = [];
        const room = MAX_EQUIP_CLASSES - abilities.length;
        const groups = rawClasses.splice(0);
        for (const group of groups) {
          if (rawClasses.length < room && !group.items.some(it => skipped?.has(toID(it)))) rawClasses.push(group);
          else tail.push(group);
        }
        for (const ability of abilities) {
          const rest = tail.filter(c => c.abilities.includes(ability)).flatMap(c => c.items);
          if (rest.length) rawClasses.push({ items: rest, abilities: [ability], unread: true });
        }
        count('closed 2B classes grouped at the limit', tail.length);
      }
      return { pid, items, abilities, baseItem, baseAbil, inertItems, inertAbils, rawClasses };
    };
    const partitions = fielded.map(({ s, i }) => partitionOf(s, i));
    // Stage 2B's budget grows with its question: the classes to read, each
    // at what the reads so far cost on average. Never reduce the
    // initial budget.
    const classReads = partitions.reduce((n, p) => n + (!p.trivial && p.rawClasses.length > 1
      ? p.rawClasses.filter(c => !c.unread).length : 0), 0);
    let classReadsDone = 0;
    let classReadEvents = 0;
    // The first reading and this class search each get a share of
    // the same work. Let the class search spend the first reading's
    // savings as well as keeping its own share.
    // Removing equipment first may make a doubles reading much cheaper.
    // Keep at least the work just spent on those equipment checks.
    const share = Math.max(stage2bEventCap, Math.floor(priorEvents * 0.5), readFirst ? 0 : stage2aEvents);
    const stage2bMax = STAGE2_SCALE * (share + (rowWork.get(best)?.reused || 0));
    const classRead = async (fn) => {
      const from = readingEvents();
      try { return await fn(); } finally {
        classReadEvents += readingEvents() - from;
        classReadsDone++;
        const want = Math.ceil(classReadEvents / classReadsDone * classReads * 1.25);
        stage2EventDeadline = Math.max(stage2EventDeadline, stage2bStart + Math.min(stage2bMax, want));
      }
    };

    const queued = [];
    for (const [k, { s, i }] of fielded.entries()) {
      const { pid, items, abilities, baseItem, baseAbil, inertItems, inertAbils, rawClasses, trivial } = partitions[k];
      if (trivial) {
        equipClasses.set(pid, [{
          items: [...items], abilities: [...abilities], knowledge: cloneOneKn(prunedBaseKn.get(pid)),
          ...(best.orders?.length ? { orders: best.orders } : {}),
        }]);
        continue;
      }

      if (globalThis.process?.env?.ENCOREABLE_CLOSED_DEBUG) {
        process.stderr.write(`[closed 2B] ${pid} items ${items.length} (inert ${inertItems.length}) abilities ${abilities.length} (inert ${inertAbils.length}): ${rawClasses.length} classes, stage events left ${stage2EventDeadline - readingEvents()}\n`);
      }
      if (rawClasses.length <= 1 || !withinStage2()) {
        // Still apply single-class exact knowledge when all surviving equipment is inert (1 class)!
        if (rawClasses.length === 1 && !rawClasses[0].unread && withinStage2()) {
          const only = rawClasses[0];
          const candSets = withItemClause(cloneTeamsWithBoxes(bestSets, (cs, ci) => (cs === s && ci === i ? { item: only.repItem, ability: only.repAbil } : {})), s, i);
          const classHidden = prunedHiddenOf(candSets, pid, only.items.length === 1);
          const patches = diffPatches(candSets);
          const swapLog = patches.length ? patchInputLogTeams(refBase.rawInput, formatid, patches) : best.built.inputLog;
          const beforeSp = spreadsLeft(prunedBaseKn.get(pid));
          const oneEv = eventsNow();
          const res = await settleClosedFocus({
            inputLog: swapLog, observed: lines, channel, baseKnowledge: prunedBaseKn,
            focusId: pid, hidden: classHidden, cache: cacheFor(swapLog), simCache, disguiseCandidates, deadline, eventDeadline: stage2EventDeadline,
            focusSet: focusSetFor(pid), ...QUICK_READ,
          });
          if (!res.empty && res.focusKn) {
            intersectKnowledge(prunedBaseKn.get(pid), res.focusKn.keys, res.focusKn.dom, res.focusKn.ties, res.focusKn.natures);
            tighten(prunedBaseKn.get(pid));
            if (spreadsLeft(prunedBaseKn.get(pid)) < beforeSp) stage2bChanged = true;
          }
          let complete = !patches.length;
          if (!complete) {
            const others = patches.filter(([cs, ci]) => cs !== s || ci !== i);
            const abilityOnly = toID(only.repItem) === toID(baseItem);
            const own = abilityOnly ? [] : (toID(only.repAbil) !== toID(baseAbil) ? [[s, i, { ability: only.repAbil }]] : []);
            const probe = guardedClosedCandidate(formatid, dex, refBase, bestSets, channel, known, s, i,
              abilityOnly ? 'ability' : 'item', abilityOnly ? only.repAbil : only.repItem, [...others, ...own]);
            complete = probe.divIdx >= refBase.visLines.length && !probe.contradicted;
          }
          count(`closed 2B single-class reads, ${spreadsLeft(prunedBaseKn.get(pid)) < beforeSp ? 'narrower' : 'as wide'} events`, eventsNow() - oneEv);
          if (complete) stage2bComplete.add(pid);
          equipClasses.set(pid, [{
            items: only.items, abilities: only.abilities, knowledge: cloneOneKn(prunedBaseKn.get(pid)),
            ...(complete && res.orders?.length ? { orders: res.orders } : {}),
          }]);
        } else {
          equipClasses.set(pid, [{ items: [...items], abilities: [...abilities], knowledge: cloneOneKn(prunedBaseKn.get(pid)) }]);
        }
        continue;
      }

      const entry = { pid, items, abilities, beforeSp: spreadsLeft(prunedBaseKn.get(pid)), surviving: [], budgetHit: false, events: 0 };
      splitPokemon.push(entry);
      const { surviving } = entry;
      const dbg2 = !globalThis.process?.env?.ENCOREABLE_CLOSED_DEBUG ? null : (cls, why) =>
        process.stderr.write(`[closed 2B] ${pid} class ${cls.repItem || '(none)'}/${cls.repAbil} (${cls.items.length}i ${cls.abilities.length}a): ${why}\n`);
      queued.push({ s, i, pid, baseItem, baseAbil, entry, surviving, dbg2, classes: rawClasses });
    }
    // Each Pokemon's classes are read in turn with the others', its own
    // equipment's first: one with many classes does not spend the budget its
    // teammates' need.
    for (let round = 0; queued.some(q => round < q.classes.length); round++) {
      for (const { s, i, pid, baseItem, baseAbil, entry, surviving, dbg2, classes } of queued) {
        if (round >= classes.length) continue;
        const cls = classes[round];
        if (cls.unread || !withinStage2()) {
          if (!cls.unread) {
            dbg2?.(cls, 'budget');
            count('closed 2B classes kept unread at the budget');
          }
          entry.budgetHit = true;
          surviving.push({ items: cls.items, abilities: cls.abilities, knowledge: cloneOneKn(prunedBaseKn.get(pid)), wide: true });
          continue;
        }
        const candSets = withItemClause(cloneTeamsWithBoxes(bestSets, (cs, ci) => (cs === s && ci === i ? { item: cls.repItem, ability: cls.repAbil } : {})), s, i);
        const classHidden = prunedHiddenOf(candSets, pid, cls.items.length === 1);
        const patches = diffPatches(candSets);
        const swapLog = patches.length ? patchInputLogTeams(refBase.rawInput, formatid, patches) : best.built.inputLog;

        // Fast exact check on swapped scaffold input log (0 rebuilds!).
        const preEv = eventsNow();
        const pre = await classRead(() => settleClosedFocus({
          inputLog: swapLog, observed: lines, channel, baseKnowledge: prunedBaseKn,
          focusId: pid, hidden: classHidden, cache: cacheFor(swapLog), simCache, disguiseCandidates, deadline, eventDeadline: stage2EventDeadline,
          focusSet: focusSetFor(pid), ...QUICK_READ,
        }));
        const preOutcome = pre.empty ? 'emptied' : pre.focusKn && spreadsLeft(pre.focusKn) < entry.beforeSp ? 'narrower' : 'as wide';
        count(`closed 2B class prefix reads, ${preOutcome} events`, eventsNow() - preEv);
        if (entry.wideSeen) {
          count(`closed 2B class prefix reads after one as wide, ${preOutcome}`);
          count(`closed 2B class prefix reads after one as wide, ${preOutcome} events`, eventsNow() - preEv);
        }
        if (preOutcome === 'as wide') entry.wideSeen = true;
        entry.events += eventsNow() - preEv;
        if (pre.empty && withinStage2()) {
          count('closed equipment class refuted by prefix evidence');
          dbg2?.(cls, 'refuted by prefix evidence');
          continue;
        }
        // Check if swapLog already reproduces observed verbatim (0 rebuilds needed!).
        let complete = !patches.length;
        // Read with the stage's budget left: a class past it is kept unread.
        const probeEv = eventsNow();
        if (!complete && withinStage2()) {
          // Its members play as its representative: a contradiction that
          // holds whatever the other hidden slots hold refutes them all. The
          // probe guards the handlers of one changed value: with the item as
          // the rebuild's, that is the ability; with both changed, only the
          // item's own line counts.
          const others = patches.filter(([cs, ci]) => cs !== s || ci !== i);
          const abilityOnly = toID(cls.repItem) === toID(baseItem);
          const own = abilityOnly ? [] : (toID(cls.repAbil) !== toID(baseAbil) ? [[s, i, { ability: cls.repAbil }]] : []);
          const field = abilityOnly ? 'ability' : 'item';
          const val = abilityOnly ? cls.repAbil : cls.repItem;
          const probe = guardedClosedCandidate(formatid, dex, refBase, bestSets, channel, known, s, i, field, val, [...others, ...own]);
          complete = probe.divIdx >= refBase.visLines.length && !probe.contradicted;
          if (probe.contradicted && withinStage2() && (!(own.length || others.length) || probe.ours)
            && prove(s, i, field, val, probe, [...others, ...own], withinStage2).refuted) {
            count('closed 2B class probes, refuted events', eventsNow() - probeEv);
            entry.events += eventsNow() - probeEv;
            count('closed equipment class refuted by simulator');
            dbg2?.(cls, `refuted by its probe (${JSON.stringify(probe.expected)} -> ${JSON.stringify(probe.actual)})`);
            continue;
          }
        }
        count(`closed 2B class probes, ${complete ? 'replayed whole' : 'kept'} events`, eventsNow() - probeEv);
        entry.events += eventsNow() - probeEv;
        // `pre.focusKn` was freshly cloned from `prunedBaseKn` and tightened
        // inside `settleClosedFocus`, so it is already a tightened subset of
        // `prunedBaseKn.get(pid)` whenever non-empty.
        const classKn = pre.focusKn && !pre.empty && !isEmptiedKn(pre.focusKn)
          ? pre.focusKn : cloneOneKn(prunedBaseKn.get(pid));
        const isWide = preOutcome === 'as wide' || pre.empty || !pre.focusKn || isEmptiedKn(pre.focusKn);
        if (complete) {
          if (dbg2) {
            const { natures } = pre.focusKn;
            const names = natures ? [...natures].filter(([, sub]) => !isEmptiedKn(sub)).map(([n]) => n) : candSets[s][i].nature;
            dbg2(cls, `swapped log reproduces (${spreadsLeft(pre.focusKn)} spreads, natures ${names}${pre.cutShort ? ', nature passes cut short' : ''})`);
          }
          surviving.push({
            items: cls.items, abilities: cls.abilities, knowledge: classKn, wide: isWide,
            ...(pre.orders?.length ? { orders: pre.orders } : {}),
            reread: { inputLog: swapLog, candSets, holdsOne: cls.items.length === 1, hiddenKey: hiddenSig(classHidden) },
          });
          continue;
        }
        // Shown otherwise before the replay's end, and not refuted: a rebuild
        // pinned to the class seldom finished, and one that stopped proved
        // nothing, so the class keeps what its read left.
        dbg2?.(cls, 'diverges, kept on its read');
        entry.budgetHit = true;
        surviving.push({ items: cls.items, abilities: cls.abilities, knowledge: classKn, wide: isWide });
      }
    }

    for (const entry of splitPokemon) {
      const { pid, items, abilities, surviving } = entry;
      if (surviving.length) {
        const bkn = prunedBaseKn.get(pid);
        let spreadNarrowed = false;
        let validUnion = true;
        // Every surviving class is already a subset of `bkn`; if any surviving
        // class is as wide as `bkn`, their union equals `bkn` without uniting.
        if (!surviving.some(c => c.wide)) {
          const unionKn = cloneOneKn(surviving[0].knowledge);
          for (let k = 1; k < surviving.length; k++) uniteKnowledge(unionKn, surviving[k].knowledge);
          tighten(unionKn);
          if (isEmptiedKn(unionKn)) {
            validUnion = false;
          } else {
            if (intersectKnowledge(bkn, unionKn.keys, unionKn.dom, unionKn.ties, unionKn.natures)) tighten(bkn);
            spreadNarrowed = spreadsLeft(bkn) < entry.beforeSp;
            if (spreadNarrowed) {
              for (const c of surviving) c.knowledge = clampTo(c.knowledge, bkn);
            }
          }
        }
        if (validUnion) {
          const nextItems = [...new Set(surviving.flatMap(c => c.items))];
          const nextAbils = [...new Set(surviving.flatMap(c => c.abilities))];
          const narrowed = spreadNarrowed || nextItems.length < items.length || nextAbils.length < abilities.length;
          if (narrowed) stage2bChanged = true;
          count(`closed 2B split Pokemon, ${narrowed ? 'narrowed' : 'as wide'}`);
          count(`closed 2B split Pokemon, ${narrowed ? 'narrowed' : 'as wide'} events`, entry.events);
          survivingItems.set(pid, nextItems);
          survivingAbilities.set(pid, nextAbils);
          equipClasses.set(pid, surviving);
          if (!entry.budgetHit) {
            stage2bComplete.add(pid);
            propagateClosedItemClause(bestSets, known, survivingItems, itemClause);
          }
        }
      }
    }

    function applyItemCuts() {
      // Re-apply Item Clause across teammates' equipment classes after Stage 2B,
      // then hold every class to its slot's final item list: the propagation
      // above may already have narrowed a list whose classes were published.
      if (propagateClosedItemClause(bestSets, known, survivingItems, itemClause)) stage2bChanged = true;
      for (const [pid, classes] of equipClasses) {
        if (!survivingItems.has(pid)) continue;
        const allowedI = new Set(survivingItems.get(pid).map(toID));
        const kept = classes.map(c => ({ ...c, items: c.items.filter(it => allowedI.has(toID(it))) })).filter(c => c.items.length);
        if (!kept.length || kept.reduce((n, c) => n + c.items.length, 0) === classes.reduce((n, c) => n + c.items.length, 0)) continue;
        stage2bChanged = true;
        if (kept.length < classes.length) {
          const unionKn = cloneOneKn(kept[0].knowledge);
          for (let k = 1; k < kept.length; k++) uniteKnowledge(unionKn, kept[k].knowledge);
          tighten(unionKn);
          if (isEmptiedKn(unionKn)) continue;
          const bkn = prunedBaseKn.get(pid);
          if (intersectKnowledge(bkn, unionKn.keys, unionKn.dom, unionKn.ties, unionKn.natures)) {
            tighten(bkn);
            for (const c of kept) c.knowledge = clampTo(c.knowledge, bkn);
          }
        }
        equipClasses.set(pid, kept);
      }
    }
    applyItemCuts();

    // A class read before a teammate's item was ruled out read its hits and
    // orders over that item too: it is read again on the narrower lists.
    for (const [pid, classes] of equipClasses) {
      let reread = false;
      for (const c of classes) {
        if (!c.reread || !withinStage2()) continue;
        const hidden = prunedHiddenOf(c.reread.candSets, pid, c.reread.holdsOne);
        if (hiddenSig(hidden) === c.reread.hiddenKey) continue;
        const rrEv = eventsNow();
        const res = await settleClosedFocus({
          inputLog: c.reread.inputLog, observed: lines, channel, baseKnowledge: prunedBaseKn,
          focusId: pid, hidden: Object.keys(hidden).length ? hidden : null, cache: cacheFor(c.reread.inputLog), simCache, disguiseCandidates, deadline,
          eventDeadline: stage2EventDeadline, focusSet: focusSetFor(pid), ...QUICK_READ,
        });
        count('closed classes read again on narrower hidden lists');
        count('closed 2B rereads events', eventsNow() - rrEv);
        if (res.empty || !res.focusKn) continue;
        const beforeC = spreadsLeft(c.knowledge);
        const nextC = clampTo(res.focusKn, c.knowledge);
        if (spreadsLeft(nextC) < beforeC) {
          c.knowledge = nextC;
          c.wide = false;
          reread = true;
        }
        if (res.orders?.length) c.orders = res.orders;
      }
      if (reread) {
        const unionKn = cloneOneKn(classes[0].knowledge);
        for (let k = 1; k < classes.length; k++) uniteKnowledge(unionKn, classes[k].knowledge);
        tighten(unionKn);
        if (!isEmptiedKn(unionKn)) {
          const bkn = prunedBaseKn.get(pid);
          if (intersectKnowledge(bkn, unionKn.keys, unionKn.dom, unionKn.ties, unionKn.natures)) {
            tighten(bkn);
            for (const c of classes) c.knowledge = clampTo(c.knowledge, bkn);
          }
          stage2bChanged = true;
        }
      }
    }
    for (const classes of equipClasses.values()) for (const c of classes) { delete c.reread; delete c.wide; }

    // Propagate newly narrowed speeds across teammates under the final pruned hidden set!
    const finalHidden = prunedHiddenOf(bestSets);
    const tfEv = eventsNow();
    if (stage2bChanged && withinStage2()) {
      const sameHiddenAsFinal = hiddenSig(finalHidden) === prunedBaseHiddenSig;
      let unchangedSkipIds = null;
      if (sameHiddenAsFinal) {
        if (best.orders?.length) {
          orderSpeeds(prunedBaseKn, best.orders);
          for (const [, k] of prunedBaseKn) if (!k.known) tighten(k);
        }
        unchangedSkipIds = new Set([...prunedBaseKn]
          .filter(([id, k]) => !k.known && spreadsLeft(k) < (preStage2BSpreads.get(id) ?? Infinity))
          .map(([id]) => id));
      }
      const teamFinal = await settleClosedFocus({
        inputLog: best.built.inputLog, observed: lines, channel, baseKnowledge: prunedBaseKn,
        focusId: null, hidden: finalHidden, cache: cacheFor(best.built.inputLog), simCache, disguiseCandidates, deadline,
        eventDeadline: stage2EventDeadline, maxPasses: 1, unchangedSkipIds,
      });
      for (const [pid, tkn] of teamFinal.knowledge) {
        const bkn = prunedBaseKn.get(pid);
        if (bkn && !bkn.known && tkn && !isEmptiedKn(tkn)) {
          intersectKnowledge(bkn, tkn.keys, tkn.dom, tkn.ties, tkn.natures);
          tighten(bkn);
          const classes = equipClasses.get(pid);
          if (classes) {
            for (const c of classes) {
              c.knowledge = clampTo(c.knowledge, bkn);
            }
          }
        }
      }
      if (teamFinal.orders?.length) best.orders = teamFinal.orders;
    }
    count('closed 2B team settle events', eventsNow() - tfEv);

    // With no usage cut, hundreds of items can survive. An unread
    // class leaves the whole spread domain open. Ask the same question
    // over groups instead, keeping the other hidden slots open. Only
    // intersect after a complete cover, including every ability.
    if (expandedFormat(formatid) && (!channel || known?.[channel - 1])) {
      const open = fielded.filter(({ s, i }) => {
        const id = `p${s + 1}:${i}`;
        // With neither side known, only finish partial covers.
        if (!channel && !(equipClasses.get(id)?.length > 1)) return false;
        return finalHidden[id]?.items?.length > 8 && !stage2bComplete.has(id);
      }).sort((a, b) => {
        const spA = spreadsLeft(prunedBaseKn.get(`p${a.s + 1}:${a.i}`));
        const spB = spreadsLeft(prunedBaseKn.get(`p${b.s + 1}:${b.i}`));
        const fullA = spA === spreadsLeft(blank.get(`p${a.s + 1}:${a.i}`)) ? 0 : 1;
        const fullB = spB === spreadsLeft(blank.get(`p${b.s + 1}:${b.i}`)) ? 0 : 1;
        return fullA - fullB || spB - spA;
      });
      const groupEvents = eventsNow(), groupStart = readingEvents();
      const until = Math.min(options.eventDeadline ?? Infinity, groupStart + (channel ? 2_500_000 : 400_000) * budgetScale);
      const withinGroups = () => Date.now() < deadline && readingEvents() < until;
      if (open.length && withinGroups()) {
        // Find stateful items the dry alternatives couldn't read. Missing
        // a hint can cost a cut, never a candidate.
        const scout = prunedHiddenOf(bestSets);
        if (channel) {
          for (const { s, i } of open) scout[`p${s + 1}:${i}`].statefulItems = new Set();
          await settleClosedFocus({
            inputLog: best.built.inputLog, observed: lines, channel, baseKnowledge: prunedBaseKn,
            focusId: null, hidden: scout, cache: cacheFor(best.built.inputLog), simCache, disguiseCandidates, deadline, eventDeadline: until, ...QUICK_READ,
          });
        }
        // Keep the item lists, abilities and orders of each class separate.
        for (const { s, i } of open) {
          const seen = [];
          for (const c of equipClasses.get(`p${s + 1}:${i}`) || []) {
            const prior = seen.find(kn => sameClassKnowledge(kn, c.knowledge));
            if (prior) c.knowledge = prior;
            else seen.push(c.knowledge);
          }
        }
        const full = refBase.wantTurns.length - 1;
        const scoutCost = readingEvents() - groupStart;
        const unfinished = open.map(({ s, i }) => {
          const pid = `p${s + 1}:${i}`;
          return { s, i, pid, abilities: scout[pid].abilities };
        });
        const agenda = channel ? unfinished.map(t => {
          const { items, statefulItems } = scout[t.pid];
          return { ...t, groups: groupedItems(dex, items, statefulItems) };
        }) : [];
        const split = pool => [0, 1].map(parity => ({ pool: pool.filter((_, n) => n % 2 === parity) }));
        const refine = [], extra = [];
        // Keep the classes already narrower than half the holder's
        // spreads. Ask about each remaining item with every ability,
        // reading individual natures only after the faster passes.
        const finish = ({ s, i, pid, abilities }, natures = false) => {
          const cutoff = spreadsLeft(prunedBaseKn.get(pid)) / (channel ? 2 : 1);
          const classes = equipClasses.get(pid) || [];
          const volume = byClassKnowledge(kn => spreadsLeft(kn));
          const broad = classes.filter(c => volume(c.knowledge) >= cutoff);
          const items = new Set(broad.flatMap(c => c.items));
          if (!items.size || items.size > (natures ? MAX_EQUIP_CLASSES : 2)) return;
          if (natures && broad.length === classes.length) return;
          let union;
          for (const c of classes) if (!broad.includes(c)) {
            if (!union) union = cloneOneKn(c.knowledge);
            else uniteKnowledge(union, c.knowledge);
          }
          // A fixed item can disturb the order before the first hit.
          // In a spectator view keep the rebuilt order and ask the
          // simulator about all remaining items together on each hit.
          const groups = channel ? [...items].map(item => ({ item })) : [{ pool: [...items] }];
          return { s, i, pid, abilities, groups, union, natures };
        };
        targets: while (withinGroups() && (agenda.length || refine.length || extra.length || unfinished.length)) {
          // A holder can enter and leave without taking or dealing a
          // hit. Finish the covers with damage evidence first, including
          // any groups that need another split.
          const hit = agenda.findIndex(t => best.hitPartners?.get(t.pid)?.length);
          const task = agenda.length ? agenda.splice(Math.max(0, hit), 1)[0] : refine.shift() || extra.shift() || finish(unfinished.shift(), !!channel);
          if (!task) continue;
          const { s, i, pid, abilities, groups } = task;
          const base = prunedBaseKn.get(pid);
          const before = spreadsLeft(base);
          // A verified prefix can suffice for a single holder. Stop
          // after its last active turn in the rebuild, even if a later
          // interaction might narrow its spread further.
          const last = refBase.moveInfoByPid.get(pid)?.lastTurn ?? Infinity;
          const end = last + 1 < full ? last + 1 : Infinity;
          const started = groups.length;
          let cost = scoutCost, turnsRead = full;
          let union = task.union;
          const next = task.next ??= { s, i, pid, abilities, groups: [], retry: true, union: task.union && cloneOneKn(task.union) };
          while (groups.length) {
            const { item, pool } = groups.shift();
            if (!withinGroups()) break targets;
            let inputLog = best.built.inputLog;
            let hidden;
            if (pool) {
              const values = [...new Set([bestSets[s][i].item || '', ...pool])];
              hidden = { ...finalHidden, [pid]: { items: values, abilities } };
            } else {
              const changed = cloneTeamsWithBoxes(bestSets, (cs, ci) => cs === s && ci === i ? { item } : {});
              const candSets = withItemClause(changed, s, i);
              const patches = diffPatches(candSets);
              if (patches.length) inputLog = patchInputLogTeams(refBase.rawInput, formatid, patches);
              hidden = prunedHiddenOf(candSets, pid, true);
              if (abilities) hidden[pid] = { abilities };
            }
            // A long battle can exhaust the allowance before the last
            // group. Starting with the scout, share the remaining events
            // between the groups at the observed cost per turn.
            const began = readingEvents();
            const share = (until - began) / (groups.length + 1);
            const stop = cost ? Math.max(2, Math.floor(share * turnsRead / cost)) : Infinity;
            const beforeTurn = stop < Math.min(end, full) ? stop : end;
            if (beforeTurn < end) count('closed item group prefixes shortened');
            else if (beforeTurn < Infinity) count('closed item groups read through the last active turn');
            const read = await settleClosedFocus({
              inputLog, observed: lines, channel, baseKnowledge: prunedBaseKn, focusId: pid,
              hidden, cache: cacheFor(inputLog), simCache, disguiseCandidates, deadline, eventDeadline: until, focusSet: focusSetFor(pid), beforeTurn, ...QUICK_READ, naturePasses: !!task.natures,
            });
            cost += readingEvents() - began;
            turnsRead += Math.min(beforeTurn, full);
            // The limit stops the next group. A final group that
            // crossed it can still finish the cover on this pass.
            // As in the single-class pass, a completed empty prefix
            // under a fixed item supplies no spreads to the union.
            if (read.empty && !pool) continue;
            if (read.empty || !read.focusKn) continue targets;
            const left = spreadsLeft(read.focusKn);
            if (globalThis.process?.env?.ENCOREABLE_CLOSED_DEBUG) { const r = summarise(read.focusKn).stats; process._rawDebug('[G]', pid, item ?? `pool${pool.length}:${pool.slice(0, 3)}`, 'before', before, 'left', left, 'turn', beforeTurn, r && Object.entries(r).map(([k, v]) => k + v.min + '-' + v.max).join(' ')); }
            if (left >= before) {
              // A large product of hidden callbacks can leave a hit
              // unread. If even after splitting the remaining work has
              // halved, try to finish it now. Otherwise let the other
              // holders go first. Only the entire cover can narrow.
              if (pool?.length > 1) {
                count('closed item groups split');
                groups.unshift(...split(pool));
                task.union = union;
                if (task.retry) refine.unshift(task);
                else if (groups.length * 2 <= started) agenda.unshift(task);
                else agenda.push(task);
              }
              continue targets;
            }
            // The whole slot needs a complete cover. A subset of a
            // class can already keep this group's bound, since the read
            // left all its abilities open. Leave the other items alone.
            const covered = new Set(pool || [item]), classes = equipClasses.get(pid) || [];
            const narrow = byClassKnowledge(kn => clampTo(read.focusKn, kn));
            for (const c of classes) {
              const items = c.items.filter(name => covered.has(name));
              if (!items.length) continue;
              if (items.length < c.items.length) {
                classes.push({ ...c, items: c.items.filter(name => !covered.has(name)) });
                c.items = items;
              }
              c.knowledge = narrow(c.knowledge);
            }
            if (!union) union = cloneOneKn(read.focusKn);
            else uniteKnowledge(union, read.focusKn);
            // Split all pools keeping half the input or more. If none
            // does, remember the widest one in case it still accounts
            // for most of the surviving spreads.
            if (pool?.length > 1 && left * 2 >= before && next.left * 2 >= before) {
              next.groups.push(...split(pool));
              continue;
            }
            let keep = read.focusKn;
            if (pool?.length > 1 && left > (next.left ?? 0)) {
              keep = next.widest;
              next.widest = read.focusKn;
              next.left = left;
              next.groups = split(pool);
            }
            if (keep && !next.union) next.union = keep;
            else if (keep) uniteKnowledge(next.union, keep);
          }
          if (!union) continue;
          tighten(union);
          const bound = clampTo(union, base), remaining = spreadsLeft(bound);
          if (remaining >= before) {
            // A split can leave one or two items accounting for most
            // of the uncertainty. Read those with fixed items, keeping
            // every other class in the cover, including unread ones.
            if (task.retry && next.left * 2 >= before && withinGroups()) {
              const last = finish(task);
              if (last) extra.push(last);
            }
            continue;
          }
          prunedBaseKn.set(pid, bound);
          const narrow = byClassKnowledge(kn => clampTo(kn, bound));
          for (const c of equipClasses.get(pid) || []) c.knowledge = narrow(c.knowledge);
          count('closed grouped item reads narrowed');
          if (next.left * 2 >= remaining && next.union) {
            delete next.widest;
            // Spend spare reads only after the broad covers finish.
            (task.retry || next.left * 2 < before ? extra : refine).push(next);
          }
        }
        count('closed grouped item reads events', eventsNow() - groupEvents);
      }
    }

    // Keep the ordinary equipment search and its budgets intact.
    // The full reading can disprove a candidate even where a trial
    // with the witness's stats diverged long before the move.
    if (moveVetoes.size && !disguises.length && before === Infinity && !options.pin && best.complete) {
      for (const [id, ruledOut] of moveVetoes) {
        const items = survivingItems.get(id);
        const kept = items?.filter(item => !ruledOut.has(toID(item)));
        if (!kept?.length || kept.length === items.length) continue;
        count('held items ruled out by a selected move', items.length - kept.length);
        survivingItems.set(id, kept);
      }
      applyItemCuts();
    }
    refBase.close();
    count('closed stage 2B events', eventsNow() - stage2bFrom);
    if (globalThis.process?.env?.ENCOREABLE_CLOSED_DEBUG) {
      const { counts } = takeCensus();
      process.stderr.write(`[closed census] ${JSON.stringify(Object.fromEntries(Object.entries(counts).filter(([k]) => !k.endsWith(' events'))))}\n`);
    }
    // Write refined knowledge and equipment map back onto `best`.
    equipment = new Map();
    for (const p of best.pokemon) {
      if (p.known) continue;
      const pid = p.id;
      const kn = prunedBaseKn.get(pid);
      if (kn && !isEmptiedKn(kn)) {
        best.knowledge.set(pid, kn);
        Object.assign(p, summarise(kn), { afterEvents: spreadsLeft(kn), contains: (evs, nature = null) => containsSpread(kn, evs, nature) });
      }
      const items = survivingItems.get(pid) || [''];
      const abilities = survivingAbilities.get(pid) || [];
      const classes = equipClasses.get(pid) || [{ items, abilities, knowledge: best.knowledge.get(pid) }];
      equipment.set(pid, { items, abilities, classes });
    }
  }
  best.joints = [];

  return Object.assign(best, {
    sets: best.sets || bestSets,
    ...(equipment ? { equipment } : {}),
    work,
    warnings,
    lost,
    limits: [...limits].sort(),
  });
}

const orderKey = o => speedOrderKey(o, true);

function commonOrders(first = [], other = []) {
  if (!first.length || !other.length) return [];
  const proved = new Set(other.map(orderKey));
  return first.filter(o => proved.has(orderKey(o)));
}

const aliveSub = sub => sub.keys.includes(1) && FLAT.every(x => sub.dom[x].includes(1));

function onlyLiveNature(kn) {
  let only = null;
  for (const sub of kn.natures.values()) {
    if (!aliveSub(sub)) continue;
    if (only) return null;
    only = sub;
  }
  return only;
}

const jointSlice = kn => kn && !kn.known ? (kn.natures ? onlyLiveNature(kn) : kn) : null;
const jointKey = j => `${j.attacker}|${j.stat}|${j.defender}`;

function settleJointSupport(knowledge, joints, orders, stars = new Map()) {
  const index = indexJoints(joints);
  const hasNatures = index.length > 0 && [...knowledge.values()].some(kn => kn.natures);
  let moved = false;
  const idle = new Map();
  for (let n = 0; n < 8; n++) {
    const slices = hasNatures ? new Map([...knowledge].map(([id, kn]) => [id, kn.natures ? onlyLiveNature(kn) : kn])
      .filter(([, slice]) => slice)) : knowledge;
    const cut = index.length && applyJoints(slices, index, orders, idle, stars);
    if (cut && hasNatures) {
      for (const id of slices.keys()) syncKnowledge(knowledge.get(id));
    }
    const ordered = orderSpeeds(knowledge, orders);
    let budget = false;
    for (const kn of knowledge.values()) budget = tighten(kn) || budget;
    if (!cut && !ordered && !budget) break;
    moved = true;
  }
  return moved;
}

/**
 * Infer the Stat Points of every side marked unknown from a replay.
 *
 * @param sets     both teams as set objects - everything the sheets publish. A
 *                 known side's sets carry their real Stat Points.
 * @param known    `[p1Known, p2Known]`
 * @param allSpent assume every unknown set spends all 66 points, as real sets do.
 *                 An assumption, not evidence: off unless asked for.
 * @param usage    the spreads people run, by species and nature, as in
 *                 `usage-spreads.json`: a search starts from the one run most,
 *                 and one that gives up starts again from bulk and the stat each
 *                 nature boosts (`start: 'plain'`); each Pokemon keeps what both
 *                 searches left. Only where a search starts, never evidence.
 * @param maxRounds the rounds that get no further than the furthest one yet;
 *                 a round that gets further costs none, up to four times as
 *                 many rounds in all - a long battle a line a round
 * @param deadline a time from Date.now() past which no round starts and no
 *                 turn is searched further, and the furthest rebuild so far
 *                 is the answer - for a page that waits on it; none by
 *                 default, so the answer never depends on the machine's speed
 * @param spend    what the fallback has left - rebuilds - and the lines it
 *                 searched without getting past, shared with the inferences
 *                 this one runs again under another reading
 * @returns the surviving spreads per Pokemon, the events that removed the rest,
 *          and the reconstruction built from the spread it settled on; and
 *          `work`, what it spent, with what every inference it ran again under
 *          another reading of an Illusion spent added in: `rounds`, the rounds
 *          of the loop; `rebuilds`, every `reconstruct` it called - a round's,
 *          the fallback's and the fallback's check of a line it got past;
 *          `probes`, the runs of the battle those rebuilds played, every
 *          reading of an Illusion they tried included (`cost.probes`);
 *          `fallback`, the rebuilds the fallback made, the check its budget
 *          does not count included; `backtracks` and `dieBacktracks`, every
 *          rebuild's, summed the same way. With no deadline, two runs give the
 *          same counts for any number of threads and on any machine. `stop`,
 *          why the rounds ended (`complete`, `searches`, `stalled`, `rounds`,
 *          `deadline`), and `limits`, every limit that cut a search short on
 *          the way - the rounds' own, the fallback's (`fallbackRebuilds`,
 *          `fallbackTotal`), `guessTries`, `evidencePasses`, and every one a
 *          rebuild names in its report. And `warnings`, each proof a rebuild was handed
 *          and broke - it failed inside a turn the evidence proved, on the
 *          proof's own dice and choices (`brokenProof` in `reconstruct.mjs`) -
 *          as `{ round, turn, expected, actual, pokemon }`: the round that
 *          rebuilt it, or whose fallback did, the line the replay shows and the
 *          one rebuilt, and every Pokemon either names; the inferences run
 *          again under another reading add theirs. The loop goes on as if it
 *          had not been counted. No recording carries either
 *          (`inferenceRecord`).
 * @param parallel threads to spare (`spareThreads` in `speculate.mjs`): the
 *                 starts a search that gives up runs next begin on them at
 *                 once, and are taken in order only if needed - the same
 *                 answer, work and limits as without, sooner
 */
async function inferOnce({
  formatid,
  sets,
  known,
  playerNames,
  observed,
  channel = 1,
  sampleSeed = 1,
  maxProbes = 4000,
  maxRounds = 16,
  deadline = Infinity,
  eventDeadline = Infinity,
  // Stop here too, but only without a rebuild: one that reproduces the log is
  // read in full, however late it came.
  pauseAt = Infinity,
  allSpent = false,
  threads,
  onProgress = () => {},
  forced = null,
  readings = true,
  // Read the switch-ins exactly as `forced` says, the rest as the Pokemon
  // shown: the rebuild tries none as the Illusion user on its own. Knowledge
  // carries from round to round, so a reading the rebuild took up halfway
  // would mix evidence read under two readings; the readings are inferred
  // each on its own instead (`spareDisguises`).
  fixedReadings = true,
  // Another reading has a complete witness. This one must still contribute
  // everything its verified prefix permits to the union.
  alternativeReading = false,
  readingHint = null,
  budgetScale = 1,
  usage = null,
  start = 'default',
  wide = false,
  widest = false,
  // The alternate spectator search uses the other choice of HP lookahead.
  readAhead = false,
  partyLookahead = false,
  noRestarts = false,
  // Keep the cross-Pokémon links on the final reading. The search is
  // unchanged. 'final' and true are the same. `false` leaves a spread a hit
  // already ruled out beside its partner.
  joints = 'final',
  hypotheses = true,
  playback = null,
  proposeOnly = false,
  // One inferred Pokémon's fixed Stat Points. Its nature is still read from
  // the set or inferred, just as it would be without the pin.
  pin = null,
  spend = { rebuilds: FALLBACK_TOTAL * budgetScale, fruitless: new Set() },
  parallel = null,
  // The spreads the battle was really played with, by Pokemon (`p2:0`), where
  // a grader knows them: nothing is decided by them. Each step that removes
  // one is reported (`lost`).
  truth = null,
  // With a closed sheet, what each inferred Pokemon could hold or have in
  // place of an item or ability the log never showed: `{ [id]: { items,
  // abilities } }`, null for one the log showed. The evidence reads each hit
  // and speed under every one of them (`evidencePass`), in the final reading
  // only: the rounds search for a rebuild under the sets given, and what they
  // narrow holds under those sets alone.
  hidden = null,
  focusId = null,
  // List every line that proves something (`events`), not only what the final
  // reading adds to the rounds: that reading then starts from nothing, as it
  // does under `hidden`, at the cost of one more pass. The ranges are the same.
  sources = false,
  // Read the final reading only if the rounds rebuilt the log: a caller that
  // keeps nothing but where a rebuild that did not stopped (the closed
  // climb's guesses) spares the pass.
  finalIfRebuilt = false,
  // Skip the final reading altogether (the caller runs it once after pruning
  // hidden equipment).
  skipFinal = false,
  simCache: givenSimCache = null,
  finalCache: givenFinalCache = null,
  finalBefore = Infinity,
}) {
  if (pin) sets = setsWithPinnedItem(sets, formatid, pin);
  // Restarts and alternate readings return their evidence to this caller.
  // Apply the display projection once, after the readings are combined.
  const options = { ...arguments[0], sets, spend, deferSharedAttacks: true };
  const overEventCap = () => readingEvents() >= Math.min(eventDeadline, pauseAt);
  const overBudget = () => Date.now() >= deadline || overEventCap();
  const markBudgetLimit = () => { limits.add(Date.now() >= deadline ? 'deadline' : 'eventCap'); };
  const hiddenFinal = hidden && Object.keys(hidden).length ? hidden : null;
  hidden = null;
  // `budgetScale` multiplies every search limit at once - probes, backtracks,
  // rounds, the fallback's rebuilds, guess tries, evidence passes and the
  // invisible choices walked - to price what the limits cost
  // (`npm run score -- --budget <n>`). The nested inferences scale the same.
  const S = budgetScale;
  const W = wide ? WIDE : 1;
  maxProbes *= S;
  maxRounds *= S;
  // The sides inferred: their spreads in a rebuild are guesses.
  const guessed = [0, 1].filter(s => !known?.[s]).map(s => `p${s + 1}`);
  // Closed-sheet searches spend a simulator-event allowance on equipment.
  // Keep their search and event accounting independent of open-sheet probes.
  const openSheet = !hiddenFinal && sets.every(team => team.every(set => set.nature && !set.boxes));
  let partyHint = partyLookahead;
  const searchLimits = { maxVariants: MAX_VARIANTS * S, maxDieBacktracks: DIE_BACKTRACKS * S, fixedReadings, guessed, openSheet };
  const dex = Dex.forFormat(formatid);
  // `passes`: every evidence pass, the settles' and the guess picker's - the
  // work a round spends besides its rebuilds, counted as they are.
  const work = { rounds: 0, rebuilds: 0, probes: 0, fallback: 0, backtracks: 0, dieBacktracks: 0, passes: 0 };
  const warnings = [];
  // Each real spread a step removed (`truth`): the Pokemon, the round and the
  // start, the step - a pass's evidence, the speed orders, the budget - and
  // the events or orders that did it. One entry per Pokemon and inference.
  const lost = [];
  // Every limit that cut a search short, here or in a rebuild or an inference
  // this one ran: an answer reached past one is no proof that more would not
  // have found more.
  const limits = new Set();
  // A proof the fallback's check broke is handed to the next round as well,
  // and breaks there again: each is counted once.
  const broken = new Set();
  const counted = (b, byFallback = false, proved = null) => {
    work.rebuilds++;
    if (byFallback) work.fallback++;
    work.probes += b.cost.probes;
    work.backtracks += b.cost.backtracks;
    work.dieBacktracks += b.cost.dieBacktracks;
    for (const l of b.cost.limits) limits.add(l);
    const at = b.brokenProof;
    if (at && proved && !broken.has(proved)) {
      broken.add(proved);
      warnings.push({ round: rounds, turn: at.turn, expected: at.expected, actual: at.actual, pokemon: namedBy([at.expected, at.actual]) });
    }
    return b;
  };
  const absorb = (res) => {
    for (const k of Object.keys(work)) work[k] += res.work[k];
    warnings.push(...res.warnings);
    lost.push(...(res.lost || []));
    for (const l of res.limits) limits.add(l);
    return res;
  };
  const lines = observed.filter(l => typeof l === 'string');

  // Where a side's HP is printed exactly, its max HP is printed too, and that
  // is the HP stat outright. Only the first guess uses it; the evidence pass
  // derives it again from the simulator.
  const exactHp = new Map();
  for (const line of lines) {
    const parts = line.split('|');
    if (!['switch', 'drag', 'replace'].includes(parts[1])) continue;
    const side = identSide(parts[2]);
    const m = /^(\d+)\/(\d+)$/.exec(String(parts[4] || '').split(' ')[0]);
    if (m && Number(m[2]) !== 100 && (channel === -1 || side === `p${channel}`)) {
      exactHp.set(`${side}:${identName(parts[2])}`, Number(m[2]));
    }
  }

  const blank = new Map();
  const natureOrder = new Map();
  // Packed rebuild teams lose which abilities are assumptions.
  const disguiseCandidates = new Set();
  for (const [s, team] of sets.entries()) {
    for (const [i, set] of team.entries()) {
      const id = `p${s + 1}:${i}`;
      if (couldDisguise(dex, set)) disguiseCandidates.add(id);
      blank.set(id, freshKnowledge(set, known[s], allSpent && pin?.id !== id, dex));
      if (pin?.id === id) pinKnowledge(blank.get(id), pin.evs);
      if (!known[s] && !set.nature) natureOrder.set(id, orderedNatures(usage, dex, set));
    }
  }
  if (hypotheses && sets.some((team, s) => !known?.[s] && team.some(set => set?.boxes))) {
    return inferClosed(options, { absorb, work, warnings, lost, limits, blank });
  }
  const evidencePass = options => readEvidence({ ...options, disguiseCandidates });
  const sameGuess = (a, b) => sameSpread(a, b)
    && (a.nature ? canonicalNatureName(a.nature) : undefined) === (b.nature ? canonicalNatureName(b.nature) : undefined);
  // Each unknown set's first guess: the spread people run most with its
  // species and nature, one its printed max HP allows, or where there is none
  // - and from the other start (`start: 'plain'`) - bulk and the stat its
  // nature boosts. Real sets are mostly the common ones, so the first guess is
  // often right and a round that guesses right is one fewer. A guess is only
  // where the search begins.
  const firstGuesses = from => sets.map((team, s) => team.map((set, i) => {
    if (known[s]) return fullEvs(set.evs);
    const max = exactHp.get(`p${s + 1}:${set.name || set.species}`);
    let hp;
    if (max) {
      const model = new Battle({ formatid });
      try { hp = hpGuess(model, set, max); } finally { model.destroy(); }
    }
    const usual = from !== 'plain' ? usualSpreads(usage, dex, set).find(u => hp === undefined || u.evs.hp === hp) : null;
    if (pin?.id === `p${s + 1}:${i}`) {
      return { ...pin.evs, ...(set.nature ? {} : { nature: canonicalNatureName(usual?.nature) }) };
    }
    if (!set.nature) {
      if (usual) return { ...usual.evs, nature: canonicalNatureName(usual.nature) };
      return { ...defaultSpread(dex, set, hp), nature: 'Serious' };
    }
    return usual ? { ...usual.evs } : defaultSpread(dex, set, hp);
  }));
  const prior = openSheet && !pin && !readings && start === 'default' && !wide && !widest ? readingHint : null;
  let picks = playback?.picks || prior?.picks || firstGuesses(start);
  // An open-sheet spectator pin can borrow the last successful play.
  // First reproduce that whole play with its old spreads. The picker can
  // then solve all the linked hits together under the *new* pin. This
  // preliminary play is never a witness for an edit.
  const pinPrior = options.pinStart;
  let pinVerified = false;
  let pinScaffold = null;
  if (pinPrior) {
    for (const [s, team] of picks.entries()) {
      if (known[s]) continue;
      for (const i of team.keys()) {
        const id = `p${s + 1}:${i}`;
        if (id !== pin.id || !known.some(Boolean)) team[i] = fullEvs(pinPrior.get(id).used);
      }
    }
  }
  const ahead = parallel && deadline === Infinity && start === 'default' && !wide && !readAhead && !partyLookahead && !noRestarts
    ? parallel.ahead(restarts()) : null;

  // Cross-round simulator cache: keyed by full battle-state + move/crit/draws
  // signature, so dry damage rows never re-run `getDamage` across rounds.
  const simCache = givenSimCache || new Map();

  // Every speed order a round's own evidence read, by its two Pokemon and
  // tables: applied in every settle after, the guess picker's too, so a pin
  // on one Speed moves the other.
  const orders = new Map();
  let watched = null;
  // `who` names the caller for the census: a round's evidence, the guess
  // picker's key or pick, the final reading.
  const settle = async (inputLog, knowledge, cache, record = false, learn = false, kept = [], beforeTurn = Infinity, who = 'other', lenient = false, onePass = false) => {
    const settleFrom = eventsNow();
    try {
      const out = await settleOnce(inputLog, knowledge, cache, record, learn, kept, beforeTurn, who, lenient, onePass);
      count(`settle ${who}`);
      count(`settle ${who} passes`, out.passes || 0);
      return out;
    } finally {
      count(`settle ${who} events`, eventsNow() - settleFrom);
    }
  };
  const settleOnce = async (inputLog, knowledge, cache, record, learn, kept, beforeTurn, who, lenient, onePass) => {
    const counts = () => new Map([...knowledge].map(([id, kn]) => [id, spreadsLeft(kn)]));
    let readJoints = null;
    const natureJoints = wantJoints ? new Map() : null;
    const passOrdersRead = new Map();
    const keepOrders = pass => {
      for (const o of pass.orders || []) passOrdersRead.set(orderKey(o), o);
    };
    const initial = record ? counts() : null;
    let first = null;
    let afterFirst = null;
    let passes = 0;
    const keptOrders = beforeTurn < Infinity ? kept.filter(o => !(o.turn >= beforeTurn)) : kept;
    // The orders the rounds read under the sets given only, none of them in a
    // reading under every hidden item and ability.
    const roundOrders = () => (hidden ? [] : [...orders.values()]);
    // The real spreads still possible, watched in what the rounds keep and in
    // the final reading: a guess picker's knowledge is pinned to a guess.
    const watch = truth && (knowledge === watched || record);
    const gone = () => new Set([...knowledge].filter(([id, kn]) => truth[id] && !kn.known && !containsSpread(kn, truth[id])).map(([id]) => id));
    let was = watch ? gone() : null;
    const speedOf = (id, table, end) => (truth[id] ? table[fullEvs(truth[id]).spe] : end(...table.filter((_, v) => knowledge.get(id)?.dom.spe[v])));
    const report = async (step, before) => {
      const now = gone();
      for (const id of now) {
        if (was.has(id) || lost.some(l => l.id === id)) continue;
        let by = [];
        if (step === 'evidence') {
          // The pass again from what it started with, recording what each event removed.
          const again = await evidencePass({ inputLog, observed: lines, channel, knowledge: before, cache, simCache, record: true, truth: Object.fromEntries(Object.entries(truth).map(([k, v]) => [k, fullEvs(v)])), beforeTurn, hidden });
          const cuts = (again.events || []).flatMap(e => e.cuts.filter(c => c.id === id).map(c => ({ turn: e.turn, what: e.what, narrowed: c.narrowed, real: !!c.lostReal })));
          by = cuts.filter(c => c.real);
          if (!by.length) by = cuts;
          by = by.map(({ real, ...c }) => c);
          // No event's cut: say which part of the knowledge lost it, a flat
          // stat's values or the chained ones.
          if (!by.length) {
            const kn = knowledge.get(id);
            const real = fullEvs(truth[id]);
            const flat = FLAT.filter(x => !kn.dom[x]?.[real[x]]);
            by = [{ what: flat.length ? `no event: ${flat.join(', ')} lost the real value` : 'no event: the chained stats lost the real spread' }];
          }
        } else if (step === 'orders') {
          const named = roundOrders().filter(o => o.fast === id || o.slow === id);
          by = named.filter(o => (o.strict
            ? speedOf(o.fast, o.tf, Math.max) <= speedOf(o.slow, o.ts, Math.min)
            : speedOf(o.fast, o.tf, Math.max) < speedOf(o.slow, o.ts, Math.min)));
          if (!by.length) by = named;
          by = by.map(o => ({ turn: o.turn, what: o.what || `${o.fast} before ${o.slow}` }));
        }
        lost.push({ id, real: fullEvs(truth[id]), step, round: rounds, start: widest ? 'widest' : wide ? 'wide' : start, ...(forced?.length ? { reading: [...forced] } : {}), final: !!record, by: by.slice(0, 6) });
      }
      was = now;
    };
    if (!learn && !record) {
      const allOrders = [...roundOrders(), ...keptOrders];
      for (let pre = true; pre;) {
        pre = false;
        for (const kn of knowledge.values()) if (!kn.known) pre = tighten(kn) || pre;
        pre = orderSpeeds(knowledge, allOrders) || pre;
      }
      if ([...knowledge.values()].some(kn => !kn.known && (!kn.keys.includes(1) || FLAT.some(x => !kn.dom[x].includes(1))))) {
        return {
          events: [], orders: [], checks: [], cutoff: null, scaffoldOrders: [], cutoffSpeeds: [],
          seen: new Set(), lent: new Map(), initial: null, afterFirst: null, passes: 0,
        };
      }
    }
    const multiIds = [...knowledge].filter(([, kn]) => !kn.known && kn.natures).map(([id]) => id);
    if (!multiIds.length) {
      while (passes < 8 * S) {
        if (passes > 0 && overBudget()) { markBudgetLimit(); break; }
        // Only the last pass supplies links. Release the previous pass's
        // tables before running another simulation.
        readJoints = null;
        const before = watch ? cloneKnowledge(knowledge) : null;
        const pass = await evidencePass({ inputLog, observed: lines, channel, knowledge, cache, simCache, record: record && !first, beforeTurn, lenient, fixedParty: lenient && partyHint, joints: wantJoints ? 'deferred' : false, hidden });
        if (pass.readJoints) {
          readJoints = pass.readJoints;
          delete pass.readJoints;
        }
        keepOrders(pass);
        passes++;
        work.passes++;
        let moved = false;
        for (const r of pass.recs) moved = intersectKnowledge(knowledge.get(r.id), r.keys, r.flat, r.ties) || moved;
        if (watch) await report('evidence', before);
        if (learn) for (const o of pass.orders || []) orders.set(speedOrderKey(o), o);
        moved = orderSpeeds(knowledge, [...roundOrders(), ...(learn ? [] : (pass.orders || [])), ...keptOrders]) || moved;
        if (watch) await report('orders');
        for (const kn of knowledge.values()) moved = tighten(kn) || moved;
        if (watch) await report('budget');
        if (!first) {
          first = pass;
          if (record) afterFirst = counts();
        }
        if (!moved && passes === 1) count(`settle ${who} that changed nothing`);
        if (!moved || onePass) break;
        if (passes === 8 * S) limits.add('evidencePasses');
      }
    } else {
      const unionStats = (states) => {
        const out = {};
        for (const s of STAT_IDS) {
          let lo = Infinity;
          let hi = -Infinity;
          for (const st of states.values()) {
            if (!st.count || !st.stats?.[s]) continue;
            lo = Math.min(lo, st.stats[s].min);
            hi = Math.max(hi, st.stats[s].max);
          }
          out[s] = lo <= hi ? { min: lo, max: hi } : null;
        }
        return out;
      };
      let prevSubMoved = false;
      let prevMovedNatures = new Map();
      let prevMovedIds = new Set();
      let prevOnlyLive = new Map();
      while (passes < 8 * S) {
        if (passes > 0 && overBudget()) { markBudgetLimit(); break; }
        readJoints = null;
        const before = watch ? cloneKnowledge(knowledge) : null;
        const needRecord = record && !first;
        const preBase = needRecord ? cloneKnowledge(knowledge) : null;
        const startStates = needRecord ? new Map(multiIds.map((id) => {
          const kn = knowledge.get(id);
          let blankSum = null;
          return [id, new Map([...kn.natures].map(([n, sub]) => {
            const isFull = !Object.keys(sub.ties || {}).length && FLAT.every(s => sub.dom[s].every(v => v === 1));
            const sum = isFull && blankSum ? blankSum : summarise(sub);
            if (isFull && !blankSum) blankSum = sum;
            return [n, { count: sum.spreads, stats: sum.stats }];
          }))];
        })) : null;
        const moveVetoes = who === 'final' && !first && options.moveVetoes ? new Map() : null;
        const keepBaseLinks = wantJoints && [...knowledge.values()].filter(jointSlice).length > 1;
        const basePass = await evidencePass({
          inputLog, observed: lines, channel, knowledge, cache, simCache, record: needRecord, beforeTurn, lenient,
          joints: keepBaseLinks ? 'deferred' : false, hidden,
          // Read the union once on the final scaffold. Earlier passes keep
          // the existing per-nature search and witness selection.
          natureHits: who === 'final' && !first,
          moveVetoes,
        });
        if (moveVetoes && !basePass.hiddenTaint && !basePass.cutoff) {
          for (const [id, ids] of moveVetoes) options.moveVetoes.set(id, ids);
        }
        if (basePass.readJoints) {
          readJoints = basePass.readJoints;
          delete basePass.readJoints;
        }
        // A nature subpass proves its orders only under that nature.
        keepOrders(basePass);
        passes++;
        work.passes++;
        let baseMoved = false;
        for (const r of basePass.recs) baseMoved = intersectKnowledge(knowledge.get(r.id), r.keys, r.flat, r.ties) || baseMoved;
        if (learn) for (const o of basePass.orders || []) orders.set(orderKey(o), o);
        const passOrders = [...roundOrders(), ...(learn ? [] : (basePass.orders || [])), ...keptOrders];
        baseMoved = orderSpeeds(knowledge, passOrders) || baseMoved;
        for (const kn of knowledge.values()) baseMoved = tighten(kn) || baseMoved;

        const seenNow = new Set(basePass.recs.filter(r => r.seen).map(r => r.id));
        const needNatureSet = new Set(basePass.recs.filter(r => r.seen && r.needsNaturePass).map(r => r.id));
        const activeMulti = multiIds.filter(id => seenNow.has(id));
        const subTargets = (passes > 1 && !baseMoved && !prevSubMoved ? [] : activeMulti.filter(id => needNatureSet.has(id)))
          .filter(id => !focusId || id === focusId);
        const subEvents = new Map();
        const extraLent = new Map(basePass.recs.map(r => [r.id, new Set(r.lent || [])]));
        const extraChecks = [...(basePass.checks || [])];
        const checkKeys = new Set(extraChecks.map(c => `${c.turn}|${c.what}|${c.reason}`));
        let anySubMoved = false;
        const recById = new Map(basePass.recs.map(r => [r.id, r]));
        const nextMovedNatures = new Map();
        const nextMovedIds = new Set();
        const curOnlyLive = new Map(activeMulti.map(oid => [oid, onlyLiveNature(knowledge.get(oid))]));
        const subFocusSetFor = (() => {
          if (disguiseCandidates?.size || (basePass.coupled ?? Infinity) < Infinity || !subTargets.length) return () => null;
          if (lines.some(l => /^\|-(?:transform|copyboost|swapboost)|(?:Guard|Power|Speed) Swap|Pain Split|Baton Pass|Beat Up/.test(l))) return () => null;
          const unknownSeen = new Set([...seenNow].filter(id => !knowledge.get(id)?.known));
          if (unknownSeen.size <= 1) return () => null;
          const adj = new Map();
          const addEdge = (a, b) => {
            if (!a || !b || a === b || !unknownSeen.has(a) || !unknownSeen.has(b)) return;
            let sa = adj.get(a); if (!sa) adj.set(a, sa = new Set()); sa.add(b);
            let sb = adj.get(b); if (!sb) adj.set(b, sb = new Set()); sb.add(a);
          };
          for (const r of basePass.recs) {
            for (const oid of r.partners || []) addEdge(r.id, oid);
            for (const oid of r.hitPartners || []) addEdge(r.id, oid);
          }
          for (const o of passOrders) addEdge(o.fast, o.slow);
          const memo = new Map();
          return (pid) => {
            if (memo.has(pid)) return memo.get(pid);
            const comp = new Set([pid]);
            const q = [pid];
            while (q.length) {
              const cur = q.pop();
              for (const nxt of adj.get(cur) || []) {
                if (!comp.has(nxt)) { comp.add(nxt); q.push(nxt); }
              }
            }
            const res = comp.size < unknownSeen.size ? comp : null;
            memo.set(pid, res);
            return res;
          };
        })();

        for (const id of subTargets) {
          if (overBudget()) { markBudgetLimit(); break; }
          const kn = knowledge.get(id);
          let runOnly = null;
          if (passes > 1 && !baseMoved && !needRecord) {
            const rec = recById.get(id);
            const otherPinnedChanged = activeMulti.some(oid => oid !== id && curOnlyLive.get(oid) !== prevOnlyLive.get(oid));
            const partnerMoved = otherPinnedChanged
              || [...(rec?.partners || []), ...(rec?.coupled || [])].some(p => p !== id && prevMovedIds.has(p))
              || passOrders.some(o => (o.fast === id && o.slow !== id && prevMovedIds.has(o.slow))
                || (o.slow === id && o.fast !== id && prevMovedIds.has(o.fast)));
            if (!partnerMoved) {
              if (!prevMovedIds.has(id)) continue;
              runOnly = prevMovedNatures.get(id) || null;
              if (runOnly && !runOnly.size) continue;
            }
          }
          let subMoved = false;
          const movedSet = new Set();
          const byNat = new Map();
          const readNature = natureReader(dex, id);
          const subFocus = subFocusSetFor(id);
          for (const [n, sub] of kn.natures) {
            if (runOnly && !runOnly.has(n)) continue;
            const seedSub = needRecord ? preBase.get(id).natures.get(n) : sub;
            if (!aliveSub(seedSub)) continue;
            if (overBudget()) { markBudgetLimit(); break; }
            const passKn = new Map(knowledge);
            for (const otherId of activeMulti) {
              if (otherId === id) continue;
              const only = curOnlyLive.get(otherId);
              if (only) passKn.set(otherId, only);
            }
            passKn.set(id, seedSub);
            // A joint from a conditional reading stands only if the nature it
            // assumed is forced. Other pinned natures already meet that test.
            const keepLinks = wantJoints && onlyLiveNature(kn) === sub;
            // Hits on this Pokemon are read across the natures still open for the
            // others, as the base pass reads them on the final scaffold.
            const pass = () => evidencePass({ inputLog, observed: lines, channel, knowledge: passKn, cache, simCache, record: needRecord, beforeTurn, lenient, joints: keepLinks ? 'deferred' : false, hidden, natureHits: who === 'final' && !first ? id : false, natureOf: id, focusSet: keepLinks ? null : subFocus });
            // The links are this nature's own, so its pass is never shared.
            const { pass: subPass, shared } = keepLinks ? { pass: await pass(), shared: false } : await readNature(n, seedSub, pass);
            if (!shared) work.passes++;
            const r = subPass.recs.find(x => x.id === id);
            if (r) {
              for (const l of r.lent || []) extraLent.get(id)?.add(l);
              if (aliveSub(sub) && intersectKnowledge(sub, r.keys, r.flat, r.ties)) { tighten(sub); subMoved = true; movedSet.add(n); }
            }
            for (const j of subPass.readJoints?.() || []) {
              if (j.attacker !== id && j.defender !== id) continue;
              if (jointSlice(passKn.get(j.attacker)) && jointSlice(passKn.get(j.defender))) natureJoints.set(jointKey(j), j);
            }
            if (needRecord) byNat.set(n, subPass.events || []);
            for (const c of subPass.checks || []) {
              const ck = `${c.turn}|${c.what}|${c.reason}`;
              if (!checkKeys.has(ck)) { checkKeys.add(ck); extraChecks.push(c); }
            }
          }
          if (subMoved) {
            syncKnowledge(kn);
            anySubMoved = true;
            nextMovedIds.add(id);
            nextMovedNatures.set(id, movedSet);
          }
          if (needRecord) subEvents.set(id, byNat);
        }

        if (watch) await report('evidence', before);
        if (anySubMoved) {
          const beforePost = new Map(activeMulti.map(oid => [oid, spreadsLeft(knowledge.get(oid))]));
          anySubMoved = orderSpeeds(knowledge, passOrders) || anySubMoved;
          if (watch) await report('orders');
          for (const kn of knowledge.values()) anySubMoved = tighten(kn) || anySubMoved;
          if (watch) await report('budget');
          for (const oid of activeMulti) {
            if (spreadsLeft(knowledge.get(oid)) < beforePost.get(oid)) {
              nextMovedIds.add(oid);
              nextMovedNatures.delete(oid);
            }
          }
        } else if (watch) {
          await report('orders');
          await report('budget');
        }
        prevSubMoved = anySubMoved;
        prevMovedNatures = nextMovedNatures;
        prevMovedIds = nextMovedIds;
        prevOnlyLive = curOnlyLive;
        const moved = baseMoved || anySubMoved;

        if (!first) {
          let mergedEvents = basePass.events || [];
          if (needRecord && activeMulti.length) {
            const orderKeys = [];
            const headerByKey = new Map();
            const cutsByKey = new Map();
            const baseMultiCuts = new Map();
            const indexEvents = (evs, onCut) => {
              const seenOcc = new Map();
              for (const ev of evs) {
                const sig = `${ev.turn}|${ev.what}`;
                const occ = (seenOcc.get(sig) || 0) + 1;
                seenOcc.set(sig, occ);
                const key = `${sig}|${occ}`;
                if (!headerByKey.has(key)) {
                  orderKeys.push(key);
                  headerByKey.set(key, { turn: ev.turn, what: ev.what, ...(ev.who ? { who: ev.who } : {}), ...(ev.shown ? { shown: ev.shown } : {}) });
                  cutsByKey.set(key, new Map());
                }
                onCut(key, ev);
              }
            };
            const multiSet = new Set(activeMulti);
            indexEvents(basePass.events || [], (key, ev) => {
              for (const c of ev.cuts) {
                if (!multiSet.has(c.id)) {
                  cutsByKey.get(key).set(c.id, c);
                } else {
                  if (!baseMultiCuts.has(key)) baseMultiCuts.set(key, new Map());
                  baseMultiCuts.get(key).set(c.id, c);
                }
              }
            });
            const perIdNatCuts = new Map(activeMulti.map(id => [id, new Map()]));
            for (const [id, byNat] of subEvents) {
              for (const [n, evs] of byNat) {
                indexEvents(evs, (key, ev) => {
                  const cut = ev.cuts.find(c => c.id === id);
                  if (!cut) return;
                  if (!perIdNatCuts.get(id).has(key)) perIdNatCuts.get(id).set(key, new Map());
                  perIdNatCuts.get(id).get(key).set(n, cut);
                });
              }
            }
            const noSubIds = activeMulti.filter(id => !subEvents.get(id)?.size);
            const hasBaseOrders = Boolean(basePass.orders?.length);
            mergedEvents = [];
            for (const key of orderKeys) {
              const header = headerByKey.get(key);
              const cuts = [...cutsByKey.get(key).values()];
              for (const id of activeMulti) {
                const natCuts = perIdNatCuts.get(id)?.get(key);
                const baseCut = baseMultiCuts.get(key)?.get(id);
                if (!natCuts?.size) {
                  if (!baseCut) continue;
                  if (header.what.startsWith('every speed order at once') && (subEvents.get(id)?.size || hasBaseOrders)) continue;
                  const states = startStates.get(id);
                  let beforeCount = 0;
                  for (const st of states.values()) beforeCount += st.count;
                  const beforeStats = unionStats(states);
                  for (const [n, st] of states) {
                    if (!st.count) continue;
                    const nextStats = Object.fromEntries(STAT_IDS.map((s) => {
                      const a = st.stats?.[s];
                      const b = baseCut.stats?.[s];
                      if (!a || !b) return [s, null];
                      const min = Math.max(a.min, b.min);
                      const max = Math.min(a.max, b.max);
                      return [s, min <= max ? { min, max } : null];
                    }));
                    const nextCount = st.count === baseCut.before ? baseCut.after : Math.min(st.count, baseCut.after);
                    states.set(n, { count: nextCount, stats: nextStats });
                  }
                  let afterCount = 0;
                  for (const st of states.values()) afterCount += st.count;
                  if (afterCount < beforeCount) {
                    const afterStats = unionStats(states);
                    const narrowed = STAT_IDS.filter(s => JSON.stringify(beforeStats[s]) !== JSON.stringify(afterStats[s]));
                    cuts.push({ ...baseCut, before: beforeCount, after: afterCount, narrowed: narrowed.length ? narrowed : baseCut.narrowed, stats: afterStats });
                  }
                  continue;
                }
                const states = startStates.get(id);
                let beforeCount = 0;
                for (const st of states.values()) beforeCount += st.count;
                const beforeStats = unionStats(states);
                let pokeName = id;
                for (const [n, cut] of natCuts) {
                  pokeName = cut.pokemon || pokeName;
                  states.set(n, { count: cut.after, stats: cut.stats });
                }
                let afterCount = 0;
                for (const st of states.values()) afterCount += st.count;
                if (afterCount < beforeCount) {
                  const afterStats = unionStats(states);
                  const narrowed = STAT_IDS.filter(s => JSON.stringify(beforeStats[s]) !== JSON.stringify(afterStats[s]));
                  cuts.push({ id, pokemon: pokeName, before: beforeCount, after: afterCount, narrowed, stats: afterStats });
                }
              }
              if (cuts.length) mergedEvents.push({ ...header, cuts });
            }
            if (noSubIds.length && hasBaseOrders) {
              const pokeNameOf = (id) => {
                const [side, slot] = id.split(':');
                const set = sets[Number(side.slice(1)) - 1]?.[Number(slot)];
                return set?.species || set?.name || id;
              };
              const simKn = cloneKnowledge(preBase);
              for (const r of basePass.recs) {
                const onlyHpFlat = { atk: new Uint8Array(SPAN).fill(1), spa: new Uint8Array(SPAN).fill(1), spe: new Uint8Array(SPAN).fill(1) };
                intersectKnowledge(simKn.get(r.id), r.keys, noSubIds.includes(r.id) ? onlyHpFlat : r.flat, r.ties);
              }
              for (const id of activeMulti) {
                if (!noSubIds.includes(id)) simKn.set(id, cloneKnowledge(new Map([[id, knowledge.get(id)]])).get(id));
                else tighten(simKn.get(id));
              }
              const recordOrderStep = (stepOrders, turn, what, who = null) => {
                if (!orderSpeeds(simKn, stepOrders)) return;
                const cuts = [];
                for (const id of noSubIds) {
                  tighten(simKn.get(id));
                  const states = startStates.get(id);
                  let beforeCount = 0;
                  for (const st of states.values()) beforeCount += st.count;
                  const beforeStats = unionStats(states);
                  for (const [n, sub] of simKn.get(id).natures) {
                    const sum = summarise(sub);
                    states.set(n, { count: sum.spreads, stats: sum.stats });
                  }
                  let afterCount = 0;
                  for (const st of states.values()) afterCount += st.count;
                  if (afterCount < beforeCount) {
                    const afterStats = unionStats(states);
                    const narrowed = STAT_IDS.filter(s => JSON.stringify(beforeStats[s]) !== JSON.stringify(afterStats[s]));
                    cuts.push({ id, pokemon: pokeNameOf(id), before: beforeCount, after: afterCount, narrowed: narrowed.length ? narrowed : ['spe'], stats: afterStats });
                  }
                }
                if (cuts.length) mergedEvents.push({ turn, what, ...(who ? { who } : {}), cuts });
              };
              for (const o of basePass.orders) {
                recordOrderStep([o], o.turn, o.what || `${pokeNameOf(o.fast)} acted before ${pokeNameOf(o.slow)}`, o.who);
              }
              if (basePass.orders.length > 1) {
                const lastTurn = Math.max(...basePass.orders.map(o => o.turn ?? 0));
                recordOrderStep(basePass.orders, lastTurn, 'every speed order at once, each bound passed on to the Pokemon ordered against it');
              }
            }
          }
          first = {
            ...basePass,
            events: mergedEvents,
            checks: extraChecks,
            recs: basePass.recs.map(r => ({ ...r, lent: [...(extraLent.get(r.id) || [])] })),
          };
          if (record) afterFirst = counts();
        }
        if (!moved || onePass) break;
        if (passes === 8 * S) limits.add('evidencePasses');
      }
    }
    let passJoints = readJoints?.() ?? null;
    if (wantJoints && multiIds.length) {
      const live = new Set([...knowledge].filter(([, kn]) => jointSlice(kn)).map(([id]) => id));
      const links = new Map((passJoints || []).map(j => [jointKey(j), j]));
      for (const [key, j] of natureJoints) links.set(key, j);
      passJoints = [...links.values()].filter(j => live.has(j.attacker) && live.has(j.defender));
    }
    return {
      events: first.events,
      orders: [...passOrdersRead.values()],
      checks: first.checks,
      cutoff: first.cutoff,
      scaffoldOrders: first.scaffoldOrders || [],
      cutoffSpeeds: first.cutoffSpeeds || [],
      noTrace: first.noTrace,
      seen: new Set(first.recs.filter(r => r.seen).map(r => r.id)),
      lent: new Map(first.recs.map(r => [r.id, r.lent || []])),
      partners: new Map(first.recs.map(r => [r.id, r.partners || []])),
      hitPartners: new Map(first.recs.map(r => [r.id, r.hitPartners || []])),
      coupled: first.coupled ?? Infinity,
      initial,
      afterFirst,
      passes,
      reach: first.reach,
      hpOnly: first.hpOnly || 0,
      joints: passJoints,
    };
  };

  const knowledge = cloneKnowledge(blank);
  if (pinPrior) for (const [id, p] of pinPrior) {
    if (id !== pin.id) knowledge.set(id, unpackKnowledge(p.knowledge));
  }
  watched = knowledge;
  let built = playback?.built || null;
  // Per Pokemon, the others whose Stat Points moved one of its stats, from the
  // last round's evidence.
  let lent = new Map();
  // Set for the final reading, so only that settle records the links.
  let wantJoints = false;
  let rounds = 0;
  // Whether a guess picker settles each key it pins before picking on it. It
  // does not, until a picker finds no guess without: from then on, in this
  // inference, it does (`pickGuesses`).
  let settleKeys = false;
  let level = 0;
  // The budget a turn has needed - a round that got further than the last on
  // a bigger one, or the fallback's word that the guess passes under it: a
  // new guess starts from it, since the dice a round hands on are addressed
  // by ordinal and do not survive a guess that draws a different number of
  // them before that turn.
  let floor = 0;
  let reached = null;
  let exact = null;
  let pins = pinPrior ? options.pinDice ?? null : prior?.pins ?? null;
  const started = Date.now();
  // One seed for every round, so the dice a round hands on land on the same
  // generator: an ordinal nobody pinned draws the same value every time. When
  // a resampled search gets further than the one before it, its generator
  // becomes the rounds' seed so the dice it settled keep landing where they did.
  let activeSample = sampleSeed;
  let resamples = 0;
  let seed = sampler(activeSample ^ 0x5eed).seed();
  let roundSample = activeSample;
  let roundSeed = seed;

  // A wrong guess makes a turn that no die can repair, and a full search spends
  // its whole budget proving that. So a guess is first tried on a small budget,
  // and a bigger one is only spent on a guess the evidence has no quarrel with.
  // The last resort samples differently: the search's own uniform choices can
  // corner it where a different draw of them would not.
  const playerSheet = openSheet && guessed.length === 1;
  // Compare just the public switch identity and details. A disguise can
  // account for a different status as well as a different amount of HP.
  // This is a search hint only. The log still has to match in full.
  const switchReading = (diff, witness = built) => {
    if (!openSheet || !(readings || alternativeReading) || !fixedReadings || wide || widest || start !== 'default'
      || !diff) return false;
    if (!/^\|(switch|drag)\|/.test(diff.expected)) {
      // We already have a complete witness. A different entrant can
      // change an announcement immediately after the switch, too. On
      // a repeated stop there keep this reading's verified prefix in
      // the union, even if a wider dice search might play further.
      if (!alternativeReading || diff.turn !== prior?.turn) return false;
      const { action } = locate(splitTurns(lines)[diff.turn] || [], diff);
      return action.length > 1 && /^\|(switch|drag)\|/.test(action[0]);
    }
    const expected = diff.expected.split('|');
    const actual = String(diff.actual || '').split('|');
    if (expected.length !== actual.length || !expected.every((v, i) => i === 4 || actual[i] === v)) return false;
    if (alternativeReading) return true;
    return disguisableStays(formatid, packOf(picks), channel, observed, guessed)
      .some(({ at, turn }) => turn === diff.turn && !witness?.forced?.includes(at) && lines[at]?.split('|')[2] === expected[2]);
  };
  const preferredChoice = b => {
    const turn = b?.report.diffs[0]?.turn;
    const variant = b?.pins.variants[turn];
    return openSheet && variant && b.report.hidden?.includes(turn) ? { turn, variant } : null;
  };
  const lastProbes = openSheet ? Math.min(maxProbes, (playerSheet ? 144 : 96) * S) : maxProbes;
  const budgets = [
    { maxProbes: Math.min(maxProbes, (playerSheet ? 10 : openSheet ? 12 : 150) * S), maxBacktracks: 0 },
    { maxProbes: Math.min(maxProbes, (playerSheet ? 48 : openSheet ? 32 : 600) * S), maxBacktracks: 2 * S },
    { maxProbes: lastProbes, maxBacktracks: 6 * S },
    { maxProbes: lastProbes, maxBacktracks: 6 * S, resample: 1 },
  ];
  // A turn's hidden choice number must have the same meaning on every
  // round. Limit how many we walk independently of the decoding radix.
  const searchAt = (budget) => {
    if (!openSheet) return searchLimits;
    if (playerSheet) {
      if (!budget.maxBacktracks) return { ...searchLimits, variantBudget: 12 * S, maxDieBacktracks: 0, directed: true, samplePriorities: true };
      if (budget === budgets[1]) return { ...searchLimits, variantBudget: 24 * S, maxDieBacktracks: S, redrawBudget: 20 * S, samplePriorities: true };
      return { ...searchLimits, variantBudget: 64 * S, redrawBudget: 64 * S };
    }
    if (!budget.maxBacktracks) return { ...searchLimits, variantBudget: 8 * S, maxDieBacktracks: 0, directed: true, samplePriorities: true };
    if (budget === budgets[1]) return { ...searchLimits, variantBudget: 20 * S, maxDieBacktracks: S, redrawBudget: 16 * S, samplePriorities: true };
    return { ...searchLimits, variantBudget: 48 * S, redrawBudget: 56 * S };
  };

  // What the fallback found: each line no evidence hook reads, and each stat
  // coordinate it moved to get past a failing line, kept on that Pokemon's next
  // guesses while the rest of its spread stays free to move and released once
  // later evidence overrides it or a downstream stall contradicts it.
  const gaps = new Map();
  // A stalled guess can ask the same fallback again on a later round.
  // Keep the search allowance and its limits identical on a cache hit.
  // An exact reading has a separate scaffold and is never shared here.
  const recentFallbacks = new Map();
  const gap = (mark, entry, found = false, verify = null) => gaps.set(mark, { entry, at: mark.split('|').slice(0, 2).map(Number), found, verify });
  const searched = new Map();
  // The fixes the fallback took at each failing line, by how often: one the
  // search came back to the same line after twice led nowhere, and the next
  // time the line is searched, another is looked for.
  const usedFixes = new Map();
  const failedAtKn = new Map();
  const abortedBefore = new Map();
  const failed = new Set();
  const releasedAt = new Set();
  const held = new Map();
  const heldNature = new Map();
  const emptied = kn => !kn.keys.includes(1) || FLAT.some(x => !kn.dom[x].includes(1));
  const holdsIn = (kn, coords) => {
    let at = kn;
    for (const [stat, { value }] of coords) at = restrictKnowledge(at, stat, value);
    return !emptied(at);
  };
  const heldSpread = (kn, id, base) => {
    const coords = held.get(id);
    if (!coords?.size) return null;
    let at = kn;
    const aim = { ...base };
    for (const [stat, { value }] of coords) {
      const next = restrictKnowledge(at, stat, value);
      if (!emptied(next)) {
        at = next;
        aim[stat] = value;
      }
    }
    return closestSpread(at, aim);
  };
  const hasHeldSpe = id => Boolean(held.get(id)?.has('spe'));
  let evidenceTurn = 0;
  const setWith = (set, pick) => ({ ...set, ...(set.nature ? {} : { nature: pick?.nature || 'Serious' }), evs: pick });
  const packOf = chosen => sets.map((team, s) => Teams.pack(team.map((set, i) => startingForme(formatid, setWith(set, chosen[s][i])))));
  const signature = chosen => JSON.stringify(chosen.map(team => team.map(e => (e.nature ? [...STAT_IDS.map(x => e[x]), e.nature] : STAT_IDS.map(x => e[x])))));
  const sameTeam = (a, b) => a.every((team, s) => team.every((e, i) => sameGuess(e, b[s][i])));
  const evOf = (chosen, id) => {
    const [side, slot] = id.split(':');
    return chosen[Number(side.slice(1)) - 1]?.[Number(slot)];
  };
  const ordersAllow = (chosen, list = orders.values(), maxTurn = Infinity) => {
    for (const o of list) {
      if (o.turn >= 0 && o.turn >= maxTurn) continue;
      const ef = evOf(chosen, o.fast);
      const ew = evOf(chosen, o.slow);
      if (!ef || !ew) continue;
      const tf = (ef.nature && o.tfByNature?.[canonicalNatureName(ef.nature)]) || o.tf;
      const ts = (ew.nature && o.tsByNature?.[canonicalNatureName(ew.nature)]) || o.ts;
      if (o.strict ? tf[ef.spe] <= ts[ew.spe] : tf[ef.spe] < ts[ew.spe]) return false;
    }
    return true;
  };
  const HP_AT = { '-damage': 3, '-heal': 3, '-sethp': 3, switch: 4, drag: 4, replace: 4, detailschange: 4 };
  const canonicalLine = (line) => {
    const parts = String(line ?? '').split('|');
    const at = HP_AT[parts[1]];
    if (at !== undefined && parts[at]) parts[at] = parts[at].replace(/^\d+\/\d+[a-z]?/, 'hp');
    return parts.join('|');
  };
  const markOf = d => (d ? `${d.turn}|${d.index}|${canonicalLine(d.expected)}` : null);
  // The replay through the line that opens the turn after `turn`.
  const cutAt = (turn) => {
    const at = observed.findIndex(l => typeof l === 'string' && Number(/^\|turn\|(\d+)/.exec(l)?.[1]) === turn + 1);
    return at < 0 ? observed : observed.slice(0, at + 1);
  };
  const hpTokenOf = (line, ch = channel) => {
    const parts = String(line || '').split('|');
    const at = { '-damage': 3, '-heal': 3, '-sethp': 3, switch: 4, drag: 4, replace: 4 }[parts[1]];
    if (at === undefined || !parts[at]) return null;
    const ident = parts[2] || '';
    const side = identSide(ident);
    if (!side) return null;
    const exactSide = ch === -1 || side === `p${ch}`;
    const r = hpRank(parts[at].split(' ')[0], exactSide);
    return r ? { who: `${side}:${identName(ident)}`, kind: parts[1], rank: r.rank } : null;
  };
  const scoreSimLines = (simLines, wantTurns, ch = channel) => {
    if (!simLines) return [-1, -1, 0, -1e9];
    const gotTurns = splitTurns(simLines);
    for (let k = 0; k < wantTurns.length; k++) {
      const soft = (line) => {
        const tag = String(line).split('|')[1];
        return k === 0 && SOFT_PRETURN.has(tag);
      };
      const a = battleLines(wantTurns[k]).filter(l => !soft(l));
      const b = battleLines(gotTurns[k] || []).filter(l => !soft(l));
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (a[i] === b[i]) continue;
        const w = hpTokenOf(a[i], ch);
        const g = hpTokenOf(b[i], ch);
        const sameHp = !!(w && g && w.who === g.who && w.kind === g.kind);
        return [k, i, sameHp ? 1 : 0, sameHp ? -Math.abs(g.rank - w.rank) : -1e6];
      }
    }
    return [Infinity, Infinity, 1, 0];
  };
  const betterSimScore = (x, y) => {
    for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return x[k] > y[k] ? -1 : 1;
    return 0;
  };
  const variantsUpTo = (v, maxTurn) => {
    const arr = [];
    if (!v || !(maxTurn >= 0)) return arr;
    for (const [k, val] of Object.entries(v)) {
      const idx = Number(k);
      if (idx >= 0 && idx <= maxTurn && val) arr[idx] = val;
    }
    return arr;
  };
  const prefixPins = (given, upTo, fallbackSeed = roundSeed) => {
    const out = { subs: {}, turns: {}, variants: variantsUpTo(given?.variants, upTo), seed: given?.seed || fallbackSeed };
    if (!given || !(upTo >= 0)) return out;
    for (const [i, v] of Object.entries(given.subs || {})) {
      if (given.turns?.[i] <= upTo) {
        out.subs[i] = v;
        out.turns[i] = given.turns[i];
      }
    }
    return out;
  };
  // An alternate reading can start with the spreads and dice of a
  // complete witness even for a lead that switched straight back out.
  // With only a partial witness, reuse guesses before a late switch.
  // Neither knowledge nor proofs transfer. Replay from the beginning.
  const guessBefore = (turn, result) => {
    if (!openSheet || pin || !Number.isFinite(turn)) return null;
    const witness = result?.complete ? result : null;
    if (!witness && turn < 3) return null;
    return {
      turn,
      picks: (witness?.picks ?? picks).map(team => team.map(p => ({ ...p }))),
      pins: prefixPins((witness?.built ?? built).pins, witness ? Infinity : turn - 1),
    };
  };
  const scaffoldLimit = (chosen, list, maxTurn = Infinity) => {
    let limit = maxTurn;
    for (const o of list) {
      if (!(o.turn >= 0) || o.turn >= limit) continue;
      const pf = evOf(chosen, o.fast);
      const ps = evOf(chosen, o.slow);
      if (!pf || !ps) continue;
      const tf = (pf.nature && o.tfByNature?.[canonicalNatureName(pf.nature)]) || o.tf;
      const ts = (ps.nature && o.tsByNature?.[canonicalNatureName(ps.nature)]) || o.ts;
      if (o.strict ? tf[pf.spe] <= ts[ps.spe] : tf[pf.spe] < ts[ps.spe]) limit = Math.min(limit, o.turn);
    }
    return limit;
  };
  const certifyAt = async (fromBuilt, chosen, beforeTurn, sharedCache, witness) => {
    if (!(beforeTurn >= 1) || !ordersAllow(chosen, [...orders.values()], beforeTurn)) return null;
    if (witness) {
      for (const [s, team] of sets.entries()) {
        if (known[s]) continue;
        for (const i of team.keys()) {
          if (chosen[s][i].nature !== witness[s][i].nature && /getNature/.test(String(dex.items.get(sets[s][i].item).onEat || ''))) {
            return null;
          }
        }
      }
    }
    const pinned = cloneKnowledge(blank);
    for (const [s, team] of sets.entries()) {
      if (known[s]) continue;
      for (const i of team.keys()) pinKnowledge(pinned.get(`p${s + 1}:${i}`), chosen[s][i]);
    }
    work.passes++;
    const p = await evidencePass({
      inputLog: fromBuilt.inputLog, observed: lines, channel,
      knowledge: pinned, cache: sharedCache, simCache, exact: true, beforeTurn, hidden,
    });
    if (!p.exact?.size) return null;
    for (const r of p.recs) intersectKnowledge(pinned.get(r.id), r.keys, r.flat, r.ties);
    orderSpeeds(pinned, [...orders.values(), ...(p.orders || [])]);
    for (const kn of pinned.values()) tighten(kn);
    if ([...pinned.values()].some(kn => !kn.known && emptied(kn))) return null;
    const firstUnproved = [...p.exact.entries()].find(([, v]) => v.partial || v.proved !== undefined)?.[0] ?? Infinity;
    const coupledAt = scaffoldLimit(chosen, p.scaffoldOrders || [], Math.min(beforeTurn, p.coupled ?? Infinity, firstUnproved));
    const ex = clipExactToScaffold(new Map([...p.exact].filter(([k]) => k < coupledAt)), fromBuilt);
    if (!ex?.size) return null;
    return { exact: ex, pins: handOn(fromBuilt, p.rolls, coupledAt), coupledAt };
  };
  // What to guess next, read past the lines where the round's rebuild shows
  // only another HP figure (a lenient settle, `evidencePass`): what is still
  // possible narrowed further by the hits there, never kept. Null when the
  // round stopped on anything but an HP figure, or the reading added nothing.
  // Try reading past HP first for a spectator too. A separate start still
  // guesses from the verified prefix alone if the lookahead led nowhere.
  const oneSide = sets.filter((_, s) => !known[s]).length === 1;
  const readsAhead = oneSide || partyLookahead ||
    (openSheet && start === 'default' && !wide && !widest ? !readAhead : readAhead);
  // The rebuild that wrote this recipe already produced its raw lines.
  // Never reuse them under another recipe, including a different guess.
  const passCache = b => openSheet && b?.rawLog ? new Map([['scaffold', b]]) : new Map();
  const lookahead = async (diff, prepared = null) => {
    const log = built?.ahead?.inputLog || built?.inputLog;
    if (!readsAhead || !/^\|-(damage|heal|sethp)\|/.test(String(diff?.expected || '')) || !log) return null;
    const ahead = cloneKnowledge(knowledge);
    // One pass: the guess it steers is proved on the verified turns anyway.
    const read = prepared || await settle(log, ahead, passCache(built.ahead || built), false, false, [], Infinity, 'lookahead', true, true);
    if (prepared) {
      for (const r of read.recs) intersectKnowledge(ahead.get(r.id), r.keys, r.flat, r.ties);
      orderSpeeds(ahead, [...orders.values(), ...read.orders]);
      for (const kn of ahead.values()) tighten(kn);
    }
    const unknown = [...ahead].filter(([, kn]) => !kn.known);
    if (!read.hpOnly) { count('lookaheads that read no further'); return null; }
    count('lookahead turns read past the stop', (read.reach ?? splitTurns(lines).length) - (diff.turn ?? 0));
    // A Pokemon the reading left nothing is guessed as if it had not read on:
    // the HP it stood on went wrong somewhere for it.
    for (const [id, kn] of unknown) {
      if (!emptied(kn)) continue;
      count('lookahead Pokemon left nothing');
      ahead.set(id, cloneKnowledge(new Map([[id, knowledge.get(id)]])).get(id));
    }
    if (!unknown.some(([id]) => spreadsLeft(ahead.get(id)) < spreadsLeft(knowledge.get(id)))) { count('lookaheads that narrowed nothing'); return null; }
    if (truth && unknown.some(([id]) => truth[id] && !containsSpread(ahead.get(id), truth[id]) && containsSpread(knowledge.get(id), truth[id]))) {
      count('lookaheads that ruled out a real spread');
    }
    return ahead;
  };
  // Try to cross several hits in one rebuild. A lookahead can suggest
  // both a spread and the rolls that went with it. Pin one side at a
  // time on a private copy, so the second side sees the first side's
  // damage rows. Never learn an order, a spread or an exact turn here.
  const followHint = async (read, guideGuess) => {
    if (!read.hpOnly || !guideGuess) { count('lookaheads without a usable trace'); return null; }
    const cond = cloneKnowledge(knowledge);
    const trial = picks.map(team => team.slice());
    const rules = [...orders.values(), ...read.orders, ...read.scaffoldOrders];
    const narrow = (cond, recs) => {
      for (const r of recs) intersectKnowledge(cond.get(r.id), r.keys, r.flat, r.ties);
      orderSpeeds(cond, rules);
      for (const kn of cond.values()) {
        if (kn.known) continue;
        tighten(kn);
        if (emptied(kn)) return false;
      }
      return true;
    };
    if (!narrow(cond, read.recs)) { count('lookaheads empty before choosing a side'); return null; }
    const choose = (cond, s, { reverse = false, quantile, end } = {}) => {
      const team = trial[s];
      const pinned = new Set();
      for (const i of reverse ? [...team.keys()].reverse() : team.keys()) {
        const id = `p${s + 1}:${i}`;
        // A hit on an ally can join two spreads within the side we are
        // pinning. Condition that ally's guess on the partner already
        // chosen, just as we do for the other team.
        if (read.guideGuess && read.recs.find(r => r.id === id)?.partners?.some(p => pinned.has(p))) {
          const recs = read.guideGuess(cond, false);
          if (!recs || !narrow(cond, recs)) return false;
          count('lookahead guesses conditioned on a teammate');
        }
        const kn = cond.get(id);
        const prev = picks[s][i];
        let chosen = quantile === undefined && containsSpread(kn, prev)
          ? prev : closestSpread(kn, aimFor(kn, prev, quantile));
        if (!chosen) return false;
        if (end) {
          const [stat, at] = end;
          const values = aliveOf(kn.dom[stat]);
          if (values.length < SPAN && values.length && values.at(at) !== chosen[stat]) {
            chosen = spreadAt(kn, stat, values.at(at), chosen) || chosen;
          }
        }
        team[i] = chosen;
        pinKnowledge(kn, chosen);
        pinned.add(id);
        if (orderSpeeds(cond, rules) && !narrow(cond, [])) return false;
      }
      return true;
    };
    const trySide = async (work, first, preference) => {
      if (!choose(work, first, preference)) return null;
      if (!known[1 - first]) {
        const recs = await guideGuess(work, false);
        if (!recs || !narrow(work, recs)) { count('lookaheads empty after choosing a side'); return null; }
        if (!choose(work, 1 - first, preference)) return null;
      }
      if (!ordersAllow(trial, rules)) return null;
      return guideGuess(work, true);
    };
    // Pinning the wrong side first can leave its opponent no common
    // spread across multiple hits. Reverse the conditioning before
    // going back to the full guess picker.
    const ally = oneSide && read.guideGuess && read.recs.some(r =>
      !cond.get(r.id).known && r.partners?.some(p => p !== r.id && p.startsWith(r.id.slice(0, 3))));
    const first = known[0] ? 1 : 0;
    const retry = (side, preference) => trySide(cloneKnowledge(cond), side, preference);
    let rolls = await retry(first);
    if (!rolls && ally && !overBudget()) rolls = await retry(first, { reverse: true });
    if (!rolls && !oneSide && !overBudget()) {
      rolls = await retry(1);
      if (rolls) count('lookaheads recovered by choosing the other side first');
    }
    // The forward read can leave independently plausible values whose
    // rolls do not fit one HP history. Walk the recorded rows backwards
    // before trying other points in the surviving ranges. On a run of
    // hits the same attack has to fit every roll. Try the ends of its
    // range while staying close to the original bulk. When guessing
    // both teams, try the cheaper quantiles first and condition each
    // side on the other's attack. These are all reads of stored rows.
    if (!rolls && read.guideGuess && !overBudget()) {
      const recs = read.guideGuess(cond, false);
      if (recs && narrow(cond, recs)) {
        const tryEnds = async () => {
          for (const end of [['atk', -1], ['spa', -1], ['atk', 0], ['spa', 0]]) {
            if (rolls || overBudget()) break;
            if (!oneSide) rolls = await retry(1, { end });
            if (!rolls && !overBudget()) rolls = await retry(first, { end });
          }
        };
        if (oneSide) await tryEnds();
        for (const quantile of [0.5, 0.125, 0.875]) {
          if (rolls || overBudget()) break;
          rolls = await retry(first, { quantile });
          if (!rolls && !oneSide && !overBudget()) rolls = await retry(1, { quantile });
        }
        if (!oneSide && !rolls) await tryEnds();
        count(rolls ? 'lookaheads recovered by varying the spread' : 'lookaheads still missing rolls after varying the spread');
      }
    }
    if (!rolls) { count('lookaheads without matching rolls'); return null; }
    const hints = built.ahead.hints;
    const given = prefixPins(hints, read.reach ?? Infinity);
    for (const [i, r] of rolls) {
      if (hints.turns[i] === undefined) continue;
      given.subs[i] = r;
      given.turns[i] = hints.turns[i];
    }
    return { trial, given };
  };
  const certifyPrefix = async (fromBuilt, chosen, scaffoldList, maxBeforeTurn, sharedCache = new Map(), witness = null) => {
    if (Date.now() >= deadline) { limits.add('deadline'); return { exact: null, pins: null, coupledAt: 0 }; }
    const cap = scaffoldLimit(chosen, scaffoldList, maxBeforeTurn);
    if (!(cap >= 1)) return { exact: null, pins: null, coupledAt: 0 };
    const full = await certifyAt(fromBuilt, chosen, cap, sharedCache, witness);
    if (full) return full;
    let lo = 0;
    let hi = cap - 1;
    let best = null;
    while (lo < hi && Date.now() < deadline) {
      const mid = (lo + hi + 1) >> 1;
      const got = await certifyAt(fromBuilt, chosen, mid, sharedCache, witness);
      if (got) { best = got; lo = mid; }
      else hi = mid - 1;
    }
    if (lo < hi && Date.now() >= deadline) limits.add('deadline');
    return best || { exact: null, pins: null, coupledAt: 0 };
  };

  /**
   * A guess for a line no evidence hook reads. A round that leaves every
   * guess where it was, on a rebuild that still stops, says the evidence has
   * nothing against the guess - and when the line it stops on is one no hook
   * reads, nothing ever will. A round whose evidence removed nothing, and a
   * line that stops a second rebuild after the guess moved, say the same: the
   * guess moved for no reason the line gave.
   *
   * A turn the guess itself reproduces - with the dice before it handed on,
   * or under a bigger search - is the dice's to settle: the guess stays, and
   * the next round searches the way the rebuild that reproduced the turn did.
   * So is a line the guess gets past once the dice before it are searched
   * again, which is asked of the guess before any spread found is taken.
   * Otherwise the failing turn is rebuilt on its own, through its last line,
   * with one stat of one inferred Pokemon the turn names moved at a time to
   * values its surviving spreads still allow: each stat's ends, Speed's first
   * when the line is an order, and halving between them where one end stops
   * the rebuild before the line and the other leaves it as it was; then every
   * stat's middle. When none gets past the line, the stats that change what
   * the turn prints are searched over every surviving value, and then in
   * pairs. The first spread that gets past the line is the next guess, and
   * the evidence reads on from there. Every spread is built inside what
   * survives, with the 66-point budget and the HP, Defence and Special Defence
   * keys that survive together, and nothing is removed from what survives:
   * this only picks a witness.
   *
   * When no surviving value gets past the line, the values just past each
   * moved or narrowed range are tried too. One that reproduces every turn the
   * evidence has read is a spread the evidence removed wrongly, and says so.
   * A line searched without getting past it is not searched again, nor under
   * another reading of the same replay; one it got past is searched once more,
   * should a later guess lose it.
   *
   * A line the fallback got past is only one no hook reads when the guess it
   * moved from cannot get past it either under the full search, nor the guess
   * the evidence chose along the exact HP path it proved for it: where one
   * can, a hook read the line, and the fallback only found dice a smaller
   * search missed.
   *
   * @param seen   the Pokemon the evidence has seen
   * @param start  the guess to move from: the one the scaffold was built with,
   *               each Pokemon's taken from `next` where it no longer survives
   * @param proven the guesses the evidence chose, with the exact turns and the
   *               dice it proved for them, or null
   * @returns `{ picks, pins, held, level }` - guesses that reproduce the
   *          failing line (or settle its order for another HP guess),
   *          the dice that rebuilt it, the spreads of the
   *          Pokemon whose guess it moved and the dice budget the rebuild
   *          needed - or null, when the turn is the dice search's or nothing
   *          gets past the line.
   */
  const fallback = async (seen, start0, proven, cutoffSpeeds = []) => {
    let diff = built.report.diffs[0];
    const t = diff?.turn;
    const mark = markOf(diff);
    const sampleMark = `${roundSample}|${mark}`;
    let start = start0;
    if (!diff || !(t >= 0) || !(diff.index >= 0) || (searched.get(sampleMark) || 0) >= 2
      || spend.fruitless.has(mark) || spend.fruitless.has(sampleMark)) return null;
    // Where the replay goes on to the next action and the rebuild printed a
    // line inside the last one - a secondary effect a die could as well have
    // left out - the rebuild's next action is the line it disagrees with when
    // that is another Pokemon's: the two dice outcomes got equally far, and
    // the one the rebuild kept hides an order. So the search reads that order.
    {
      const opens = l => ['move', 'cant', 'switch', 'drag'].includes(String(l || '').split('|')[1]);
      const actor = l => (/^p[1-4][a-d]?: /.test(String(l || '').split('|')[2] || '') ? String(l).split('|')[2] : null);
      if (opens(diff.expected) && !ACTION_START.has(String(diff.actual || '').split('|')[1]) && built.inputLog) {
        const replayed = await replayWith(built.inputLog, packOf(start0), t, channel);
        const from = (replayed || []).indexOf(`|turn|${t}`);
        const turnLines = from < 0 ? [] : replayed.slice(from + 1);
        const at = turnLines.indexOf(diff.actual);
        const next = at < 0 ? null : turnLines.slice(at + 1).find(l => ACTION_START.has(String(l).split('|')[1]));
        if (next && opens(next) && actor(next) && actor(next) !== actor(diff.expected)) {
          count('fallbacks reading the next action past an extra effect line');
          diff = { ...diff, actual: next };
        }
      }
    }
    if (abortedBefore.get(mark) === `${signature(start)}|${roundSample}|${Math.max(1, level)}`) return null;
    const budgetCut = (...runs) => runs.some(b => b && (b.report.hidden || []).includes(t)
      && b.report.limits.some(l => l === 'probes' || l === 'variants'));
    const permanentNone = () => { searched.set(sampleMark, 2); spend.fruitless.add(mark); return null; };
    const earlyAbort = () => { abortedBefore.set(mark, `${signature(start)}|${roundSample}|${Math.max(1, level)}`); return null; };
    if (spend.rebuilds <= 0) { limits.add('fallbackTotal'); return null; }
    // A line before the first turn - the order the leads' abilities came in -
    // is rebuilt through turn 1: a rebuild needs a whole turn.
    const throughTurn = Math.max(t, 1);
    const through = cutAt(throughTurn);
    const exactBefore = (chosen) => {
      if (!proven?.exact || !sameTeam(chosen, proven.picks)) return null;
      const m = new Map([...proven.exact].filter(([k, v]) => k < t && !v.partial && v.proved === undefined));
      return m.size ? m : null;
    };
    let handed = prefixPins(proven && sameTeam(start, proven.picks) ? proven.pins : handOn(built, null), t - 1);
    const began = Date.now();
    let spent = 0;
    const rebuild = async (chosen, budget, { upToTurn = throughTurn, given = handed, exact: ex = null, resample: rs = 0 } = {}) => {
      spent++;
      spend.rebuilds--;
      const request = {
        packedTeams: packOf(chosen), throughTurn: upToTurn, forced: built.forced,
        preferredChoice: preferredChoice(built),
        seed: roundSeed, pins: given, sampleSeed: roundSample + rs,
        maxProbes: budget.maxProbes, maxBacktracks: budget.maxBacktracks, ...searchAt(budget),
      };
      const key = openSheet && !ex && !given?.proof && !overBudget() ? JSON.stringify(request) : null;
      let out = key && recentFallbacks.get(key);
      if (out) count('duplicate fallback rebuilds reused');
      else {
        out = await reconstruct({ formatid, playerNames, observed, channel, exact: ex, threads, deadline, ...request });
        if (key && !out.cost.limits.includes('deadline')) {
          if (recentFallbacks.size >= 48) recentFallbacks.delete(recentFallbacks.keys().next().value);
          recentFallbacks.set(key, out);
        }
      }
      return counted(out, true, ex);
    };
    const maxNonResample = budgets.findLastIndex(b => !b.resample);
    const levelOf = bgt => (bgt === budgets[0] ? 0 : bgt.maxBacktracks <= budgets[1].maxBacktracks ? 1 : maxNonResample);
    // Asked only where there is more to try, so a no names the limit that
    // stopped the search.
    const affordable = () => {
      const out = spent >= FALLBACK_REBUILDS * S * W ? 'fallbackRebuilds' : spend.rebuilds <= 0 ? 'fallbackTotal'
        : Date.now() >= deadline ? 'deadline' : null;
      if (out) limits.add(out);
      return !out;
    };
    const reach = b => (b.report.complete ? [Infinity, Infinity] : [b.report.diffs[0]?.turn ?? -1, b.report.diffs[0]?.index ?? -1]);
    const further = (a, b) => (a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1]);
    const outcome = b => JSON.stringify([...reach(b), b.report.diffs[0]?.actual ?? null]);
    const clock = () => `${((Date.now() - began) / 1000).toFixed(1)}s`;
    // A guess the next round keeps, with the dice and the budget of the
    // rebuild that reproduced the turn: the search is the same, so it reaches
    // the same dice - and the same choices a replay leaves invisible, which
    // no die records.
    const stays = (given, lvl, b = null) => ({ picks: start, pins: given, held: new Map(), level: lvl, built: b });

    // The inferred Pokemon the turn names: in the line itself, then in the
    // action the line belongs to, then anywhere in the turn.
    const unknown = [];
    for (const [s, team] of sets.entries()) {
      if (known[s]) continue;
      for (const [i, set] of team.entries()) unknown.push({ s, i, id: `p${s + 1}:${i}`, name: set.name || set.species });
    }
    const namedIn = (text) => {
      const out = new Set();
      for (const part of String(text || '').split('|')) {
        const m = /^(?:\[\w+\]\s*)?(p[1-4])[a-d]?: (.+)$/.exec(part.trim());
        if (!m) continue;
        for (const u of unknown) if (`p${u.s + 1}` === m[1] && u.name === m[2]) out.add(u.id);
      }
      return out;
    };
    const turns = splitTurns(lines);
    const segment = turns[t] || [];
    const place = locate(segment, diff);
    const names = list => new Set(list.flatMap(l => [...namedIn(l)]));
    // A switch is the action of the Pokemon it takes out. Follow swaps
    // and earlier replacements up to this sequence of switches so the
    // fallback tries the two participants in the simulator's sort.
    const cut = place.at >= 0 ? place.at : Math.max(0, segment.indexOf(place.action?.[0]));
    const switchOrder = openSheet && [diff.expected, diff.actual].every(l => l?.startsWith('|switch|'));
    const stood = new Map();
    const beforeSwitch = turns.slice(0, t).flat();
    if (switchOrder) beforeSwitch.push(...segment.slice(0, cut));
    for (const l of beforeSwitch) {
      const [, kind, ident, to] = String(l).split('|');
      if (['switch', 'drag', 'replace'].includes(kind) && /^p[1-4][a-d]: /.test(ident || '')) stood.set(ident.slice(0, 3), `|switch|${ident}`);
      if (switchOrder && kind === 'swap' && /^p[1-4][a-d]: /.test(ident) && /^[0-3]$/.test(to)) {
        const from = ident.slice(0, 3);
        const other = ident.slice(0, 2) + 'abcd'[to];
        const a = stood.get(from);
        stood.set(from, stood.get(other));
        stood.set(other, a);
      }
    }
    const outgoing = line => stood.get(String(line || '').split('|')[2]?.slice(0, 3));
    const leaving = [diff.expected, diff.actual].filter(l => ['switch', 'drag'].includes(String(l || '').split('|')[1]))
      .map(outgoing);
    // A `|cant|` line (a flinch, a status) can owe both its condition and the
    // bracket its unseen move ran in to an earlier move of the turn, which the
    // line itself does not name: a Fake Out before `|cant|...|flinch`.
    const inflicted = [];
    const earlier = [];
    {
      const m = /^\|cant\|(p[1-4])[a-d]?: ([^|]+)\|/.exec(String(diff.expected || ''));
      if (m) {
        const [, vSide, vName] = m;
        const prior = segment.slice(0, cut);
        const hitsVictim = (line, skipActor) => String(line || '').split('|').slice(skipActor ? 3 : 2).some((part) => {
          const hit = /^(?:\[\w+\]\s*)?(p[1-4])[a-d]?: (.+)$/.exec(part.trim());
          return hit && hit[1] === vSide && hit[2] === vName;
        });
        for (let i = 0; i < prior.length; i++) {
          const parts = String(prior[i]).split('|');
          if (parts[1] !== 'move' || !/^p[1-4][a-d]?: /.test(parts[2] || '')) continue;
          let j = i + 1;
          while (j < prior.length && !ACTION_START.has(String(prior[j]).split('|')[1])) j++;
          const touched = hitsVictim(prior[i], true) || prior.slice(i + 1, j).some(l => hitsVictim(l, false));
          (touched ? inflicted : earlier).push(`|move|${parts[2]}`);
        }
      }
    }
    // A condition the action ends was started by someone the turn need not
    // name: the Substitute a Giga Drain breaks is a quarter of the HP of the
    // Orthworm whose Shed Tail made it a turn before. So the Pokemon named where
    // it started, and the one whose move started it, come next.
    const started = [];
    {
      const before = [...turns.slice(0, t).flat(), ...segment.slice(0, cut)];
      const effect = x => String(x || '').replace(/^move: /, '');
      const pair = { '-end': '-start', '-sideend': '-sidestart', '-fieldend': '-fieldstart' };
      for (const l of place.action || []) {
        const [, k, where, what] = String(l).split('|');
        if (!pair[k]) continue;
        const field = k === '-fieldend';
        for (let i = before.length - 1; i >= 0; i--) {
          const [, k2, where2, what2] = String(before[i]).split('|');
          if (k2 !== pair[k]) continue;
          if (field ? effect(where2) !== effect(where) : (String(where2).slice(0, 3) !== String(where).slice(0, 3) || effect(what2) !== effect(what))) continue;
          started.push(before[i]);
          for (let j = i - 1; j >= 0; j--) if (String(before[j]).startsWith('|move|')) { started.push(before[j]); break; }
          break;
        }
      }
    }
    // Then the Pokemon whose Stat Points moved a stat or HP of one of those -
    // a Guard Split's partner, the one a Transform copied, the target a recoil
    // or drain came off - which the turn need not name: it can have fainted.
    // And any earlier attacker whose damage set the HP a lethal recoil or pinch
    // threshold on the failing action reads.
    const near = [names([diff.expected, diff.actual, ...leaving]), names([...place.action, ...inflicted])];
    const lender = new Set([...near[0], ...near[1]].flatMap(id => lent.get(id) || []));
    const hurtTargets = new Set([...near[0], ...near[1]]);
    const priorAttackers = new Set();
    if (hurtTargets.size) {
      let mover = null;
      const actionEnd = place.action?.length ? Math.max(0, cut) + place.action.length : segment.length;
      for (const l of [...turns.slice(0, t).flat(), ...segment.slice(0, Math.max(0, actionEnd))]) {
        const tag = String(l).split('|')[1];
        if (tag === 'move') mover = namedIn(String(l).split('|').slice(0, 3).join('|'));
        else if (ACTION_START.has(tag)) mover = null;
        else if (tag === '-damage' && mover) {
          const hit = namedIn(String(l).split('|').slice(0, 3).join('|'));
          if ([...hit].some(id => hurtTargets.has(id))) for (const id of mover) priorAttackers.add(id);
        }
      }
    }
    const tiers = [...near, lender, names(earlier), names(started), priorAttackers, names([...segment, ...stood.values()])];
    const rank = u => tiers.findIndex(tier => tier.has(u.id));
    const cast = unknown.filter(u => rank(u) >= 0 && (seen.has(u.id) || rank(u) === 0)).sort((a, b) => rank(a) - rank(b));
    const castKnSig = cast.filter(u => rank(u) <= 5).map((u) => {
      const kn = knowledge.get(u.id);
      return `${u.id}:${maskKeys(kn.keys).length}.${FLAT.map(s => aliveOf(kn.dom[s]).length).join('.')}`;
    }).join(',');
    if (failedAtKn.get(sampleMark) === castKnSig) return null;

    const what = place.what;
    const named = list => [...new Set(list.map(d => d.name))].map(n => `${n}'s ${[...new Set(list.filter(d => d.name === n).map(d => d.stat))].join(' and ')}`).join(', ');
    const whoIn = (text, list) => [...new Map(list.map(d => [d.id, d])).values()]
      .map(d => ({ id: d.id, at: text.lastIndexOf(d.name) })).filter(w => w.at >= 0);
    if (!cast.length) {
      gap(mark, { turn: t, what, reason: 'no evidence hook reads this line, and no inferred Pokemon the turn names could move it' });
      onProgress(`  fallback on turn ${t}: ${diff.expected} - no inferred Pokemon the turn names`);
      return permanentNone();
    }
    // A battle the replay ends before anything happens in the turn ended
    // outside it - a forfeit, the timer - which no Stat Point decides.
    if (diff.index === 0 && ['win', 'tie'].includes(String(diff.expected).split('|')[1])) {
      gap(mark, { turn: t, what, reason: 'the replay ends the battle before anything happens in the turn, which no Stat Point decides' });
      onProgress(`  fallback on turn ${t}: ${diff.expected} - the battle ended outside the turn`);
      return permanentNone();
    }

    // Each rebuild gets the smallest budget that brings the guess itself to
    // the failing line, without backtracking unless nothing smaller reaches it:
    // the dice of the turns before are handed on, and only the choices a replay
    // leaves invisible are searched there again.
    const target = [t, diff.index];
    let budget = budgets[0];
    let base = await rebuild(start, budget);
    if (!base.report.complete && further(target, reach(base))) {
      budget = { maxProbes: budgets[1].maxProbes, maxBacktracks: 0 };
      const retried = await rebuild(start, budget, { exact: reach(base)[0] < t ? exactBefore(start) : null });
      if (retried.report.complete || further(reach(retried), reach(base))) {
        base = retried;
        if (reach(base)[0] >= t) handed = prefixPins(base.pins, t - 1);
      }
    }
    if (base.report.complete || further(reach(base), target)) {
      const upTo = base.report.complete ? Math.max(t, 1) : t - 1;
      return stays(prefixPins(base.pins, upTo), levelOf(budget), base);
    }
    let activeDiceBudget = reach(base)[0] < t ? budgets[Math.max(1, level)] : budgets[1];
    let dice = await rebuild(start, activeDiceBudget, { exact: reach(base)[0] < t ? exactBefore(start) : null });
    if (!dice.report.complete && reach(base)[0] < t && reach(dice)[0] < t && proven && !sameTeam(start, proven.picks) && affordable()) {
      start = proven.picks;
      handed = prefixPins(proven.pins, t - 1);
      budget = budgets[0];
      base = await rebuild(start, budget, { exact: exactBefore(start) });
      if (reach(base)[0] >= t) handed = prefixPins(base.pins, t - 1);
      if (base.report.complete || further(reach(base), target)) {
        const upTo = base.report.complete ? Math.max(t, 1) : t - 1;
        return stays(prefixPins(base.pins, upTo), 0, base);
      }
      activeDiceBudget = reach(base)[0] < t ? budgets[Math.max(1, level)] : budgets[1];
      dice = await rebuild(start, activeDiceBudget, { exact: reach(base)[0] < t ? exactBefore(start) : null });
    }
    const dicePast = dice.report.complete || (further(reach(dice), reach(base)) && further(reach(dice), target));
    const guessed = cast.map(u => `${u.name} ${STAT_IDS.map(x => start[u.s][u.i][x]).join('/')}`).join(', ');
    onProgress(`  fallback on turn ${t}: ${diff.expected} - the guess alone (${guessed}) ${dice.report.complete ? 'reproduces it under a bigger search'
      : dicePast ? `gets past the line, stopping at ${reach(dice).join('.')}, under a bigger search` : 'does not'}, ${clock()}`);
    if (dicePast) {
      const upTo = dice.report.complete ? Math.max(t, 1) : t - 1;
      return stays(prefixPins(dice.pins, upTo), levelOf(activeDiceBudget), dice);
    }
    // The round's new guess, where its own proof plays this turn as the replay
    // has it and the old guess stops on it: one rebuild of it, with the dice
    // the proof hands on through the turn, before a stat is moved.
    if (reach(base)[0] >= t && proven?.exact?.has(t) && !sameTeam(start, proven.picks) && affordable()) {
      const tried = await rebuild(proven.picks, budgets[0], { given: prefixPins(proven.pins, t), exact: exactBefore(proven.picks) });
      const past = tried.report.complete || further(reach(tried), target);
      count(past ? 'fallbacks a proved new guess got past' : 'fallbacks a proved new guess did not get past');
      onProgress(`  fallback on turn ${t}: the new guess its proof plays through the turn ${past ? 'gets past the line' : `stops at ${reach(tried).join('.')}`}, ${clock()}`);
      if (past) {
        start = proven.picks;
        const upTo = tried.report.complete ? Math.max(t, 1) : t - 1;
        return stays(prefixPins(tried.pins, upTo), 0, tried);
      }
    }
    if (further(target, reach(base)) && !further(target, reach(dice))) {
      base = dice;
      budget = dice.report.backtracks > budgets[1].maxBacktracks ? activeDiceBudget : budgets[1];
      handed = prefixPins(dice.pins, t - 1);
    }
    if (reach(base)[0] < t) {
      const bestPre = further(reach(dice), reach(base)) ? dice : base;
      const at = bestPre.report.diffs[0];
      onProgress(`  fallback on turn ${t}: the guess stops before the turn, at ${reach(bestPre).join('.')}: wanted ${at?.expected}, got ${at?.actual}, ${clock()}`);
      return earlyAbort();
    }

    // A choosable single-target move that already ran from the right Pokemon,
    // naming another active slot with no competing redirection to sort by
    // Speed, is a choice of target and not a Stat Point.
    {
      const exp = String(diff.expected || '').split('|');
      const act = String(diff.actual || '').split('|');
      const move = exp[1] === 'move' && act[1] === 'move' && exp[2] === act[2] && exp[3] && exp[3] === act[3]
        && /^p[1-4][a-d]: /.test(exp[2] || '') && /^p[1-4][a-d]: /.test(exp[4] || '') && /^p[1-4][a-d]: /.test(act[4] || '')
        && exp[4] !== act[4] && exp.slice(5).join('|') === act.slice(5).join('|') ? dex.moves.get(exp[3]) : null;
      const sameStop = b => reach(b)[0] === t && reach(b)[1] === diff.index && b.report.diffs[0]?.actual === diff.actual;
      const redirectAbility = ability => {
        const a = dex.abilities.get(ability);
        return !!(a.onAnyRedirectTarget || a.onFoeRedirectTarget || a.onRedirectTarget);
      };
      const redirectors = () => {
        let abilityCount = 0;
        for (const team of sets) {
          for (const set of team) {
            const mega = Object.values(dex.items.get(set.item).megaStone || {})[0];
            const has = redirectAbility(set.ability) || (mega && Object.values(dex.species.get(mega).abilities).some(redirectAbility));
            if (has) abilityCount++;
          }
        }
        const upto = place.at >= 0 ? place.at : (place.action?.[0] ? segment.indexOf(place.action[0]) : segment.length);
        const prior = [...turns.slice(0, t).flat(), ...segment.slice(0, Math.max(0, upto))];
        let count = abilityCount;
        if (abilityCount >= 1 && prior.some(l => /^\|-(transform|ability)\|/.test(String(l)))) count++;
        for (const l of segment.slice(0, Math.max(0, upto))) {
          const [, k, , eff] = String(l).split('|');
          if (k === '-singleturn' && /^move: /.test(eff || '')) {
            const c = dex.moves.get(eff.slice(6)).condition;
            if (c?.onFoeRedirectTarget || c?.onRedirectTarget || c?.onAnyRedirectTarget) count++;
          }
        }
        return count;
      };
      if (move && CHOOSABLE_TARGETS.has(move.target) && !move.smartTarget
        && sameStop(base) && sameStop(dice) && redirectors() < 2) {
        gap(mark, { turn: t, what, reason: 'a single-target move aimed at another slot, which no Stat Point decides' });
        onProgress(`  fallback on turn ${t}: ${diff.expected} - a single-target move aimed at another slot, ${clock()}`);
        return permanentNone();
      }
    }
    const prevSearches = searched.get(sampleMark) || 0;
    searched.set(sampleMark, prevSearches + 1);

    // A line the rebuild printed for another Pokemon at the same step - another
    // action at an action start, or another Pokemon's simultaneous effect
    // between them - is an order, and an order is Speed's first, unless an
    // unseen choice put two moves of different priority brackets against each
    // other. A secondary or sub-event on a target before the next action, or a
    // flinch or paralysis on the same Pokemon's own turn to move, is not.
    const kind = l => String(l || '').split('|')[1];
    const who = l => (/^p[1-4][a-d]?: /.test(String(l || '').split('|')[2] || '') ? String(l || '').split('|')[2] : null);
    const opensAction = l => ACTION_START.has(kind(l))
      || /^\|-activate\|[^|]+\|confusion$|^\|-curestatus\|[^|]+\|(slp|frz)\|\[msg\]$|^\|detailschange\|/.test(String(l || ''));
    const isOrder = (a, b) => Boolean(who(a) && who(b) && who(a) !== who(b) && opensAction(a) === opensAction(b));
    const priorityShifter = sets.some(team => team.some((set) => {
      if (dex.abilities.get(set.ability).onModifyPriority) return true;
      const megaStone = dex.items.get(set.item).megaStone;
      const megaSpecies = megaStone && Object.values(megaStone)[0];
      return !!(megaSpecies && Object.values(dex.species.get(megaSpecies).abilities || {}).some(a => dex.abilities.get(a).onModifyPriority));
    }));
    const crossPriority = (() => {
      if (!((built.report.hidden || []).includes(t) || (base.report.hidden || []).includes(t))
        || kind(diff.actual) !== 'move' || kind(diff.expected) !== 'move') return false;
      const ma = dex.moves.get(String(diff.actual).split('|')[3]);
      const me = dex.moves.get(String(diff.expected).split('|')[3]);
      return ma.exists && me.exists && ma.priority !== me.priority && !ma.onModifyPriority && !me.onModifyPriority && !priorityShifter;
    })();
    // The simulator can announce a move before it prints the move line.
    // Such an announcement against another actor's move is worth trying
    // as an order discrepancy too. This only ranks guesses in the fallback.
    const following = openSheet && !opensAction(diff.expected) && opensAction(diff.actual)
      ? battleLines(segment)[diff.index + 1] : null;
    const announcesAction = !!following && kind(following) === 'move' && who(following) === who(diff.expected)
      && isOrder(diff.actual, following);
    const order = !crossPriority && (isOrder(diff.actual, diff.expected) || announcesAction);
    const hpDiff = ['-damage', '-heal', '-sethp'].includes(kind(diff.expected));
    const statOrder = !order && !hpDiff ? ['spe', 'hp', 'def', 'spd', 'atk', 'spa'] : STAT_IDS;
    const hasCategory = (u, cat) => (sets[u.s][u.i].moves || []).some(m => dex.moves.get(m).category === cat);
    const deadOff = d => d.alive?.length === SPAN && (
      (d.stat === 'atk' && !hasCategory(d, 'Physical'))
      || (d.stat === 'spa' && !hasCategory(d, 'Special'))
    );
    const dims = [];
    for (const u of cast) {
      const kn = knowledge.get(u.id);
      const values = valuesOfKnowledge(kn).values;
      for (const stat of statOrder) {
        dims.push({
          ...u, stat, alive: aliveOf(values[stat]), now: start[u.s][u.i][stat],
          sides: new Map(), gaps: new Map(), best: null, moved: false, passed: false,
        });
      }
    }
    dims.sort((a, b) => (order ? (a.stat !== 'spe') - (b.stat !== 'spe') : 0) || deadOff(a) - deadOff(b));
    const spots = (d) => {
      const n = d.alive.length;
      return n ? [...new Set([d.alive[0], d.alive[n - 1], d.alive[(n - 1) >> 1], d.alive[n >> 2], d.alive[(3 * n) >> 2]])] : [];
    };

    // Each Pokemon's changes made inside what `from` leaves it, the rest of its
    // spread as near its guess as that allows.
    const build = (changes, from) => {
      const out = start.map(team => team.map(e => ({ ...e })));
      const by = new Map();
      for (const c of changes) by.set(c.id, [...(by.get(c.id) || []), c]);
      for (const [id, list] of by) {
        const { s, i } = list[0];
        let kn = from.get(id);
        const wantNat = list.find(c => c.nature)?.nature;
        if (wantNat && kn.natures) {
          const sub = kn.natures.get(canonicalNatureName(wantNat));
          if (!sub) return null;
          kn = sub;
        }
        const aim = { ...start[s][i], ...(wantNat ? { nature: wantNat } : {}) };
        for (const c of list) {
          kn = restrictKnowledge(kn, c.stat, c.value);
          aim[c.stat] = c.value;
        }
        if (from === knowledge && held.get(id)?.size) {
          for (const [stat, { value }] of held.get(id)) {
            if (list.some(c => c.stat === stat)) continue;
            const kept = restrictKnowledge(kn, stat, value);
            if (!emptied(kept)) {
              kn = kept;
              aim[stat] = value;
            }
          }
        }
        const ok = sp => sp && list.every(c => sp[c.stat] === c.value);
        const keepStats = (baseKn, stats) => stats.reduce((cur, st) => restrictKnowledge(cur, st, start[s][i][st]), baseKn);
        let spread = null;
        if (!list.some(c => c.stat === 'spe')) {
          const withSpe = restrictKnowledge(kn, 'spe', start[s][i].spe);
          if (list.every(c => FLAT.includes(c.stat))) {
            spread = closestSpread(keepStats(withSpe, ['hp', 'def', 'spd']), aim);
            if (!ok(spread)) spread = closestSpread(restrictKnowledge(withSpe, 'hp', start[s][i].hp), aim);
          }
          if (!ok(spread)) spread = closestSpread(withSpe, aim);
        } else if (order && list.every(c => c.stat === 'spe')) {
          spread = closestSpread(keepStats(kn, ['hp', 'def', 'spd']), aim);
          if (!ok(spread)) spread = closestSpread(restrictKnowledge(kn, 'hp', start[s][i].hp), aim);
        } else if (list.every(c => FLAT.includes(c.stat))) {
          spread = closestSpread(keepStats(kn, ['hp', 'def', 'spd']), aim);
          if (!ok(spread)) spread = closestSpread(restrictKnowledge(kn, 'hp', start[s][i].hp), aim);
        }
        if (!ok(spread)) spread = closestSpread(kn, aim);
        if (!ok(spread)) return null;
        out[s][i] = wantNat && !spread.nature ? { ...spread, nature: canonicalNatureName(wantNat) } : spread;
      }
      return out;
    };
    const nearNames = new Set([...near[0], ...near[1]].map((id) => {
      const u = unknown.find(x => x.id === id);
      return u ? `p${u.s + 1}:${u.name}` : null;
    }).filter(Boolean));
    const sameHanded = sameTeam(start, picks) && budget === budgets[0]
      && Object.entries(handed.subs).every(([k, v]) => built.pins.subs[k] === v)
      && Object.keys(built.pins.subs).every(k => !(built.pins.turns[k] < t) || handed.subs[k] === built.pins.subs[k]);
    const scaffoldLog = (sameHanded ? built.inputLog : base.inputLog) || built.inputLog;
    const plain = await replayWith(scaffoldLog, packOf(start), t, channel, nearNames);
    const plainJson = plain ? JSON.stringify(plain) : null;
    const actorOf = l => [...namedIn(`|x|${(/^p[1-4][a-d]?: /.test(String(l || '').split('|')[2] || '') ? String(l).split('|')[2] : '')}`)][0];
    const hiddenOnTurn = (built.report.hidden || []).includes(t) || (base.report.hidden || []).includes(t);
    const disputed = hiddenOnTurn ? new Set([actorOf(diff.expected), actorOf(diff.actual)].filter(Boolean)) : new Set();
    const survival = SURVIVAL.test(diff.actual) || SURVIVAL.test(diff.expected);
    const clamped = survival || [diff.expected, diff.actual].some(l => /^\|(-enditem|-ability|-activate)\|/.test(String(l || '')) || /\b0 fnt\b/.test(String(l || '')));
    const needsRebuild = (changes, chosen) => {
      const speMoved = chosen.some((team, s) => team.some((e, i) => e.spe !== start[s][i].spe || e.nature !== start[s][i].nature));
      return (hiddenOnTurn && speMoved)
        || changes.some(c => disputed.has(c.id) || (survival && rank(c) <= 2))
        || (clamped && changes.some(c => rank(c) >= 0 && rank(c) <= 1 && c.stat !== 'spe' && !deadOff(c)));
    };
    const hasHanded = () => Object.keys(handed.subs).length > 0 || handed.variants.some(Boolean);
    const retryBudget = () => (budget.maxBacktracks > budgets[1].maxBacktracks ? budget : budgets[1]);
    const done = new Map([[signature(start), null]]);
    const probe = async (changes, from = knowledge, { reuse = false, tie = false } = {}) => {
      const chosen = build(changes, from);
      const sig = chosen && signature(chosen);
      if (!chosen) return null;
      if (done.has(sig)) {
        const cached = done.get(sig);
        if (!tie || (cached && cached.level >= 1)) {
          return (reuse || tie) ? (cached ? { ...cached, cached: true } : null) : null;
        }
      }
      done.set(sig, null);
      const useBudget = tie ? retryBudget() : budget;
      const mustRebuild = tie || needsRebuild(changes, chosen);
      let same = false;
      if (plain && !mustRebuild) {
        const cur = JSON.stringify(await replayWith(scaffoldLog, packOf(chosen), t, channel, nearNames));
        if (cur === plainJson) {
          same = true;
        } else if (from === knowledge && changes.length === 1) {
          const [c] = changes;
          const speMoved = chosen.some((team, s) => team.some((e, i) => e.spe !== start[s][i].spe || e.nature !== start[s][i].nature));
          const hiddenBefore = speMoved && ((built.report.hidden || []).some(h => h <= t) || (base.report.hidden || []).some(h => h <= t));
          if (!hiddenBefore && chosen[c.s][c.i].nature === start[c.s][c.i].nature && STAT_IDS.some(k => k !== c.stat && chosen[c.s][c.i][k] !== start[c.s][c.i][k])) {
            const without = chosen.map(team => team.map(e => ({ ...e })));
            without[c.s][c.i] = { ...chosen[c.s][c.i], [c.stat]: start[c.s][c.i][c.stat] };
            const fullChosen = await replayWith(scaffoldLog, packOf(chosen), t, -1);
            const fullWithout = fullChosen && await replayWith(scaffoldLog, packOf(without), t, -1);
            if (fullChosen && fullWithout && JSON.stringify(fullChosen) === JSON.stringify(fullWithout)) same = true;
          }
        }
      }
      let b = same ? null : await rebuild(chosen, useBudget);
      let fresh = false;
      if (b && !b.report.complete && (reach(b)[0] < t || tie) && hasHanded() && affordable()) {
        const again = await rebuild(chosen, retryBudget(), { given: null });
        if (further(reach(again), reach(b))) [b, fresh] = [again, true];
      }
      const stop = b && b.report.diffs[0];
      onProgress(`  fallback on turn ${t}: ${changes.map(c => `${c.name} ${c.stat} ${c.value}`).join(', ')} - ${same ? 'plays out the same'
        : b.report.complete ? 'reproduces it' : `stops at ${reach(b).join('.')}: wanted ${stop?.expected}, got ${stop?.actual}`}${fresh ? ' with the dice before it searched again' : ''}, ${clock()}`);
      const res = {
        chosen, b, same, fresh, resampled: false, changes,
        level: fresh ? levelOf(retryBudget()) : levelOf(useBudget),
      };
      done.set(sig, res);
      return res;
    };

    const baseReach = reach(base);
    const goalReach = further(baseReach, target) ? baseReach : target;
    const baseOutcome = outcome(base);
    const wantHp = hpTokenOf(diff.expected);
    const gapAtLine = (b) => {
      if (!wantHp || !b || b.report.complete) return null;
      const r = reach(b);
      if (r[0] !== baseReach[0] || r[1] !== baseReach[1]) return null;
      const gotHp = hpTokenOf(b.report.diffs[0]?.actual);
      if (!gotHp || gotHp.who !== wantHp.who || gotHp.kind !== wantHp.kind) return null;
      return gotHp.rank - wantHp.rank;
    };
    const baseGap = gapAtLine(base);
    const baseSide = baseGap === null || baseGap === 0 ? 'same' : baseGap < 0 ? 'low' : 'high';
    const closer = (b1, b2) => {
      const [r1, r2] = [reach(b1), reach(b2)];
      if (r1[0] !== r2[0] || r1[1] !== r2[1]) return further(r1, r2);
      const [g1, g2] = [gapAtLine(b1), gapAtLine(b2)];
      return g1 !== null && (g2 === null || Math.abs(g1) < Math.abs(g2));
    };
    let found = null;
    let ahead = null;
    const beam = [];
    const addBeam = (changes, got) => {
      const g = gapAtLine(got.b);
      if (g === null || (baseGap !== null && Math.abs(g) >= Math.abs(baseGap))) return false;
      const abs = Math.abs(g);
      const hadBest = beam[0]?.abs ?? Infinity;
      beam.push({ changes, chosen: got.chosen, b: got.b, abs });
      beam.sort((x, y) => x.abs - y.abs);
      if (beam.length > 3) beam.length = 3;
      return abs < hadBest;
    };
    const fixSig = changes => changes.map(c => `${c.id}.${c.stat}=${c.value}${c.nature ? `/${c.nature}` : ''}`).sort().join(',');
    const used = usedFixes.get(mark) || new Map();
    const spentFix = changes => (used.get(fixSig(changes)) || 0) >= 2;
    const judge = (changes, got, d = null) => {
      const r = reach(got.b);
      const pastLine = further(r, goalReach);
      const changed = outcome(got.b) !== baseOutcome;
      if (d) {
        const { value } = changes[0];
        if (r[0] >= t && changed) d.moved = true;
        if (pastLine) d.passed = true;
        if (changed && !further(baseReach, r) && (!d.best || closer(got.b, d.best.b))) d.best = { value, b: got.b };
        const g = gapAtLine(got.b);
        if (g !== null) d.gaps.set(value, g);
      }
      if (got.b.report.complete && !spentFix(changes)) found = { got, by: changes };
      else if (got.b.report.complete) count('fallback fixes passed over, taken twice at this line already');
      else if (pastLine && (!ahead || further(r, reach(ahead.got.b)))) ahead = { got, by: changes };
      else if (r[0] === baseReach[0] && r[1] === baseReach[1]) addBeam(changes, got);
    };
    const sideOf = (got) => {
      if (got.same) return baseSide;
      if (further(baseReach, reach(got.b))) return 'early';
      if (outcome(got.b) === baseOutcome) return baseSide;
      const g = gapAtLine(got.b);
      if (g !== null && g !== 0) return g < 0 ? 'low' : 'high';
      return 'other';
    };
    const dimOf = (u, stat) => dims.find(x => x.id === u.id && x.stat === stat) || (() => {
      const kn = knowledge.get(u.id);
      const values = valuesOfKnowledge(kn).values;
      return { ...u, stat, alive: aliveOf(values[stat]), now: start[u.s][u.i][stat] };
    })();
    // A previous sort may have tied one of the proposed speeds to another
    // Pokemon, even one no longer on the field. Propagate through those
    // orders before paying to rebuild a guess that breaks an earlier turn.
    // Work on fresh Speed domains. Only the simulator judges the new guess.
    const accompany = (moves) => {
      if (!openSheet || !orders.size) return moves;
      const fixed = new Map(moves.map(d => [d.id, d.value]));
      const rules = [...orders.values()];
      const domains = new Map();
      for (const [id, kn] of knowledge) {
        const value = fixed.get(id) ?? (kn.known ? evOf(start, id)?.spe : null);
        const spe = value == null ? kn.dom.spe.slice() : new Uint8Array(SPAN);
        if (value != null) spe[value] = 1;
        domains.set(id, { dom: { spe } });
      }
      const out = moves.slice();
      for (;;) {
        orderSpeeds(domains, rules);
        const other = unknown.find(u => !domains.get(u.id).dom.spe[start[u.s][u.i].spe] && !fixed.has(u.id));
        if (!other) return out;
        const mask = domains.get(other.id).dom.spe;
        const d = dimOf(other, 'spe');
        const value = d.alive.filter(v => mask[v]).sort((a, b) => Math.abs(a - d.now) - Math.abs(b - d.now))[0];
        if (value === undefined) return moves;
        fixed.set(other.id, value);
        mask.fill(0);
        mask[value] = 1;
        out.push({ ...d, value });
      }
    };
    const escort = async (moves, got, prevStop = base.report.diffs[0]) => {
      const stop = got.b?.report.diffs[0];
      const earlier = stop && prevStop && further([prevStop.turn, prevStop.index], [stop.turn, stop.index]);
      const swapped = stop && prevStop && stop.turn === prevStop.turn && stop.index === prevStop.index && who(stop.actual) !== who(prevStop.actual);
      if (moves.length >= 4 || moves.some(c => c.stat !== 'spe') || (!earlier && !swapped) || !isOrder(stop.actual, stop.expected)) return;
      const actors = namedIn(`|${who(stop.expected)}|${who(stop.actual)}`);
      // The failing order can be a consequence of an earlier tie. Moving
      // just one participant changes the earlier turn instead. Try both
      // ends together, letting the simulator check both orders.
      if (openSheet && earlier && actors.size === 2 && moves.some(c => actors.has(c.id))) {
        const pair = [...actors].map(id => dimOf(unknown.find(u => u.id === id), 'spe'));
        for (const end of [0, -1]) {
          if (found || ahead || !affordable()) return;
          const changes = pair.map(d => ({ ...d, value: d.alive.at(end) }));
          if (changes.some(c => c.value === undefined)) continue;
          const trial = await probe(changes);
          if (trial?.b) judge(changes, trial);
        }
      }
      for (const id of actors) {
        if (moves.some(c => c.id === id)) continue;
        const u = unknown.find(x => x.id === id);
        if (!u) continue;
        const o = dimOf(u, 'spe');
        const ends = [...new Set([o.alive[0], o.alive[o.alive.length - 1]])].filter(v => v !== undefined && v !== o.now)
          .sort((x, y) => Math.abs(y - o.now) - Math.abs(x - o.now));
        for (const ov of ends) {
          if (found || ahead || !affordable()) return;
          const changes = [...moves, { ...o, value: ov }];
          const pair = await probe(changes);
          if (pair?.b) judge(changes, pair);
          if (pair?.b && !found && !ahead) await escort(changes, pair, stop);
        }
      }
    };
    const tryValue = async (d, value, { escorted = true } = {}) => {
      if (value === d.now) {
        d.sides.set(value, baseSide);
        if (baseGap !== null) d.gaps.set(value, baseGap);
        return baseSide;
      }
      if (d.sides.has(value)) return d.sides.get(value);
      const changes = [{ ...d, value }];
      const got = await probe(changes, knowledge, { reuse: true });
      if (!got) return null;
      if (got.b && !got.cached) judge(changes, got, d);
      d.sides.set(value, sideOf(got));
      if (!got.cached && escorted && got.b && !found && !ahead) await escort(changes, got);
      return d.sides.get(value);
    };

    // Matched speed pairs at the cutoff sort, read off the simulator's own
    // speed tables there: first the least-collateral strict inversion allowed
    // by earlier orders, then exact speed ties (`ta[va] === tb[vb]`), ranked
    // by Stat Points disturbed outside Speed so the 66-point cap does not
    // strip bulk or offence before an unintrusive pair is tried.
    if (order && cutoffSpeeds.length) {
      const allPokemon = [];
      for (const [s, team] of sets.entries()) {
        for (const [i, set] of team.entries()) allPokemon.push({ s, i, id: `p${s + 1}:${i}`, name: set.name || set.species });
      }
      const idOfLine = (l) => {
        const src = kind(l) === 'switch' ? outgoing(l) : l;
        const first = String(src || '').split('|')[2] || '';
        const ident = /^p[1-4][a-d]?: /.test(first) ? first : tagsOf(String(src || '')).of;
        const m = /^(p[1-4])[a-d]?: (.+)$/.exec(ident || '');
        return m ? allPokemon.find(p => `p${p.s + 1}` === m[1] && p.name === m[2])?.id : null;
      };
      const turnLines = (() => {
        const from = (plain || []).indexOf(`|turn|${t}`);
        return from < 0 ? [] : plain.slice(from + 1);
      })();
      const at = turnLines.indexOf(diff.actual);
      const nextLine = at < 0 ? null : turnLines.slice(at + 1).find(l => ['move', 'cant', 'switch', 'drag'].includes(kind(l))
        && who(l) && who(l) !== who(diff.actual) && who(l) !== who(diff.expected));
      const prevMove = at > 0 && !ACTION_START.has(kind(diff.actual))
        ? turnLines.slice(0, at).findLast(l => kind(l) === 'move' && who(l) && who(l) !== who(diff.expected)) : null;
      const spe = id => dims.find(d => d.id === id && d.stat === 'spe');
      // Under `nat` when given: the guess moved to another surviving nature.
      const collateralOf = (d, nat = null) => {
        const map = new Map();
        const rawKn = knowledge.get(d.id);
        const baseEv = nat ? { ...start[d.s][d.i], nature: nat } : start[d.s][d.i];
        if (nat && !rawKn?.natures?.get(nat)) return map;
        const kn = (baseEv.nature && rawKn?.natures?.get(canonicalNatureName(baseEv.nature))) || rawKn;
        for (const v of d.alive) {
          const sp = spreadAt(kn, 'spe', v, baseEv);
          if (!sp) continue;
          let col = 0;
          for (const x of STAT_IDS) if (x !== 'spe') col += Math.abs(sp[x] - baseEv[x]);
          map.set(v, col);
        }
        return map;
      };
      // The refusal may belong to a hidden choice sorted with the move
      // immediately before it. That actor has already left the queue
      // and can be absent from the cutoff tables. Try moving its Speed
      // before walking the candidates still in the queue.
      if (openSheet && kind(diff.expected) === 'cant') {
        const prior = battleLines(segment).slice(0, diff.index).findLast(l => kind(l) === 'move');
        const d = prior && spe(idOfLine(prior));
        if (d?.alive.length > 1) {
          for (const value of [d.alive.at(-1), d.alive[0]]) {
            if (found || ahead || !affordable()) break;
            if (value === d.now) continue;
            const changes = accompany([{ ...d, value }]);
            // The new speed may tie the refused actor. Sorting the
            // hidden choice and settling the tie can both need dice.
            const got = await probe(changes, knowledge, { tie: true });
            if (got?.b && !got.cached) judge(changes, got);
            // Paying for Speed can change the damage the preceding
            // move dealt. If that hid the order we were testing, try
            // the same Speed once with its attacking stats held.
            if (!found && !ahead && got?.b && sideOf(got) === 'early' && affordable()) {
              const stop = got.b.report.diffs[0];
              if (!stop || !sameButHp(stop.expected, stop.actual)) continue;
              const before = start[d.s][d.i];
              const keep = ['atk', 'spa'].filter(stat => got.chosen[d.s][d.i][stat] !== before[stat]);
              if (!keep.length) continue;
              const together = changes.concat(keep.map(stat => ({ ...dimOf(d, stat), value: before[stat] })));
              const retry = await probe(together);
              if (retry?.b && !retry.cached) judge(together, retry);
            }
          }
        }
      }
      const tableOf = (fx, ownerId) => {
        const nat = evOf(start, ownerId)?.nature;
        return (nat && fx.byNature?.[canonicalNatureName(nat)]) || fx.table;
      };
      const idA = idOfLine(diff.expected);
      const fa = idA && cutoffSpeeds.find(x => x.id === idA);
      const rivals = [...new Set([idOfLine(diff.actual), nextLine && idOfLine(nextLine), prevMove && idOfLine(prevMove)].filter(Boolean))];
      for (const idB of rivals) {
        if (!fa || idB === idA || found || ahead || !affordable()) continue;
        const fb = cutoffSpeeds.find(x => x.id === idB);
        if (!fb || fa.owner === fb.owner) continue;
        const tFa = tableOf(fa, fa.owner);
        const tFb = tableOf(fb, fb.owner);
        const da = spe(fa.owner);
        const db = spe(fb.owner);
        if (da && db && da.alive.length && db.alive.length) {
          if (tFa[da.now] === tFb[db.now] && hasHanded() && affordable()) {
            const fresh = await rebuild(start, retryBudget(), { given: null });
            if (fresh.report.complete || further(reach(fresh), goalReach)) {
              onProgress(`  fallback on turn ${t}: the tied guess alone gets past the line with the dice before it searched again, ${clock()}`);
              const upTo = fresh.report.complete ? Math.max(t, 1) : (fresh.report.diffs[0]?.turn ?? 0) - 1;
              return stays(prefixPins(fresh.pins, upTo), levelOf(retryBudget()), fresh);
            }
          }
          const colA = collateralOf(da);
          const colB = collateralOf(db);
          const natA = start[da.s][da.i].nature && canonicalNatureName(start[da.s][da.i].nature);
          const natB = start[db.s][db.i].nature && canonicalNatureName(start[db.s][db.i].nature);
          const pairRules = [...orders.values()].filter(o => (o.fast === da.id && o.slow === db.id) || (o.fast === db.id && o.slow === da.id));
          const okOrders = (va, vb) => pairRules.every((o) => {
            const tf = o.fast === da.id ? ((natA && o.tfByNature?.[natA]) || o.tf) : ((natB && o.tfByNature?.[natB]) || o.tf);
            const ts = o.fast === da.id ? ((natB && o.tsByNature?.[natB]) || o.ts) : ((natA && o.tsByNature?.[natA]) || o.ts);
            const [lhs, rhs] = o.fast === da.id ? [tf[va], ts[vb]] : [tf[vb], ts[va]];
            return o.strict ? lhs > rhs : lhs >= rhs;
          });
          const strict = [];
          const ties = [];
          for (const va of da.alive) {
            if (!colA.has(va)) continue;
            for (const vb of db.alive) {
              if (!colB.has(vb) || !okOrders(va, vb) || (va === da.now && vb === db.now)) continue;
              const col = colA.get(va) + colB.get(vb);
              const dist = Math.abs(va - da.now) + Math.abs(vb - db.now);
              if (tFa[va] > tFb[vb]) strict.push({ va, vb, col, dist });
              else if (tFa[va] === tFb[vb]) ties.push({ va, vb, col, dist, speed: tFa[va] });
            }
          }
          const rankPair = (x, y) => x.col - y.col || x.dist - y.dist;
          strict.sort(rankPair);
          ties.sort(rankPair);
          if (strict.length && !found && !ahead && affordable()) {
            const { va, vb } = strict[0];
            const changes = accompany([{ ...da, value: va }, { ...db, value: vb }]);
            const got = await probe(changes);
            if (got?.b) judge(changes, got);
            if (got?.b && !found && !ahead && sideOf(got) === 'early') await escort(changes, got);
            // Correcting the order of two HP changes can leave the right
            // recipient but the wrong amount at the very same line. Let
            // the next round try that order once before walking more
            // speeds. Carry only the dice before the disputed turn.
            if (openSheet && !oneSide && got?.b && !found && !ahead && baseGap === null
                && baseReach[0] === t && baseReach[1] === diff.index && gapAtLine(got.b) !== null) {
              const key = `order:${fixSig(changes)}`;
              if (!used.has(key)) {
                used.set(key, 1);
                usedFixes.set(mark, used);
                count('fallback orders retried with a new HP guess');
                return {
                  picks: got.chosen, pins: prefixPins(got.b.pins, t - 1), level: 0, built: got.b,
                  held: new Map(changes.map(d => [d.id, new Map([['spe', d.value]])])),
                };
              }
            }
          }
          const seenSpeeds = new Set();
          for (const { va, vb, speed } of ties) {
            if (seenSpeeds.has(speed)) continue;
            seenSpeeds.add(speed);
            if (seenSpeeds.size > 3 || found || ahead || !affordable()) break;
            const changes = accompany([{ ...da, value: va }, { ...db, value: vb }]);
            const got = await probe(changes, knowledge, { tie: true });
            if (got?.b && !got.cached) judge(changes, got);
          }
        } else if ((da && !db) || (!da && db)) {
          const d = da || db;
          if (!d.alive.length) continue;
          const aNow = evOf(start, fa.owner)?.spe ?? 0;
          const bNow = evOf(start, fb.owner)?.spe ?? 0;
          const curDiff = da ? tFa[da.now] - tFb[bNow] : tFa[aNow] - tFb[db.now];
          if (curDiff === 0 && hasHanded() && affordable()) {
            const fresh = await rebuild(start, retryBudget(), { given: null });
            if (fresh.report.complete || further(reach(fresh), goalReach)) {
              onProgress(`  fallback on turn ${t}: the tied guess alone gets past the line with the dice before it searched again, ${clock()}`);
              const upTo = fresh.report.complete ? Math.max(t, 1) : (fresh.report.diffs[0]?.turn ?? 0) - 1;
              return stays(prefixPins(fresh.pins, upTo), levelOf(retryBudget()), fresh);
            }
          }
          // With its nature unresolved, the order can need a nature the
          // guess does not have - a +10% Speed past every neutral one's top -
          // so each surviving nature's own table is read, the guess's first.
          const fx = da ? fa : fb;
          const nowNat = start[d.s][d.i].nature ? canonicalNatureName(start[d.s][d.i].nature) : null;
          const knD = knowledge.get(d.id);
          const natRank = natureOrder.get(d.id) || [];
          const natures = knD?.natures && !knD.nature && fx.byNature && nowNat
            ? [nowNat, ...[...knD.natures.keys()].map(canonicalNatureName).filter(n => n !== nowNat && fx.byNature[n])]
            : [null];
          const candidates = [];
          for (const n of natures) {
            const moved = n !== null && n !== nowNat;
            const col = collateralOf(d, moved ? n : null);
            const tD = moved ? fx.byNature[n] : (da ? tFa : tFb);
            for (const v of d.alive) {
              if ((!moved && v === d.now) || !col.has(v)) continue;
              candidates.push({
                v,
                nature: moved ? n : null,
                col: col.get(v),
                dist: Math.abs(v - d.now),
                rank: moved ? (natRank.includes(n) ? natRank.indexOf(n) : natRank.length) : -1,
                diff: da ? tD[v] - tFb[bNow] : tFa[aNow] - tD[v],
              });
            }
          }
          candidates.sort((x, y) => (x.nature !== null) - (y.nature !== null) || x.col - y.col || x.dist - y.dist || x.rank - y.rank);
          for (const [cand, isTie] of [[candidates.find(x => x.diff > 0), false], [candidates.find(x => x.diff === 0), true]]) {
            if (!cand || found || ahead || !affordable()) continue;
            const changes = accompany([{ ...d, value: cand.v, ...(cand.nature ? { nature: cand.nature } : {}) }]);
            const got = await probe(changes, knowledge, { tie: isTie });
            if (got?.b && !got.cached) judge(changes, got, cand.nature || changes.length > 1 ? null : d);
          }
        }
      }
    }

    const orderPairs = (() => {
      if (!order) return [];
      const actor = l => [...namedIn(switchOrder && kind(l) === 'switch' ? outgoing(l) : `|x|${who(l) || ''}`)][0];
      const turnLines = (() => {
        const from = (plain || []).indexOf(`|turn|${t}`);
        return from < 0 ? [] : plain.slice(from + 1);
      })();
      const at = turnLines.indexOf(diff.actual);
      const next = at < 0 ? null : turnLines.slice(at + 1).find(l => ['move', 'cant', 'switch', 'drag'].includes(kind(l))
        && who(l) && who(l) !== who(diff.actual) && who(l) !== who(diff.expected));
      // The one that acted just before the divergence too: a Pokemon whose
      // choice the replay hides - it flinched - can have chosen a move of that
      // one's priority and sorted behind it on Speed, where a move of any
      // other would have put it after the one the rebuild shows instead.
      const prev = at < 0 ? null : turnLines.slice(0, at).reverse().find(l => ['move', 'cant', 'switch', 'drag'].includes(kind(l))
        && who(l) && who(l) !== who(diff.actual) && who(l) !== who(diff.expected));
      const spe = id => dims.find(d => d.id === id && d.stat === 'spe');
      const da = spe(actor(diff.expected));
      return [spe(actor(diff.actual)), next ? spe(actor(next)) : null, prev ? spe(actor(prev)) : null]
        .filter(db => da && db && da.id !== db.id && da.alive.length && db.alive.length)
        .map(db => [da, db]);
    })();
    if (orderPairs.length && (disputed.size || announcesAction) && !found && !ahead) {
      for (const [da, db] of orderPairs) {
        const top = d => d.alive[d.alive.length - 1];
        for (const [va, vb] of [[top(da), db.alive[0]], [da.alive[0], top(db)], [da.alive[0], db.alive[0]], [top(da), top(db)]]) {
          if (found || ahead || !affordable()) break;
          const changes = [{ ...da, value: va }, { ...db, value: vb }];
          const got = await probe(changes);
          if (got?.b) judge(changes, got);
          if (got?.b && !found && !ahead) await escort(changes, got);
        }
      }
    }

    const halving = async ({ d, i: i0, j: j0, sLo: s0, sHi: s1, refGap }) => {
      let [i, j, sLo, sHi] = [i0, j0, s0, s1];
      while (j - i > 1 && !found && !ahead && affordable()) {
        // Interpolate between two simulator readings bracketing the
        // requested HP. This only ranks the next survivor to try.
        let m = (i + j) >> 1;
        const left = d.gaps.get(d.alive[i]);
        const right = d.gaps.get(d.alive[j]);
        if (openSheet && left * right < 0) {
          const aim = d.alive[i] + (d.alive[j] - d.alive[i]) * left / (left - right);
          for (let k = i + 1; k < j; k++) {
            if (Math.abs(d.alive[k] - aim) < Math.abs(d.alive[m] - aim)) m = k;
          }
        }
        const side = await tryValue(d, d.alive[m], { escorted: false });
        if (!side) break;
        if (refGap !== null && (side === 'low' || side === 'high')) {
          const g = d.gaps.get(d.alive[m]);
          if (g !== undefined && Math.abs(g) > Math.abs(refGap) && Math.sign(g) === Math.sign(refGap)) break;
        }
        if (side === sLo) i = m;
        else if (side === sHi) j = m;
        else if (openSheet && baseGap === null && (side === 'low' || side === 'high') && (sLo === 'same' || sHi === 'same')) {
          if (sLo === 'same') { i = m; sLo = side; }
          else { j = m; sHi = side; }
        } else if ((sLo === 'early' || sHi === 'early') && (side === 'low' || side === 'high')) {
          if (sLo === 'early' && sHi !== side) { i = m; sLo = side; }
          else if (sHi === 'early' && sLo !== side) { j = m; sHi = side; }
          else break;
        } else break;
      }
    };
    const segPriority = (a, b) => ((a === 'low' && b === 'high') || (a === 'high' && b === 'low') ? 0
      : a === 'early' || b === 'early' ? 1 : 2);
    const safeHi = d => d.alive.findLast(v => v >= d.now && (v === d.now || d.sides.get(v) === baseSide)) ?? d.now;
    const safeLo = d => d.alive.find(v => v <= d.now && (v === d.now || d.sides.get(v) === baseSide)) ?? d.now;
    const walkedSpe = new Set();
    const pairedSpe = new Set();
    const sweepDims = async (subset) => {
      const halve = [];
      // A Pokemon two of whose stats, each moved to its ends, only stop the
      // rebuild before the line has its other stats swept after everyone
      // else's: its changes reach an earlier turn, which needs dice of its
      // own, a rebuild and a second from fresh dice each, while the stat that
      // moves the line can be another Pokemon's. Every stat is swept still.
      const queue = [...subset];
      const swept = [];
      const earlyStats = new Map();
      while (queue.length) {
        const d = queue.shift();
        swept.push(d);
        const n = d.alive.length;
        if (n < 2 || found || ahead || !affordable()) continue;
        const kNow = d.alive.indexOf(d.now);
        if (kNow >= 0) {
          d.sides.set(d.now, baseSide);
          if (baseGap !== null) d.gaps.set(d.now, baseGap);
        }
        await tryValue(d, d.alive[0]);
        if (!found && !ahead && affordable()) await tryValue(d, d.alive[n - 1]);
        const moved = [...d.sides].filter(([v]) => v !== d.now);
        if (moved.length && moved.every(([, side]) => side === 'early')) {
          const k = (earlyStats.get(d.id) || 0) + 1;
          earlyStats.set(d.id, k);
          if (k === 2 && queue.some(x => x.id !== d.id)) {
            const later = queue.filter(x => x.id === d.id);
            if (later.length) {
              count('fallback stats swept last, their Pokemon\'s changes stopping before the line');
              queue.splice(0, queue.length, ...queue.filter(x => x.id !== d.id), ...later);
            }
          }
        }
        const anchors = [...new Set([0, ...(kNow > 0 && kNow < n - 1 ? [kNow] : []), n - 1])]
          .filter(idx => d.sides.get(d.alive[idx]));
        for (let k = 0; k + 1 < anchors.length && !found && !ahead && affordable(); k++) {
          const [ia, ib] = [anchors[k], anchors[k + 1]];
          if (ib - ia <= 1) continue;
          const [sLo, sHi] = [d.sides.get(d.alive[ia]), d.sides.get(d.alive[ib])];
          if (!sLo || !sHi || sLo === sHi) continue;
          const refGap = ia === kNow || ib === kNow ? baseGap : null;
          const seg = { d, i: ia, j: ib, sLo, sHi, refGap, prio: segPriority(sLo, sHi) };
          // A probe that turned an unrelated line into the wanted HP
          // change gives us a direction even with no gap at the base.
          const reachedHp = openSheet && baseGap === null && (sLo === 'same' || sHi === 'same')
            && (sLo === 'low' || sLo === 'high' || sHi === 'low' || sHi === 'high');
          if (seg.prio === 0 || reachedHp || (order && d.stat === 'spe')) await halving(seg);
          else halve.push(seg);
        }
        if (order && d.stat === 'spe') {
          walkedSpe.add(d);
          if (!found && !ahead && affordable()) {
            for (const [da, db] of orderPairs) {
              const key = `${da.id}|${db.id}`;
              if (pairedSpe.has(key) || !walkedSpe.has(da) || !walkedSpe.has(db)) continue;
              pairedSpe.add(key);
              const top = x => x.alive[x.alive.length - 1];
              for (const [va, vb] of [[safeHi(da), safeLo(db)], [safeLo(da), safeHi(db)], [top(da), db.alive[0]], [da.alive[0], top(db)]]) {
                if (found || ahead || !affordable()) break;
                const changes = [{ ...da, value: va }, { ...db, value: vb }];
                const got = await probe(changes);
                if (got?.b) judge(changes, got);
                if (got?.b && !found && !ahead && sideOf(got) === 'early') await escort(changes, got);
              }
            }
          }
        }
      }
      halve.sort((x, y) => x.prio - y.prio);
      for (const h of halve) await halving(h);
      for (const d of swept) {
        if (found || ahead || !affordable()) break;
        if (d.alive.length) await tryValue(d, d.alive[(d.alive.length - 1) >> 1]);
      }
    };
    // When the hit knocked its target out, changing the attack can
    // leave the user's recoil or drain exactly where it was. Try the
    // upper end of the fallen target's HP range before the usual sweep.
    // This only orders probes. Showdown must still play the turn.
    if (openSheet && hpDiff && !order && /^(recoil|drain)$/i.test(tagsOf(diff.expected).from || '')) {
      const fallen = names(place.action.filter(line => kind(line) === 'faint'));
      for (const d of dims) {
        if (d.stat !== 'hp' || !fallen.has(d.id) || d.alive.length < 2) continue;
        if (found || ahead || !affordable()) break;
        await tryValue(d, d.alive.at(-1));
      }
    }
    const groups = order
      ? [dims.filter(d => d.stat === 'spe'), dims.filter(d => d.stat !== 'spe' && rank(d) <= 5), dims.filter(d => d.stat !== 'spe' && rank(d) > 5)]
      : [dims.filter(d => rank(d) <= 5), dims.filter(d => rank(d) > 5)];
    for (const group of groups) {
      if (group.length && !found && !ahead && affordable()) await sweepDims(group);
    }

    // 1D-first subdivision of moved stats (and moved pairs / survival pairs)
    // before multi-stat `runCoupledBatch`.
    const bisectOrder = (arr) => {
      const out = [];
      const q = [[0, arr.length - 1]];
      while (q.length) {
        const [lo, hi] = q.shift();
        if (lo > hi) continue;
        const mid = (lo + hi) >> 1;
        out.push(arr[mid]);
        q.push([lo, mid - 1], [mid + 1, hi]);
      }
      return out;
    };
    const furthest = (a, b) => (closer(b.best.b, a.best.b) ? 1 : closer(a.best.b, b.best.b) ? -1 : 0);
    const moved = dims.filter(d => d.moved && d.best).sort(furthest);
    const rests = new Map(moved.map(d => [d, bisectOrder(d.alive).filter(v => v !== d.now && !d.sides.has(v))]));
    const atLine = moved.filter(d => !further(baseReach, reach(d.best.b)));
    const earlyMoved = moved.filter(d => further(baseReach, reach(d.best.b)));
    const coarseCap = atLine.length >= 2 ? 3 : Infinity;
    for (const d of atLine) {
      for (const value of rests.get(d).slice(0, coarseCap)) {
        if (found || ahead || !affordable()) break;
        await tryValue(d, value, { escorted: false });
      }
    }
    for (let x = 0; x < atLine.length && !found && !ahead; x++) {
      for (let y = x + 1; y < atLine.length && !found && !ahead; y++) {
        const [a, b] = [atLine[x], atLine[y]];
        for (const va of new Set([a.best.value, ...spots(a)])) {
          for (const vb of new Set([b.best.value, ...spots(b)])) {
            if (found || ahead || !affordable()) break;
            const changes = [{ ...a, value: va }, { ...b, value: vb }];
            const got = await probe(changes);
            if (got?.b) judge(changes, got);
          }
        }
      }
    }
    if (coarseCap < Infinity) {
      for (const d of atLine) {
        for (const value of rests.get(d).slice(coarseCap)) {
          if (found || ahead || !affordable()) break;
          await tryValue(d, value, { escorted: false });
        }
      }
    }
    for (const d of earlyMoved) {
      for (const value of rests.get(d)) {
        if (found || ahead || !affordable()) break;
        await tryValue(d, value, { escorted: false });
      }
    }
    const atSet = new Set(atLine);
    for (let x = 0; x < moved.length && !found && !ahead; x++) {
      for (let y = x + 1; y < moved.length && !found && !ahead; y++) {
        const [a, b] = [moved[x], moved[y]];
        if (atSet.has(a) && atSet.has(b)) continue;
        for (const va of new Set([a.best.value, ...spots(a)])) {
          for (const vb of new Set([b.best.value, ...spots(b)])) {
            if (found || ahead || !affordable()) break;
            const changes = [{ ...a, value: va }, { ...b, value: vb }];
            const got = await probe(changes);
            if (got?.b) judge(changes, got);
          }
        }
      }
    }
    if (survival && !found && !ahead && affordable()) {
      const heldUp = SURVIVAL.test(diff.actual);
      const endsOf = (d) => {
        const ends = [...new Set([d.alive[0], d.alive[d.alive.length - 1]])];
        return (near[0].has(d.id) ? heldUp : !heldUp) ? ends.reverse() : ends;
      };
      const pairDims = dims.filter(d => d.alive.length > 1
        && (near[0].has(d.id) ? ['hp', 'def', 'spd'].includes(d.stat) : rank(d) <= 2 && ['atk', 'spa'].includes(d.stat)));
      for (let x = 0; x < pairDims.length && !found && !ahead; x++) {
        for (let y = x + 1; y < pairDims.length && !found && !ahead; y++) {
          const [a, b] = [pairDims[x], pairDims[y]];
          for (const va of endsOf(a)) {
            for (const vb of endsOf(b)) {
              if (found || ahead || !affordable()) break;
              const changes = [{ ...a, value: va }, { ...b, value: vb }];
              const got = await probe(changes);
              if (got?.b) judge(changes, got);
            }
          }
        }
      }
    }
    // When a Pokemon's nature is unknown, the +10% and -10% ends of each stat
    // lie outside any neutral nature's Stat Points: try one surviving boosting
    // and lowering nature per stat when no spread under the current nature
    // moved past the line.
    if (!found && !ahead) {
      const statSeq = order ? ['spe', 'atk', 'spa', 'def', 'spd'] : ['atk', 'spa', 'def', 'spd', 'spe'];
      for (const u of cast) {
        const kn = knowledge.get(u.id);
        if (!kn?.natures || found || ahead || !affordable()) continue;
        const ordered = natureOrder.get(u.id) || [...kn.natures.keys()];
        for (const stat of statSeq) {
          if (found || ahead || !affordable()) break;
          for (const dir of ['plus', 'minus']) {
            if (found || ahead || !affordable()) break;
            const nat = ordered.find((n) => {
              if (dex.natures.get(n)[dir] !== stat) return false;
              const sub = kn.natures.get(n);
              return sub && sub.keys.includes(1) && FLAT.every(x => sub.dom[x].includes(1));
            });
            if (!nat) continue;
            const sub = kn.natures.get(nat);
            const vals = aliveOf(valuesOf(maskKeys(sub.keys), sub.dom, sub.spent, sub.ties).values[stat]);
            if (!vals.length) continue;
            const extreme = dir === 'plus' ? vals[vals.length - 1] : vals[0];
            for (const value of new Set([extreme, vals.includes(start[u.s][u.i][stat]) ? start[u.s][u.i][stat] : extreme])) {
              if (found || ahead || !affordable()) break;
              const changes = [{ ...u, stat, value, nature: nat }];
              const got = await probe(changes);
              if (got?.b) judge(changes, got);
            }
          }
        }
      }
    }
    if (!found && !ahead && affordable()) {
      const wantTurns = splitTurns(through.filter(l => typeof l === 'string'));
      const basePlain = await replayWith(base.inputLog, packOf(start), Math.max(t, 1), channel, nearNames);
      const basePlainStr = basePlain ? JSON.stringify(basePlain) : null;
      const runCoupledBatch = async (rawChanges, limit) => {
        const queued = [];
        const queuedSigs = new Set();
        for (const changes of rawChanges) {
          if (queued.length >= limit) break;
          const chosen = build(changes, knowledge);
          if (!chosen) continue;
          const sig = signature(chosen);
          if (done.has(sig) || queuedSigs.has(sig)) continue;
          queuedSigs.add(sig);
          queued.push({ changes, chosen });
        }
        const scored = [];
        for (const item of queued) {
          if (overBudget()) break;
          const simLines = await replayWith(base.inputLog, packOf(item.chosen), Math.max(t, 1), channel, nearNames);
          if (basePlainStr && !needsRebuild(item.changes, item.chosen) && JSON.stringify(simLines) === basePlainStr) {
            done.set(signature(item.chosen), { chosen: item.chosen, b: null, same: true, fresh: false, resampled: false, changes: item.changes, level: 0 });
            continue;
          }
          scored.push({ ...item, score: scoreSimLines(simLines, wantTurns) });
        }
        scored.sort((x, y) => betterSimScore(x.score, y.score));
        let improvedBeam = false;
        for (const item of scored) {
          if (found || ahead || !affordable()) break;
          const bestBefore = beam[0]?.abs ?? Infinity;
          const got = await probe(item.changes);
          if (got?.b) {
            judge(item.changes, got);
            if ((beam[0]?.abs ?? Infinity) < bestBefore) improvedBeam = true;
          }
        }
        return improvedBeam;
      };

      const candidates = [];
      for (const u of cast) {
        if (rank(u) > 2) continue;
        const spentNow = STAT_IDS.reduce((s, x) => s + start[u.s][u.i][x], 0);
        if (spentNow < BUDGET - 8) continue;
        const uDims = dims.filter(d => d.id === u.id && !deadOff(d) && d.alive.length > 1);
        for (const d1 of uDims) {
          for (const v1 of [...new Set([d1.best?.value, d1.alive[d1.alive.length - 1], d1.alive[(d1.alive.length - 1) >> 1]])]) {
            if (v1 === undefined || !(v1 > d1.now) || spentNow + (v1 - d1.now) <= BUDGET) continue;
            const need = spentNow + (v1 - d1.now) - BUDGET;
            for (const d2 of uDims) {
              if (d2.stat === d1.stat || d2.now <= d2.alive[0]) continue;
              const v2 = d2.alive.find(v => v >= Math.max(d2.alive[0], d2.now - need)) ?? d2.alive[0];
              if (v2 < d2.now) candidates.push([{ ...d1, value: v1 }, { ...d2, value: v2 }]);
            }
          }
        }
      }
      const earlyDims = dims.filter(d => !d.moved && (rank(d) <= 1 || d.stat === 'spe') && [...d.sides.values()].includes('early'));
      for (const a of earlyDims) {
        const mates = dims.filter(b => b !== a && b.id === a.id && b.alive.length > 1 && (b.alive.length < SPAN || b.stat === 'hp'));
        for (const b of mates) {
          for (const va of spots(a).filter(v => v !== a.now)) {
            for (const vb of spots(b).filter(v => v !== b.now)) {
              candidates.push([{ ...a, value: va }, { ...b, value: vb }]);
            }
          }
        }
      }
      if (clamped) {
        const paired = dims.filter(d => rank(d) >= 0 && rank(d) <= 1 && d.stat !== 'spe' && !deadOff(d) && d.alive.length > 1);
        for (let x = 0; x < paired.length; x++) {
          for (let y = x + 1; y < paired.length; y++) {
            const [a, b] = [paired[x], paired[y]];
            for (const va of [a.alive[a.alive.length - 1], a.alive[0]]) {
              for (const vb of [b.alive[b.alive.length - 1], b.alive[0]]) {
                candidates.push([{ ...a, value: va }, { ...b, value: vb }]);
              }
            }
          }
        }
      }
      const active = dims.filter(d => !deadOff(d) && d.alive.length > 1
        && (d.moved || (rank(d) <= 5 && [...d.sides.values()].some(s => s && s !== baseSide))))
        .sort((a, b) => (b.moved - a.moved) || (rank(a) - rank(b)))
        .slice(0, 10);
      const valsOf = d => [...new Set([d.best?.value, ...spots(d)])].filter(v => v !== undefined && v !== d.now).slice(0, 4);
      for (const bm of beam.slice(0, 2)) {
        for (const d of active) {
          if (bm.changes.some(c => c.id === d.id && c.stat === d.stat)) continue;
          for (const vd of valsOf(d)) candidates.push([...bm.changes, { ...d, value: vd }]);
        }
      }
      const pairList = [];
      for (let x = 0; x < active.length; x++) {
        for (let y = x + 1; y < active.length; y++) pairList.push([active[x], active[y]]);
      }
      pairList.sort(([a1, b1], [a2, b2]) => ((a1.id === b1.id) - (a2.id === b2.id)));
      for (const [a, b] of pairList) {
        for (const va of valsOf(a)) {
          for (const vb of valsOf(b)) candidates.push([{ ...a, value: va }, { ...b, value: vb }]);
        }
      }
      const improved = await runCoupledBatch(candidates, 28 * W);
      if (improved && !found && !ahead && affordable() && beam.length) {
        const ext = [];
        const top = beam[0];
        for (const d of active) {
          if (top.changes.some(c => c.id === d.id && c.stat === d.stat)) continue;
          for (const vd of valsOf(d)) ext.push([...top.changes, { ...d, value: vd }]);
        }
        await runCoupledBatch(ext, 12 * W);
      }
    }
    if (!found && !ahead && /^\|-(damage|heal|sethp)\|/.test(String(diff.expected || '')) && affordable()) {
      for (const entry of [...done.values()]) {
        if (found || ahead || !affordable()) break;
        if (!entry?.b || entry.b.report.complete) continue;
        const r = reach(entry.b);
        if (r[0] !== t || r[1] !== diff.index) continue;
        const alt = await rebuild(entry.chosen, budget, { resample: 1 });
        if (further(reach(alt), r)) {
          entry.b = alt;
          entry.resampled = true;
          judge(entry.changes, entry);
        }
      }
    }

    // A spread found under the dice of the turns before can owe the line to
    // dice that land differently under it; the guess itself, with those dice
    // searched again, says whether it does.
    let preSame = t <= 1;
    if ((found || ahead) && hasHanded()) {
      const cand = found || ahead;
      const subsKept = !cand.got.fresh && !cand.got.resampled
        && Object.entries(handed.subs).every(([k, v]) => cand.got.b.pins?.subs?.[k] === v)
        && handed.variants.every((v, k) => (cand.got.b.pins?.variants?.[k] || 0) === (v || 0));
      preSame = false;
      if (subsKept && t > 1) {
        const r1 = await replayWith(scaffoldLog, packOf(cand.got.chosen), t - 1, -1);
        const r2 = r1 !== null ? await replayWith(scaffoldLog, packOf(start), t - 1, -1) : null;
        preSame = r1 !== null && r2 !== null && JSON.stringify(r1) === JSON.stringify(r2);
      }
      if (!preSame) {
        const fresh = await rebuild(start, retryBudget(), { given: null });
        if (fresh.report.complete || further(reach(fresh), goalReach)) {
          onProgress(`  fallback on turn ${t}: the guess alone gets past the line with the dice before it searched again, ${clock()}`);
          const upTo = fresh.report.complete ? Math.max(t, 1) : (fresh.report.diffs[0]?.turn ?? 0) - 1;
          return stays(prefixPins(fresh.pins, upTo), levelOf(retryBudget()), fresh);
        }
      }
    }
    const win = found || ahead;
    if (win) {
      const passed = dims.filter(d => d.passed);
      const by = passed.length ? passed : win.by;
      const text = `${what} (moved by ${named(by)})`;
      if (!gaps.get(mark)?.found) {
        const diceLimits = dice.cost?.limits || dice.report.limits || [];
        const diceStoppedByCap = activeDiceBudget !== budgets[maxNonResample]
          && (dice.report.stop === 'probes' || dice.report.stop === 'backtracks'
            || diceLimits.some(l => ['probes', 'redrawProbes', 'backtracks'].includes(l)));
        const diceHitProbes = diceLimits.some(l => ['probes', 'redrawProbes', 'variants'].includes(l));
        const diceHitProbeCap = diceLimits.some(l => ['probes', 'redrawProbes'].includes(l));
        const read = further(reach(dice), target);
        if (!read) {
          const forcedNow = built.forced;
          const seedNow = roundSeed;
          const sampleNow = roundSample;
          const handedNow = handed;
          const startNow = start;
          const entry = { turn: t, what: text, who: whoIn(text, by), reason: 'no evidence hook reads this line, and the fallback found a spread that reproduces it' };
          gap(mark, entry, true, async () => {
            if (overBudget()) return false;
            const runCheck = async (chosen, given, ex, maxP, maxB) => {
              const from = eventsNow();
              // This check explains a fallback after the inference has
              // finished. It cannot change the rebuild or its evidence.
              // Give it at most a second-round search on an open sheet.
              const check = openSheet ? budgets[maxB ? 1 : 0] : null;
              const b = counted(await reconstruct({
                formatid, packedTeams: packOf(chosen), playerNames, observed, throughTurn, channel, exact: ex, forced: forcedNow,
                seed: seedNow, pins: given, sampleSeed: sampleNow,
                maxProbes: check ? Math.min(check.maxProbes, maxP) : maxP,
                maxBacktracks: check ? Math.min(check.maxBacktracks, maxB) : maxB,
                threads, deadline, ...(check ? searchAt(check) : searchLimits),
              }), true, ex);
              count('fallback diagnostics');
              count('fallback diagnostics events', eventsNow() - from);
              if (check && b.report.limits.length) {
                entry.reason = 'a different spread reproduced this line. The search for another roll with the earlier spread reached its limit';
              }
              return b.report.complete || further(reach(b), target);
            };
            if (proven?.exact) {
              if (await runCheck(proven.picks, proven.pins ?? handedNow, proven.exact, budget.maxProbes, 0)) return true;
              const capP = t <= 3 ? Math.min(maxProbes, 4000) : Math.min(maxProbes, 1200);
              const capB = t <= 3 ? 6 : 2;
              if (await runCheck(proven.picks, proven.pins ?? handedNow, proven.exact, capP, capB)) return true;
            }
            if (diceStoppedByCap) {
              const capP = t <= 3 ? Math.min(maxProbes, 4000) : Math.min(maxProbes, 1200);
              const capB = t <= 3 ? 6 : preSame && !diceHitProbes ? 1 : 2;
              const alreadyCovered = capB <= activeDiceBudget.maxBacktracks && (capP <= activeDiceBudget.maxProbes || !diceHitProbeCap);
              if (!alreadyCovered && await runCheck(startNow, handedNow, null, capP, capB)) return true;
            }
            return false;
          });
        }
      }
      onProgress(`  fallback on turn ${t}: ${found ? 'reproduced' : `past the line, stopping at ${reach(ahead.got.b).join('.')}`} in ${spent} rebuilds, ${clock()}`);
      used.set(fixSig(win.by), (used.get(fixSig(win.by)) || 0) + 1);
      usedFixes.set(mark, used);
      const fullNorm = list => list && list.map(l => l.replace(/\|(\d+)\/\1(?=[|\s]|$)/g, '|100/100'));
      const chosenPicks = win.got.chosen.map(team => team.map(e => ({ ...e })));
      const winTurn = Math.max(t, 1);
      const winBase = fullNorm(await replayWith(win.got.b.inputLog, packOf(chosenPicks), winTurn, -1));
      const spreads = new Map();
      const natures = new Map();
      const byId = new Map();
      for (const c of win.by) byId.set(c.id, [...(byId.get(c.id) || []), c]);
      for (const [id, list] of byId) {
        const { s, i } = list[0];
        const orig = start[s][i];
        const cur = chosenPicks[s][i];
        const kn = knowledge.get(id);
        const asked = new Set(list.map(c => c.stat));
        const movedNat = Boolean(cur.nature && cur.nature !== orig.nature);
        if (winBase) {
          for (const stat of [...asked, ...STAT_IDS.filter(x => !asked.has(x))]) {
            if (cur[stat] === orig[stat]) continue;
            const cand = { ...cur, [stat]: orig[stat] };
            if (!containsSpread(kn, cand, cand.nature)) continue;
            const trial = chosenPicks.map(team => team.map(e => ({ ...e })));
            trial[s][i] = cand;
            const gotLog = fullNorm(await replayWith(win.got.b.inputLog, packOf(trial), winTurn, -1));
            if (gotLog && JSON.stringify(gotLog) === JSON.stringify(winBase)) cur[stat] = orig[stat];
          }
        }
        const coords = new Map();
        for (const stat of asked) {
          if (cur[stat] !== orig[stat] || movedNat) coords.set(stat, cur[stat]);
        }
        if (coords.size) spreads.set(id, coords);
        if (movedNat) natures.set(id, cur.nature);
      }
      const upTo = win.got.b.report.complete ? Math.max(t, 1) : (win.got.b.report.diffs[0]?.turn ?? 0) - 1;
      const nextPins = win.got.resampled
        ? prefixPins({ subs: win.got.b.pins.subs, turns: win.got.b.pins.turns, variants: win.got.b.pins.variants, seed: roundSeed }, upTo)
        : prefixPins(win.got.b.pins, upTo);
      return {
        picks: chosenPicks,
        pins: nextPins,
        held: spreads,
        heldNatures: natures,
        level: win.got.level ?? (win.got.fresh ? levelOf(retryBudget()) : levelOf(budget)),
        built: win.got.b,
      };
    }

    // No surviving value gets past it: the values just past each range that
    // moved it, or that the evidence narrowed, on a Pokemon the line or its
    // action names.
    const outside = dims.filter(d => d.moved || (rank(d) < 2 && d.alive.length && d.alive.length < SPAN));
    let wrong = null;
    for (const d of outside) {
      const lo = d.alive[0];
      const hi = d.alive[d.alive.length - 1];
      for (const value of [...new Set([lo - 1, hi + 1, 0, SPAN - 1])].filter(v => v >= 0 && v < SPAN && !d.alive.includes(v))) {
        if (wrong || !affordable()) break;
        const got = await probe([{ ...d, value }], blank);
        if (!got?.b?.report.complete) continue;
        const full = evidenceTurn > t ? await rebuild(got.chosen, budget, { upToTurn: evidenceTurn }) : got.b;
        if (full.report.complete) wrong = { d, value };
      }
    }
    if (wrong) {
      const text = `${what} (${wrong.d.name}'s ${wrong.d.stat} at ${wrong.value})`;
      gap(mark, {
        turn: t, what: text, who: whoIn(text, [wrong.d]),
        reason: 'a spread the evidence removed reproduces every turn the evidence read, where no surviving one reproduces this line: a possible spread was removed',
      });
    } else {
      const text = moved.length ? `${what} (moved by ${named(moved)})` : what;
      gap(mark, {
        turn: t, what: text, who: whoIn(text, moved),
        reason: moved.length
          ? 'no evidence hook reads this line, and no surviving value of the stats that move it reproduces it in the fallback\'s search'
          : 'no evidence hook reads this line, and no value the fallback tried of a Stat Point of a Pokemon the turn names changes it',
      });
    }
    onProgress(`  fallback on turn ${t}: nothing gets past the line in ${spent} rebuilds, ${clock()}`);
    if (done.size > 1 && !budgetCut(built, base, dice)) {
      if ((searched.get(sampleMark) || 0) >= 2) {
        spend.fruitless.add(sampleMark);
      } else {
        failedAtKn.set(sampleMark, castKnSig);
      }
    }
    return null;
  };

  const past = (a, b) => (a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1]);
  let afterFallback = false;
  let deepest = null;
  let stalled = 0;
  let stop = null;
  // The Pokemon a round proved had no spread left under these sets.
  let emptiedIds = [];
  let lastMark = null;
  const constrainHeld = (kn, id) => {
    const coords = held.get(id);
    if (!coords?.size) return { kn, active: null };
    let at = kn;
    const active = new Map();
    for (const [stat, { value }] of coords) {
      const restricted = restrictKnowledge(at, stat, value);
      if (!emptied(restricted)) {
        at = restricted;
        active.set(stat, value);
      }
    }
    return { kn: at, active: active.size ? active : null };
  };
  const guessWithNature = (kn, id, prev) => {
    if (kn.natures) {
      const pref = [heldNature.get(id)?.nature, prev?.nature, ...(natureOrder.get(id) || []), ...kn.natures.keys()].filter(Boolean);
      const nat = pref.map(canonicalNatureName).find((n) => {
        const sub = kn.natures.get(n);
        return sub && sub.keys.includes(1) && FLAT.every(x => sub.dom[x].includes(1));
      });
      if (!nat) return null;
      const sub = kn.natures.get(nat);
      const aim = aimFor(sub, prev);
      const sp = heldSpread(sub, id, aim) || closestSpread(sub, aim);
      return sp ? { ...sp, nature: nat } : null;
    }
    const aim = aimFor(kn, prev);
    return heldSpread(kn, id, aim) || closestSpread(kn, aim);
  };
  const repairOrders = (targetPicks, orderList) => {
    if (ordersAllow(targetPicks)) return;
    const rules = [...orders.values()];
    const counts = new Map(orderList.map(([s, i]) => [`p${s + 1}:${i}`, spreadsLeft(knowledge.get(`p${s + 1}:${i}`))]));
    const ranked = orderList.slice().sort((a, b) => {
      const ia = `p${a[0] + 1}:${a[1]}`;
      const ib = `p${b[0] + 1}:${b[1]}`;
      return Number(held.has(ib)) - Number(held.has(ia)) || counts.get(ia) - counts.get(ib);
    });
    let cond = cloneKnowledge(knowledge);
    for (const [k, [s, i]] of ranked.entries()) {
      const id = `p${s + 1}:${i}`;
      const kn = cond.get(id);
      const pick = guessWithNature(kn, id, picks[s][i]);
      if (!pick) continue;
      targetPicks[s][i] = pick;
      const step = cloneKnowledge(cond);
      pinKnowledge(step.get(id), pick);
      if (orderSpeeds(step, rules)) {
        for (const rem of ranked.slice(k + 1)) tighten(step.get(`p${rem[0] + 1}:${rem[1]}`));
      }
      if (!ranked.slice(k + 1).some(([s2, i2]) => emptied(step.get(`p${s2 + 1}:${i2}`)))) cond = step;
    }
  };
  // Every guess a round has rebuilt from.
  const visited = new Set();
  // The first mix of two guesses no round has rebuilt from: each Pokemon of
  // `order` that differs takes its spread from `a` or `b`, then each stat that
  // differs its value from one or the other, fewest taken from `b` first.
  const mixOf = async (a, b, order, verifiedTurn = 0) => {
    const allowed = (m, list) => list.every(([s, i]) => containsSpread(knowledge.get(`p${s + 1}:${i}`), m[s][i], m[s][i].nature)) && ordersAllow(m);
    const label = ([s, i]) => sets[s][i].name || sets[s][i].species;
    const differ = order.filter(([s, i]) => !sameGuess(a[s][i], b[s][i]));
    const byCount = n => [...Array(2 ** n).keys()].slice(1, -1).sort((x, y) => bits(x) - bits(y) || x - y);
    const bits = x => { let c = 0; for (; x; x &= x - 1) c++; return c; };
    const cands = [];
    if (differ.length > 1 && differ.length <= 6) {
      for (const mask of byCount(differ.length)) {
        const m = a.map(team => team.map(e => ({ ...e })));
        differ.forEach(([s, i], j) => { if (mask & (1 << j)) m[s][i] = { ...b[s][i] }; });
        if (!visited.has(signature(m)) && allowed(m, differ)) {
          cands.push({ picks: m, what: differ.map((d, j) => `${label(d)} from the ${mask & (1 << j) ? 'last' : 'new'}`).join(', ') });
          if (cands.length >= 16) break;
        }
      }
    }
    if (cands.length < 16) {
      const cells = differ.flatMap(([s, i]) => STAT_IDS.filter(x => a[s][i][x] !== b[s][i][x]).map(x => [s, i, x]));
      if (cells.length > 1 && cells.length <= 10) {
        for (const mask of byCount(cells.length)) {
          const m = a.map(team => team.map(e => ({ ...e })));
          cells.forEach(([s, i, x], j) => { if (mask & (1 << j)) m[s][i][x] = b[s][i][x]; });
          if (!visited.has(signature(m)) && allowed(m, differ)) {
            const taken = cells.filter((_, j) => mask & (1 << j)).map(([s, i, x]) => `${label([s, i])}'s ${x} ${b[s][i][x]}`);
            cands.push({ picks: m, what: `${taken.join(', ')} from the last` });
            if (cands.length >= 16) break;
          }
        }
      }
    }
    if (cands.length <= 1 || !(verifiedTurn >= 1) || !built?.inputLog) return cands[0] || null;
    const wantTurns = splitTurns(cutAt(verifiedTurn).filter(l => typeof l === 'string'));
    let best = cands[0];
    let bestScore = null;
    for (const cand of cands) {
      if (overBudget()) break;
      const simLines = await replayWith(built.inputLog, packOf(cand.picks), verifiedTurn, channel);
      const sc = scoreSimLines(simLines, wantTurns);
      if (!bestScore || betterSimScore(sc, bestScore) < 0) {
        best = cand;
        bestScore = sc;
        if (sc[0] === Infinity) break;
      }
    }
    return best;
  };
  if (playback) {
    Object.assign(work, playback.work);
    if (!playback.finalOnly) rounds = work.rounds = 1 + (playback.work.rounds || 0);
    for (const limit of built.cost.limits) limits.add(limit);
    if (!built.report.complete) stop = playback.capped ? 'trialTeams' : 'searches';
  }
  while (!playback && stalled < maxRounds && rounds < 4 * maxRounds && (!rounds || !overBudget())) {
    rounds++;
    work.rounds++;
    visited.add(signature(picks));
    const packedTeams = packOf(picks);
    const searchStart = Date.now();
    const resample = budgets[level].resample || 0;
    roundSample = resample ? sampleSeed + (++resamples) : activeSample;
    roundSeed = roundSample === activeSample ? seed : sampler(roundSample ^ 0x5eed).seed();
    const validPins = !resample && pins && (!pins.seed || pins.seed === roundSeed) ? pins : null;
    const roundExact = validPins ? exact : null;
    const forcedNow = built?.forced ?? forced;
    const rebuildWith = async (budget, limits, prefer = built) => counted(await reconstruct({
      formatid, packedTeams, playerNames, observed, channel, exact: roundExact, forced: forcedNow,
      preferredChoice: preferredChoice(prefer),
      seed: roundSeed,
      pins: validPins,
      sampleSeed: roundSample,
      maxProbes: budget.maxProbes,
      maxBacktracks: budget.maxBacktracks,
      lookahead: readsAhead,
      threads,
      deadline,
      ...limits,
    }), false, roundExact);
    const rebuildAt = async lvl => {
      const budget = budgets[lvl];
      const first = await rebuildWith(budget, searchAt(budget));
      if (!openSheet || lvl > 1 || first.report.complete || overBudget()) return first;
      const diff = first.report.diffs[0];
      if (switchReading(diff, first)) return first;
      // A new HP amount is useful evidence for a new guess. A different
      // action may simply mean we did not walk far enough through the
      // invisible choices. Give that turn the ordinary search before the
      // picker or fallback spends a round changing spreads to fit it.
      if (diff && sameButHp(diff.expected, diff.actual) && (!reached || past(reachOf(first), reached))) return first;
      const refusal = diff?.expected?.startsWith('|cant|') && diff.actual?.startsWith('|move|');
      if (!lvl && (refusal || !reached || past(reachOf(first), reached))) {
        if (diff?.expected?.startsWith('|switch|') && diff.actual?.startsWith('|switch|') &&
            diff.expected.split('|')[2]?.slice(0, 3) !== diff.actual.split('|')[2]?.slice(0, 3)) return first;
        const actor = line => /^\|(?:move|cant)\|(p[12][a-d]):/.exec(line)?.[1];
        const a = actor(diff?.expected), b = actor(diff?.actual);
        if (a && b && a !== b) return first;
      }
      if (!first.report.limits.some(l => ['probes', 'variants', 'dieBacktracks', 'redrawProbes'].includes(l))) return first;
      const tried = await rebuildWith({ ...budget, maxProbes: Math.min(maxProbes, (lvl ? 256 : 150) * S) },
        { ...searchLimits, redrawBudget: 48 * S }, first);
      count('rounds retried for an unresolved choice or die');
      return past(reachOf(first), reachOf(tried)) ? first : tried;
    };
    // Under a floor alone - no round of this guess has stalled - the cheapest
    // search goes first, and the floor's only when it gets no further than
    // the last round: the floor is there for the dice of a turn that needed
    // more, which a guess drawing as many dice before it finds handed on.
    // Paid every round, one hard turn made each later one cost tenfold.
    const reachOf = b => (b.report.complete ? [Infinity, Infinity] : [b.report.diffs[0]?.turn ?? -1, b.report.diffs[0]?.index ?? -1]);
    if (level > 0 && level === floor && !resample && reached && !afterFallback) {
      built = await rebuildAt(0);
      if (built.report.complete || past(reachOf(built), reached)) count('rounds past the last on the cheapest search, under a floor');
      else {
        count('rounds searched again at the floor');
        built = await rebuildAt(level);
      }
    } else {
      // Older recordings saved the winning guesses without their dice.
      // Give that known play the second search budget to recover them.
      built = await rebuildAt(pinPrior && rounds === 1 && !options.pinDice ? 1 : level);
    }
    let preparedHint = null;
    if (openSheet && readsAhead && start === 'default' && !wide && !widest && !pin && !level &&
        !held.size && !afterFallback) {
      for (let n = 0; n < 4 && !overBudget(); n++) {
        const diff = built.report.diffs[0];
        const ahead = built.ahead;
        if (!ahead?.hints || !diff || !sameButHp(diff.expected, diff.actual) || ahead.through < diff.turn) break;
        // A hit that read the bench can still suggest a roll for the
        // party this play chose. The suggestion has its own lookahead
        // cache. The strict replay below still allows every party.
        const fixedParty = partyHint || built.partyReads?.includes(diff.turn);
        work.passes++;
        const cond = cloneKnowledge(knowledge);
        const options = {
          inputLog: ahead.inputLog, observed: lines, channel, cache: passCache(ahead),
          simCache, lenient: true, fixedParty,
        };
        preparedHint = await evidencePass({ ...options, knowledge: cond, guide: true });
        const ask = preparedHint.guideGuess || (async (trial, rolls) => {
          if (overBudget()) return null;
          work.passes++;
          count('lookahead guesses read without a trace');
          const pass = await evidencePass({ ...options, knowledge: trial, guide: rolls ? 'rolls' : false });
          return rolls ? pass.rolls : pass.recs;
        });
        const hint = await followHint(preparedHint, ask);
        if (!hint || overBudget()) { count('lookaheads without a joint guess'); break; }
        const attempt = counted(await reconstruct({
          formatid, packedTeams: packOf(hint.trial), playerNames, observed, channel, forced: forcedNow,
          seed: roundSeed, sampleSeed: roundSample, pins: hint.given, threads, deadline, lookahead: true,
          ...budgets[0], ...searchAt(budgets[0]),
        }));
        if (!past(reachOf(attempt), reachOf(built))) { count('lookahead guesses that stalled'); break; }
        count('lookahead guesses that advanced');
        if (fixedParty) count('party lookahead guesses that advanced');
        preparedHint = null;
        built = attempt;
        picks = hint.trial;
        visited.add(signature(picks));
        exact = pins = null;
        if (built.report.complete) break;
      }
    }
    afterFallback = false;
    const diff = built.report.diffs[0];
    const at = built.report.complete ? [Infinity, Infinity] : [diff?.turn ?? -1, diff?.index ?? -1];
    if (roundSample !== activeSample && (!reached || past(at, reached))) {
      activeSample = roundSample;
      seed = roundSeed;
    }
    // A harder search that got a turn further is not kept for the turns after
    // it: each later turn starts again at the cheapest level, and climbs only
    // if a round of it gets no further. Kept, one turn needing a wider search
    // made every later round pay for it.
    reached = at;
    const advanced = !deepest || past(at, deepest);
    if (advanced) deepest = at;
    else stalled++;
    onProgress(`round ${rounds}${level ? ` (search ${level + 1})` : ''}, ${((Date.now() - searchStart) / 1000).toFixed(1)}s: ${built.report.complete ? 'the whole log reproduces'
      : `reproduces through turn ${built.report.verifiedThroughTurn} - wanted ${diff?.expected}, got ${diff?.actual}`}`);
    if (built.report.complete && (!pinPrior || sameSpread(evOf(picks, pin.id), pin.evs))) {
      pinVerified = true;
      break;
    }
    // Spend at most one picker round here. On any failure the regular
    // search starts with its original knowledge, choices and budgets.
    if (pinPrior && (rounds > 1 || !built.report.complete || overBudget())) return null;
    if (overBudget()) { stop = Date.now() >= deadline ? 'deadline' : 'eventCap'; break; }

    const cache = passCache(built);
    if (pinPrior) pinScaffold = { inputLog: built.inputLog, cache };
    const evidenceStart = Date.now();
    const passesBefore = work.passes;
    evidenceTurn = Math.max(evidenceTurn, diff?.turn ?? 0);
    const { seen, lent: lentNow, partners, passes: read, scaffoldOrders, cutoffSpeeds, noTrace } = await settle(built.inputLog, knowledge, cache, false, true, [], Infinity, 'round');
    lent = lentNow;
    // A guess picker's settle after pinning a Pokemon narrows the others
    // through what shares a hit or an HP with it (`partners`, from this
    // round's evidence), and with both sides guessed through a speed order
    // too. A Pokemon with no such partner left unpinned has its settle left
    // out. With one side guessed, on 2026-11-28's full tier none of the
    // ~4,800 such settles moved anything. With both, counting partners by hits
    // alone moved guesses; with orders counted too, on 2026-11-30's spectator
    // cases 5,340 of ~39,000 settles were left out and no guess, round or
    // spread changed. The guess is proved at the leaf on every hit anyway,
    // so a pick's settle reads the evidence once and does not go on to where
    // nothing moves: on 2026-12-01's spectator cases that left out a quarter
    // of the evidence passes, with no spread changed and the same rounds in
    // all but 11 of 392.
    const loneIn = (id, map) => {
      if (partyHint && steered) return false;
      const open = o => o !== id && map.get(o) && !map.get(o).known && spreadsLeft(map.get(o)) > 1;
      if ((partners?.get(id) || []).some(open)) return false;
      if (oneSide) return true;
      for (const o of [...orders.values(), ...keep]) {
        if ((o.fast === id && open(o.slow)) || (o.slow === id && open(o.fast))) return false;
      }
      return true;
    };
    if ((pin || sets.some((team, s) => !known?.[s] && team.some(x => x?.boxes)))
      && [...knowledge.values()].some(kn => !kn.known && emptied(kn))) {
      stop = 'impossible';
      emptiedIds = [...knowledge].filter(([, kn]) => !kn.known && emptied(kn)).map(([id]) => id);
      break;
    }
    for (const [id, hn] of [...heldNature]) {
      const sub = knowledge.get(id)?.natures?.get(canonicalNatureName(hn.nature));
      if (!sub || emptied(sub)) heldNature.delete(id);
    }
    // A round that stops on an HP figure leaves the turns after it unread,
    // though the rebuild played on through them (its best effort). Read on
    // past every line that differs only in an HP figure, up to the first that
    // differs in anything else, the next guess is picked to fit those hits
    // too, and one round settles what took one round per hit. That reading
    // stands on HP the real battle did not, so it only steers the guess: what
    // is still possible is never narrowed by it, and the guess is still proved
    // on the verified turns alone.
    // The party the rebuild chose can guide guesses immediately. A
    // verified pass still has to allow every possible party and order.
    if (openSheet && readsAhead && start === 'default' && !wide && !widest &&
        built.partyReads?.includes(diff?.turn)) partyHint = true;
    const hint = await lookahead(diff, preparedHint);
    for (const [id, coords] of [...held]) {
      const kn = knowledge.get(id);
      if (!kn) continue;
      for (const [stat, { value }] of [...coords]) {
        if (emptied(restrictKnowledge(kn, stat, value))) coords.delete(stat);
      }
      if (!coords.size) held.delete(id);
    }

    const ordered = new Set([...orders.values()].flatMap(o => [o.fast, o.slow]));
    const order = [];
    for (const [s, team] of sets.entries()) {
      if (known[s]) continue;
      for (const i of team.keys()) {
        const id = `p${s + 1}:${i}`;
        if (seen.has(id) || ordered.has(id) || !containsSpread(knowledge.get(id), picks[s][i], picks[s][i].nature)
          || (openSheet && hint && !containsSpread(hint.get(id), picks[s][i]))) order.push([s, i]);
      }
    }
    const lentIds = new Set([...lent.entries()].flatMap(([k, ls]) => (ls.length ? [k, ...ls] : [])));
    const unconstrained = new Set(order.map(([s, i]) => `p${s + 1}:${i}`).filter(id =>
      !ordered.has(id) && !lentIds.has(id) && spreadsLeft(knowledge.get(id)) === spreadsLeft(blank.get(id))));
    const baseOrder = [
      ...order.filter(([s, i]) => !unconstrained.has(`p${s + 1}:${i}`)),
      ...order.filter(([s, i]) => unconstrained.has(`p${s + 1}:${i}`)),
    ];
    const byHeld = list => (list.some(([s, i]) => hasHeldSpe(`p${s + 1}:${i}`))
      ? list.slice().sort((a, b) => Number(hasHeldSpe(`p${b[0] + 1}:${b[1]}`)) - Number(hasHeldSpe(`p${a[0] + 1}:${a[1]}`)))
      : list.slice());
    let next = picks.map(team => team.map(e => ({ ...e })));
    const repeat = openSheet && !wide && !widest && !advanced && failed.has(markOf(diff));
    // Without a trace every pin can replay the entire log several times.
    // Try two walks before changing the guess. The wide search still has
    // the full allowance, and the final pass never uses the picker budget.
    const short = noTrace && openSheet && !oneSide && !wide && !widest && start === 'default';
    const tryBudget = (short ? Math.max(16, 2 * order.length)
      : Math.max(32, (repeat ? 4 : 16) * order.length)) * S * W;
    let tries = tryBudget;
    let checks = 128 * S * W;
    const hintCounts = partyHint && hint
      ? new Map(baseOrder.map(([s, i]) => [`${s}:${i}`, spreadsLeft(hint.get(`p${s + 1}:${i}`))]))
      : null;
    if (hintCounts) {
      baseOrder.sort(([s, i], [p, j]) => hintCounts.get(`${s}:${i}`) - hintCounts.get(`${p}:${j}`));
    }
    const seq = byHeld(baseOrder);
    // Through a run of hits the same defender has to fit every displayed
    // HP. Its individual defences may still span the whole range while
    // only a few pairings with the attacker's stat fit the entire run.
    // Pick that key first so its rows guide all the attackers at once.
    let repeatedTarget = null;
    if (openSheet && !oneSide && !wide && !widest && start === 'default' && diff?.expected?.startsWith('|-damage|')) {
      const who = diff.expected.split('|')[2];
      const turn = splitTurns(lines)[diff.turn] || [];
      if (turn.filter(l => l.startsWith(`|-damage|${who}|`)).length > 1) {
        const index = seq.findIndex(([s, i]) => who.startsWith(`p${s + 1}`) && identName(who) === (sets[s][i].name || sets[s][i].species));
        if (index >= 0) {
          const [s, i] = seq[index];
          repeatedTarget = `p${s + 1}:${i}`;
          seq.unshift(...seq.splice(index, 1));
        }
      }
    }
    const blocked = new Map();
    const isDead = map => [...map.values()].some(kn => !kn.known && emptied(kn));
    const blocks = (map, n) => {
      for (const [s2, i2] of seq.slice(n > 0 ? n : 1)) {
        if (emptied(map.get(`p${s2 + 1}:${i2}`))) blocked.set(`${s2}:${i2}`, (blocked.get(`${s2}:${i2}`) || 0) + 1);
      }
      return seq.some(([s2, i2]) => emptied(map.get(`p${s2 + 1}:${i2}`)));
    };
    // The projected ranges of a lookahead lose how the candidates depend on
    // one another. Read the same scaffold after pinning a guess, with its own
    // cache: neither these cuts nor its party choice are evidence.
    const aheadCache = partyHint && hint ? passCache(built.ahead || built) : null;
    const settlePicker = (cond, beforeTurn, who, onePass = false) => (
      aheadCache && steered && beforeTurn === Infinity
        ? settle(built.ahead?.inputLog || built.inputLog, cond, aheadCache, false, false, keep, Infinity, who, true, true)
        : settle(built.inputLog, cond, cache, false, false, keep, beforeTurn, who, false, onePass)
    );
    let batch = false;
    let reserve = 0;
    const choose = async (n, cond, beforeTurn = Infinity, preferPrev = null) => {
      if (n === seq.length) {
        tries--;
        work.passes++;
        const proof = await evidencePass({ inputLog: built.inputLog, observed: lines, channel, knowledge: cond, cache, simCache, exact: true, beforeTurn, hidden });
        return proof.exact ? { ...proof, beforeTurn } : null;
      }
      const [s, i] = seq[n];
      const id = `p${s + 1}:${i}`;
      const kn = cond.get(id);
      if (spreadsLeft(kn) === 1) {
        const only = closestSpread(kn, picks[s][i]);
        if (!only) return null;
        const pinnedCond = cloneKnowledge(cond);
        pinKnowledge(pinnedCond.get(id), only);
        const found = await choose(n + 1, pinnedCond, beforeTurn, preferPrev);
        if (found) next[s][i] = only;
        return found;
      }
      const evKn = knowledge.get(id);
      const tried = [];
      const byKey = new Map();
      // The key's own settle (`settleKeys`): what the evidence leaves under
      // the key, so the pick on it is drawn from that.
      const settleKey = async (entry) => {
        tries--;
        const settled = loneIn(id, entry.keyed) ? (count('picker key settles left out, nothing shares a hit'), { passes: 1 }) : await settlePicker(entry.keyed, beforeTurn, 'picker key');
        if (!settled.passes) tries++;
        entry.flatFixed = FLAT.every(x => aliveOf(entry.pinned.dom[x]).length === 1);
        entry.blocked = blocks(entry.keyed, n) || isDead(entry.keyed);
      };
      const keptOrders = beforeTurn < Infinity ? keep.filter(o => !(o.turn >= beforeTurn)) : keep;
      if (kn.natures) {
        const pref = [heldNature.get(id)?.nature, picks[s][i]?.nature, ...(natureOrder.get(id) || []), ...kn.natures.keys()].filter(Boolean);
        const candNatures = [...new Set(pref.map(canonicalNatureName))].filter((nat) => {
          const sub = kn.natures.get(nat);
          return sub && sub.keys.includes(1) && FLAT.every(x => sub.dom[x].includes(1));
        });
        for (const [ni, nat] of candNatures.entries()) {
          const baseSub = kn.natures.get(nat);
          const evSub = evKn.natures?.get(nat) || evKn;
          const heldPass = (!heldNature.has(id) || canonicalNatureName(heldNature.get(id).nature) === nat) ? constrainHeld(baseSub, id) : { kn: baseSub, active: null };
          const subPasses = heldPass.active ? [[heldPass.kn, heldPass.active], [baseSub, null]] : [[baseSub, null]];
          for (const [subKn, activeHeld] of subPasses) {
            const triedAims = [];
            const mid = aimFor(subKn, picks[s][i]);
            if (keptOrders.length && !evSub.dom.spe.includes(0) && subKn.dom.spe[picks[s][i].spe]) mid.spe = picks[s][i].spe;
            const withHeldAim = (a) => {
              if (!activeHeld) return a;
              const copy = { ...a };
              for (const [st, val] of activeHeld) copy[st] = val;
              return copy;
            };
            const core = preferPrev?.(id) && picks[s][i]?.nature === nat ? [picks[s][i], mid] : [mid, picks[s][i]];
            const aims = (ni === 0
              ? [...core, aimFor(subKn, picks[s][i], 0.25), aimFor(subKn, picks[s][i], 0.75)]
              : core
            ).map(withHeldAim);
            for (const aim of aims) {
              if (overBudget()) { markBudgetLimit(); return null; }
              if (triedAims.some(a => sameSpread(a, aim))) continue;
              triedAims.push(aim);
              if (tries <= 0 || checks <= 0) { limits.add('guessTries'); return null; }
              checks--;
              const first = closestSpread(subKn, aim);
              if (!first) continue;
              const k = keyOf(first.hp, first.def, first.spd);
              const entryKey = `${nat}|${activeHeld ? 'h' : 'f'}|${k}`;
              let entry = byKey.get(entryKey);
              if (!entry) {
                const keyed = cloneKnowledge(cond);
                const pinned = cloneKnowledge(new Map([['x', subKn]])).get('x');
                pinned.nature = nat;
                pinned.keys.fill(0);
                pinned.keys[k] = 1;
                keyed.set(id, pinned);
                if (tighten(pinned) && orderSpeeds(keyed, [...orders.values(), ...keptOrders])) {
                  for (const [oid, okn] of keyed) if (oid !== id && !okn.known) tighten(okn);
                }
                if (emptied(pinned) || blocks(keyed, n) || isDead(keyed)) {
                  entry = { keyed, pinned, flatFixed: false, blocked: true };
                  byKey.set(entryKey, entry);
                  continue;
                }
                // Not settled, but after a picker found nothing without: the
                // pick on this key settles, and reads the key with it (see the
                // other kind of Pokemon below).
                entry = { keyed, pinned, flatFixed: false, blocked: blocks(keyed, n) || isDead(keyed) };
                if (settleKeys) await settleKey(entry);
                byKey.set(entryKey, entry);
              }
              if (entry.blocked) continue;
              const rawPick = closestSpread(entry.pinned, aim);
              if (!rawPick) continue;
              const pick = { ...rawPick, nature: nat };
              if (tried.some(t => sameGuess(t, pick))) continue;
              tried.push(pick);
              const narrowed = cloneKnowledge(entry.keyed);
              pinKnowledge(narrowed.get(id), pick);
              if (n < seq.length - 1 && !entry.flatFixed) {
                if (orderSpeeds(narrowed, [...orders.values(), ...keptOrders])) {
                  for (const [oid, okn] of narrowed) if (oid !== id && !okn.known) tighten(okn);
                }
                if (blocks(narrowed, n) || isDead(narrowed)) continue;
                tries--;
                const settled = loneIn(id, narrowed) ? (count('picker pick settles left out, nothing shares a hit'), { passes: 1 }) : await settlePicker(narrowed, beforeTurn, 'picker pick', true);
                if (!settled.passes) tries++;
                if (blocks(narrowed, n) || isDead(narrowed)) continue;
              }
              const found = await choose(n + 1, narrowed, beforeTurn, preferPrev);
              if (found) { next[s][i] = pick; return found; }
            }
          }
        }
        return null;
      }
      const heldPass = constrainHeld(kn, id);
      const passesForId = heldPass.active ? [[heldPass.kn, heldPass.active], [kn, null]] : [[kn, null]];
      for (const [curKn, activeHeld] of passesForId) {
        const triedAims = [];
        const mid = aimFor(curKn, picks[s][i]);
        if (id === repeatedTarget && beforeTurn === Infinity) {
          // aimFor normally keeps the old value on an untouched axis.
          // Explore the middle as well. closestSpread still fits the
          // entire spread to the actual surviving keys and point budget.
          const { values } = valuesOfKnowledge(curKn);
          for (const [stat, other] of [['def', 'spd'], ['spd', 'def']]) {
            if (!values[stat].includes(0)) mid[stat] = Math.min(SPAN >> 1, BUDGET - mid.hp - mid[other]);
          }
        }
        if (keptOrders.length && !evKn.dom.spe.includes(0) && curKn.dom.spe[picks[s][i].spe]) mid.spe = picks[s][i].spe;
        const withHeldAim = (a) => {
          if (!activeHeld) return a;
          const copy = { ...a };
          for (const [st, val] of activeHeld) copy[st] = val;
          return copy;
        };
        const core = preferPrev?.(id) ? [picks[s][i], mid] : [mid, picks[s][i]];
        // Most guesses succeed on the first aim. The four others each
        // scan every HP / defence key, so form them only on backtracking.
        for (const goal of [...core, 0.25, 0.75, 0, 1]) {
          if ((batch && triedAims.length) || (reserve && tries <= reserve)) return null;
          if (overBudget()) { markBudgetLimit(); return null; }
          const aim = withHeldAim(typeof goal === 'number' ? aimFor(curKn, picks[s][i], goal) : goal);
          if (triedAims.some(a => sameSpread(a, aim))) continue;
          triedAims.push(aim);
          if (tries <= 0 || checks <= 0) { limits.add('guessTries'); return null; }
          checks--;
          const first = closestSpread(curKn, aim);
          if (!first) continue;
          const k = keyOf(first.hp, first.def, first.spd);
          const cacheKey = `${activeHeld ? 'h' : 'f'}|${k}`;
          let entry = byKey.get(cacheKey);
          if (!entry) {
            if (!activeHeld && curKn.keys.indexOf(1) === k && !curKn.keys.includes(1, k + 1)) {
              entry = { keyed: cond, pinned: curKn, flatFixed: FLAT.every(x => aliveOf(curKn.dom[x]).length === 1), blocked: false };
            } else {
              const keyed = cloneKnowledge(cond);
              if (activeHeld) keyed.set(id, cloneKnowledge(new Map([[id, curKn]])).get(id));
              const pinned = keyed.get(id);
              pinned.keys.fill(0);
              pinned.keys[k] = 1;
              if (tighten(pinned) && orderSpeeds(keyed, [...orders.values(), ...keptOrders])) {
                for (const [oid, okn] of keyed) if (oid !== id && !okn.known) tighten(okn);
              }
              if (emptied(pinned) || blocks(keyed, n) || isDead(keyed)) {
                entry = { keyed, pinned, flatFixed: false, blocked: true };
                byKey.set(cacheKey, entry);
                continue;
              }
              // A key is not settled on its own: the pick on it settles, in
              // one pass, and reads the key with it. Of ~22,000 key settles on
              // 2026-11-30's spectator cases two thirds moved nothing, and
              // leaving them all out took a third of the evidence passes with
              // no spread changed and the same rounds but in 7 cases. Once a
              // picker finds no guess that way, keys are settled again
              // (`settleKeys`): a pick drawn from the key as pinned can be
              // blocked every time where one drawn from what the evidence
              // leaves under it is not.
              entry = { keyed, pinned, flatFixed: false, blocked: blocks(keyed, n) || isDead(keyed) };
              if (!batch && settleKeys) await settleKey(entry);
            }
            byKey.set(cacheKey, entry);
          }
          if (entry.blocked) continue;
          const pick = closestSpread(entry.pinned, aim);
          if (!pick || tried.some(t => sameSpread(t, pick))) continue;
          tried.push(pick);
          const narrowed = cloneKnowledge(entry.keyed);
          pinKnowledge(narrowed.get(id), pick);
          if (n < seq.length - 1 && !entry.flatFixed) {
            if (orderSpeeds(narrowed, [...orders.values(), ...keptOrders])) {
              for (const [oid, okn] of narrowed) if (oid !== id && !okn.known) tighten(okn);
            }
            if (blocks(narrowed, n) || isDead(narrowed)) continue;
            tries--;
            const defer = batch ? s === seq[n + 1][0] : loneIn(id, narrowed);
            const settled = defer ? (count(batch ? 'picker settles batched' : 'picker pick settles left out, nothing shares a hit'), { passes: 1 }) : await settlePicker(narrowed, beforeTurn, 'picker pick', true);
            if (!settled.passes) tries++;
            if (blocks(narrowed, n) || isDead(narrowed)) continue;
          }
          const found = await choose(n + 1, narrowed, beforeTurn, preferPrev);
          if (found) { next[s][i] = pick; return found; }
        }
      }
      return null;
    };

    const mark = markOf(diff);
    let keep = advanced && !failed.has(mark) ? scaffoldOrders : [];
    let steered = !!hint;
    const within = (beforeTurn = Infinity) => {
      const cond = cloneKnowledge(steered && beforeTurn === Infinity ? hint : knowledge);
      const activeKeep = beforeTurn < Infinity ? keep.filter(o => !(o.turn >= beforeTurn)) : keep;
      if (activeKeep.length) {
        orderSpeeds(cond, [...orders.values(), ...activeKeep]);
        for (const kn of cond.values()) tighten(kn);
        const losesHeld = [...held].some(([id, coords]) => coords.size && cond.has(id) && !holdsIn(cond.get(id), coords))
          || [...heldNature].some(([id, hn]) => {
            const sub = cond.get(id)?.natures?.get(canonicalNatureName(hn.nature));
            return cond.get(id)?.natures && (!sub || emptied(sub));
          });
        if (losesHeld || [...cond.values()].some(emptied)) { keep = []; return cloneKnowledge(steered && beforeTurn === Infinity ? hint : knowledge); }
      }
      return cond;
    };
    const pickGuessesOnce = async (beforeTurn, preferPrev) => {
      // Avoid spending every trial on the last few slots under one
      // guess for the first. After two walks' worth of failed pins,
      // put the most constrained Pokemon first and let its hits steer
      // the rest. No pin survives a change of order.
      const cond = within(beforeTurn);
      if (openSheet && !oneSide && !partyHint && !wide && !widest && seq.length >= 3) {
        reserve = Math.max(0, tries - Math.max(12, 2 * seq.length));
      }
      let found = await choose(0, cond, beforeTurn, preferPrev);
      if (!found && reserve && tries <= reserve && tries > 0 && checks > 0 && !overBudget()) {
        reserve = 0;
        const weight = new Map(seq.map(([s, i]) => {
          const id = `p${s + 1}:${i}`;
          const size = spreadsLeft(cond.get(id));
          return [id, size === 1 ? Infinity : size];
        }));
        seq.sort(([s, i], [p, j]) => weight.get(`p${s + 1}:${i}`) - weight.get(`p${p + 1}:${j}`));
        blocked.clear();
        found = await choose(0, within(beforeTurn), beforeTurn, preferPrev);
        count(found ? 'picker reversed a block by spread count' : 'picker blocked after reordering by spread count');
      }
      reserve = 0;
      const moved = new Set();
      while (!found && tries > 0 && checks > 0 && !overBudget()) {
        const key = [...blocked].filter(([k]) => !moved.has(k)).sort((a, b) => b[1] - a[1])[0]?.[0];
        if (key === undefined) break;
        moved.add(key);
        blocked.clear();
        seq.unshift(...seq.splice(seq.findIndex(([s, i]) => `${s}:${i}` === key), 1));
        found = await choose(0, within(beforeTurn), beforeTurn, preferPrev);
      }
      return found;
    };
    // A picker that finds no guess without key settles looks again with them,
    // its budget anew, and every picker after it in this inference settles keys.
    const pickGuesses = async (beforeTurn = Infinity, preferPrev = null) => {
      const found = await pickGuessesOnce(beforeTurn, preferPrev);
      if (found || settleKeys || overBudget()) return found;
      settleKeys = true;
      count('picker settles keys from here on, none found without');
      tries = tryBudget;
      checks = 128 * S * W;
      blocked.clear();
      return pickGuessesOnce(beforeTurn, preferPrev);
    };
    // First try pinning several team-mates together. Speed orders still
    // propagate on every pick. The other side reads all these hits at
    // once, and the leaf must pass the same exact evidence check. If the
    // choices did depend on one another, start the ordinary picker afresh.
    let proof = null;
    if (openSheet && !oneSide && !partyHint && seq.length >= 3) {
      batch = true;
      proof = await choose(0, within());
      batch = false;
      count(proof ? 'picker team guesses proved' : 'picker team guesses needing individual settles');
      tries = tryBudget;
      checks = 128 * S * W;
      blocked.clear();
    }
    if (!proof) proof = await pickGuesses();
    if (pinPrior && (!proof || !sameSpread(evOf(next, pin.id), pin.evs))) return null;
    if (steered) {
      count(proof ? 'guesses steered by a lookahead' : 'lookaheads no proved guess fits');
      if (!proof) {
        steered = false;
        next = picks.map(team => team.map(e => ({ ...e })));
        tries = tryBudget;
        checks = 128 * S * W;
        seq.splice(0, seq.length, ...byHeld(baseOrder));
        blocked.clear();
        proof = await pickGuesses();
      }
    }
    const isUnchanged = () => next.every((team, s) => team.every((e, i) => sameGuess(e, picks[s][i])));
    if (keep.length && !overBudget() && (!proof
      || ((isUnchanged() || visited.has(signature(next))) && (failed.has(mark) || !built.report.limits.length)))) {
      keep = [];
      next = picks.map(team => team.map(e => ({ ...e })));
      tries = tryBudget;
      checks = 128 * S * W;
      seq.splice(0, seq.length, ...byHeld(baseOrder));
      blocked.clear();
      proof = await pickGuesses();
    }
    const failTurn = diff?.turn ?? 0;
    const onFailingTurn = (() => {
      if (!(failTurn >= 1)) return new Set();
      const turns = splitTurns(lines);
      const stood = new Map();
      for (const l of turns.slice(0, failTurn).flat()) {
        const [, kind, ident] = String(l).split('|');
        if (['switch', 'drag', 'replace'].includes(kind) && /^p[1-4][a-d]: /.test(ident || '')) stood.set(ident.slice(0, 3), `|switch|${ident}`);
      }
      const out = new Set();
      for (const line of [...(turns[failTurn] || []), ...stood.values()]) {
        for (const part of String(line || '').split('|')) {
          const m = /^(?:\[\w+\]\s*)?(p[1-4])[a-d]?: (.+)$/.exec(part.trim());
          if (!m) continue;
          const s = Number(m[1].slice(1)) - 1;
          if (!sets[s] || known[s]) continue;
          for (const [i, set] of sets[s].entries()) {
            if ((set.name || set.species) === m[2]) out.add(`p${s + 1}:${i}`);
          }
        }
      }
      for (const id of [...out]) for (const l of lent.get(id) || []) out.add(l);
      return out;
    })();
    const preferPrev = id => !onFailingTurn.has(id) || failed.has(mark);
    const prefixBudget = Math.max(16, 4 * order.length) * S * W;
    if (!proof && failTurn >= 1) {
      keep = scaffoldOrders.filter(o => !(o.turn >= failTurn));
      next = picks.map(team => team.map(e => ({ ...e })));
      tries = prefixBudget;
      checks = 128 * S * W;
      seq.splice(0, seq.length, ...byHeld(baseOrder));
      blocked.clear();
      proof = await pickGuesses(failTurn, preferPrev);
      if (!proof && keep.length) {
        keep = [];
        next = picks.map(team => team.map(e => ({ ...e })));
        tries = prefixBudget;
        checks = 128 * S * W;
        seq.splice(0, seq.length, ...byHeld(baseOrder));
        blocked.clear();
        proof = await pickGuesses(failTurn, preferPrev);
      }
    }
    if (proof) {
      for (const [s, i] of order) {
        const id = `p${s + 1}:${i}`;
        if (heldNature.has(id) && next[s][i].nature !== heldNature.get(id).nature) heldNature.delete(id);
        const coords = held.get(id);
        if (!coords) continue;
        for (const [stat, { value }] of [...coords]) {
          if (next[s][i][stat] !== value) coords.delete(stat);
        }
        if (!coords.size) held.delete(id);
      }
      const unprovedTurn = (proof.beforeTurn ?? Infinity) < Infinity
        ? ([...proof.exact.entries()].find(([, v]) => v.partial || v.proved !== undefined)?.[0] ?? Infinity)
        : Infinity;
      let maxTurn = Math.min(proof.beforeTurn ?? Infinity, proof.coupled ?? Infinity, unprovedTurn);
      for (const [s, i] of order) {
        if (next[s][i].nature !== picks[s][i].nature && /getNature/.test(String(dex.items.get(sets[s][i].item).onEat || ''))) {
          maxTurn = 0;
        }
      }
      const coupledAt = scaffoldLimit(next, scaffoldOrders, maxTurn);
      exact = clipExactToScaffold(proof.exact, built);
      if (exact && coupledAt < Infinity) {
        for (const k of [...exact.keys()]) if (k >= coupledAt) exact.delete(k);
        if (!exact.size) exact = null;
      }
      pins = exact ? handOn(built, proof.rolls, coupledAt) : null;
    } else {
      if (!advanced) {
        for (const [id, hn] of [...heldNature]) {
          if (rounds > hn.round + 1) heldNature.delete(id);
        }
        for (const [id, coords] of [...held]) {
          for (const [stat, h] of [...coords]) {
            if (rounds > h.round + 1) coords.delete(stat);
          }
          if (!coords.size) held.delete(id);
        }
      }
      for (const [s, i] of order) {
        const id = `p${s + 1}:${i}`;
        const kn = knowledge.get(id);
        if (failTurn >= 1 && !held.has(id) && !heldNature.has(id) && preferPrev(id) && containsSpread(kn, picks[s][i], picks[s][i].nature)) {
          next[s][i] = { ...picks[s][i] };
        } else {
          next[s][i] = guessWithNature(kn, id, picks[s][i]) || next[s][i];
        }
      }
      repairOrders(next, order);
      if (failTurn >= 1) {
        ({ exact, pins } = await certifyPrefix(built, next, scaffoldOrders, failTurn, cache, picks));
      } else {
        exact = null;
        pins = null;
      }
    }
    onProgress(`  evidence and new guesses, ${((Date.now() - evidenceStart) / 1000).toFixed(1)}s, ${work.passes - passesBefore} passes${exact ? `, ${exact.size} turns exact` : ''}${pins ? `, ${Object.keys(pins.subs).length} dice handed on` : ''}`);
    let unchanged = next.every((team, s) => team.every((e, i) => sameGuess(e, picks[s][i])));
    const sameMark = mark !== null && mark === lastMark;
    lastMark = mark;
    const again = failed.has(mark);
    failed.add(mark);
    // At an ambiguous switch, changing the incoming Pokemon can change
    // which HP history the simulator displays. On a repeated mismatch
    // try the other readings before more dice or spread searches. The
    // verified prefix of this reading is still included in the union.
    if (again && switchReading(diff)) { stop = 'switchReading'; break; }
    // Retry from the party-dependent prefix. If the next mismatch is visibly
    // different (such as an effect out of order), start with the whole guess
    // that reached it. Replacing stats can lose the earlier hits it matched.
    const partyPrefix = partyHint && built.partyReads?.some(turn => turn < failTurn);
    const newWitness = openSheet && advanced && !unchanged && exact?.has(failTurn) && !visited.has(signature(next));
    if (!pinPrior && (unchanged || again || ((read < 2 || partyPrefix) && !newWitness))) {
      const rawStart = picks.map((team, s) => team.map((e, i) => (containsSpread(knowledge.get(`p${s + 1}:${i}`), e, e.nature) ? e : next[s][i])));
      const start = partyPrefix && !hpTokenOf(diff?.expected)
        ? picks : !ordersAllow(rawStart) && ordersAllow(next) ? next : rawStart;
      const found = await fallback(seen, start, exact ? { picks: next, exact, pins } : null, cutoffSpeeds);
      if (found) {
        activeSample = roundSample;
        seed = roundSeed;
        for (const [id, coords] of found.held) {
          const map = held.get(id) || new Map();
          for (const [stat, value] of coords) map.set(stat, { value, at, round: rounds });
          if (map.size) held.set(id, map);
        }
        for (const [id, nat] of found.heldNatures || []) {
          heldNature.set(id, { nature: nat, round: rounds });
        }
        picks = found.picks;
        const foundBeforeTurn = found.built
          ? (found.built.report.complete ? Math.max(failTurn, 1) + 1 : found.built.report.diffs[0]?.turn ?? failTurn)
          : 0;
        if (found.built && foundBeforeTurn >= 1 && ordersAllow(found.picks)) {
          const cert = await certifyPrefix(found.built, found.picks, [], foundBeforeTurn, passCache(found.built), found.picks);
          exact = cert.exact;
          if (cert.exact && found.pins) {
            const samePrefix = Object.entries(cert.pins.subs).every(([k, v]) => found.pins.subs[k] === v)
              && Object.keys(found.pins.subs).every(k => !(found.pins.turns[k] < cert.coupledAt) || k in cert.pins.subs);
            pins = samePrefix ? { ...found.pins, proof: cert.pins?.proof } : cert.pins;
          } else {
            pins = found.pins ?? cert.pins;
          }
        } else {
          exact = null;
          pins = found.pins;
        }
        level = Math.max(found.level, floor);
        floor = Math.max(floor, found.level);
        afterFallback = true;
        continue;
      }
    }
    if (unchanged && level + 1 >= budgets.length && (held.size || heldNature.size) && !releasedAt.has(mark)) {
      releasedAt.add(mark);
      held.clear();
      heldNature.clear();
      for (const [s, i] of order) {
        const id = `p${s + 1}:${i}`;
        const kn = knowledge.get(id);
        next[s][i] = guessWithNature(kn, id, picks[s][i]) || next[s][i];
      }
      repairOrders(next, order);
      unchanged = next.every((team, s) => team.every((e, i) => sameGuess(e, picks[s][i])));
      if (!unchanged) {
        exact = null;
        pins = null;
      }
    }
    const revisited = !unchanged && visited.has(signature(next));
    if (unchanged || (revisited && sameMark)) {
      if (++level >= budgets.length) { stop = 'searches'; break; }
    } else if (again || (read < 2 && !newWitness)) {
      level = Math.min(level + 1, budgets.length - 1);
    } else {
      level = floor;
    }
    if (revisited) {
      const mix = await mixOf(next, picks, order, built.report.verifiedThroughTurn);
      if (mix) {
        onProgress(`  back to a guess already tried; mixing it with the last one: ${mix.what}`);
        next = mix.picks;
        ({ exact, pins } = await certifyPrefix(built, next, scaffoldOrders, failTurn, cache, picks));
      }
    }
    picks = next;
  }
  if (pinPrior && !pinVerified) return null;
  // Why the rounds ended: the log reproduces; every search budget was tried on
  // a guess the evidence did not move (`searches`); `maxRounds` rounds got no
  // further (`stalled`); four times that many ran in all (`rounds`); the
  // deadline. Each but the first is a limit.
  if (!stop) {
    stop = built.report.complete ? 'complete' : stalled >= maxRounds ? 'stalled' : rounds >= 4 * maxRounds ? 'rounds' : (Date.now() >= deadline ? 'deadline' : 'eventCap');
  }
  if (stop !== 'complete' && stop !== 'impossible') limits.add(stop);

  // The rounds were conditioned on assumed equipment. The caller takes
  // only candidate inputs, then validates and replays them independently.
  // None of the knowledge, including an empty domain, can travel with them.
  if (proposeOnly) return { built, work };

  // A side with an Illusion user can have sent it in disguised as a teammate,
  // and the line that gives it away can be one only its own Stat Points
  // explain - a Speed no Stat Point of the teammate reaches. The rebuild alone
  // cannot prefer that reading before its Stat Points are narrowed under it,
  // so a battle that did not rebuild is inferred again under each reading of a
  // switch-in as the Illusion user, and the first that rebuilds is kept. The
  // plain reading's search ran out without proving it wrong (audit A50), so
  // every Pokemon also keeps what the plain reading left it.
  const triedReadings = new Map();
  if (built.report.complete) pauseAt = Infinity;
  if (!built.report.complete && readings && !overBudget()) {
    const packed = packOf(picks);
    const given = [...(forced || [])];
    const stays = disguisableStays(formatid, packed, channel, observed, guessed);
    const plainValid = !stays.valid || stays.valid(given);
    const failing = Math.max(built.report.diffs[0]?.turn ?? 0, deepest?.[0] ?? 0) || Infinity;
    for (const { at, turn } of stays) {
      if ((plainValid && turn > failing) || (built.forced || []).includes(at)) continue;
      const nextForced = [...given, at];
      if (stays.canExtend && !stays.canExtend(nextForced)) continue;
      onProgress(`reading the switch-in at line ${at} as the Illusion user`);
      const forcedSets = setsForForced(sets, known, lines, formatid, nextForced, pin?.id, channel);
      const other = absorb(await inferSpreads({
        ...options, sets: forcedSets, forced: nextForced, readings: false, fixedReadings: true,
        readingHint: guessBefore(turn),
      }));
      triedReadings.set([...nextForced].sort((a, b) => a - b).join(','), other);
      if (!other.complete) continue;
      const plainImpossible = [...knowledge.values()].some(kn => !kn.known && emptied(kn));
      if (plainValid && !plainImpossible) {
        // A fixed open reading has already contributed all its prefix
        // constraints to the union below. Replaying a second search on
        // the same reading cannot establish a second identity, and a
        // failure cannot take any of that union away.
        if (openSheet && fixedReadings) {
          triedReadings.set([...given].sort((a, b) => a - b).join(','), { knowledge, orders: [...orders.values()] });
        }
        other.joints = [];
        other.orders = commonOrders(other.orders, [...orders.values()]);
        for (const p of other.pokemon) {
          if (p.known) continue;
          const okn = other.knowledge.get(p.id);
          uniteKnowledge(okn, knowledge.get(p.id));
          tighten(okn);
          Object.assign(p, summarise(okn), { contains: (evs, nature = null) => containsSpread(okn, evs, nature) });
        }
      }
      ahead?.cancel();
      return spareDisguises(Object.assign(other, { work, warnings, lost }), triedReadings);
    }
  }

  const last = built.report.diffs[0];
  const rebuiltPast = at => built.report.complete || (last && (last.turn !== at[0] ? last.turn > at[0] : last.index > at[1]));

  // The final reading starts from what the rounds kept, every spread of it
  // ruled out by a line the battle printed as the replay did: what the whole
  // log rules out on top is the same from there as from nothing, and reading
  // only what is left costs a pass less.
  // With items or abilities the log never showed, the rounds read the evidence
  // under the sets given only: the final reading starts from nothing, reads
  // under every alternative (`hidden`), and takes no order the rounds read.
  // No order or spread read during search can cross this boundary,
  // even when all equipment was shown and hiddenFinal is null.
  const before = finalBefore < Infinity ? Math.min(finalBefore, forcedBefore(lines, built.forced)) : Infinity;
  hidden = hiddenFinal || (before < Infinity ? {} : null);
  // With `sources` it starts from nothing too, so that every line that proves
  // something is recorded, whichever round first read it.
  const final = cloneKnowledge(hidden || sources ? blank : knowledge);
  watched = final;
  wantJoints = joints === true || joints === 'final';
  // The earlier verified scaffold was read under this pin. Its trace
  // belongs to that input alone, even after proving the new witness.
  const finalCache = givenFinalCache || pinScaffold?.cache || passCache(built);
  const finalInput = pinScaffold?.inputLog ?? built.inputLog;
  const skipFinalNow = skipFinal || before === 0 || (!built.report.complete && (finalIfRebuilt || Boolean(focusId && overBudget())));
  const result = skipFinalNow
    ? { events: [], orders: [], checks: [], cutoff: null, seen: new Set(), passes: 0, joints: [], afterFirst: null }
    : await settle(finalInput, final, finalCache, !focusId && !pinPrior, false, [], before, 'final');
  const finalOrderMap = new Map([...(hidden ? [] : orders.values()), ...(result.orders || [])].map(o => [orderKey(o), o]));
  let finalOrders = [...finalOrderMap.values()];
  orderSpeeds(final, finalOrders);
  for (const kn of final.values()) tighten(kn);
  // The links were read before this speed and budget cut. A spread whose only
  // partner that cut removed is gone, and a speed or budget cut that follows
  // can remove the next one, until none of the three still moves.
  let finalJoints = result.joints || [];
  const stars = new Map();
  const jointCut = wantJoints && finalJoints.length && settleJointSupport(final, finalJoints, finalOrders, stars);
  if (jointCut && ![...final.values()].some(kn => !kn.known && kn.natures)) {
    for (let n = 0; n < 2; n++) {
      const pass = await evidencePass({
        inputLog: finalInput, observed: lines, channel, knowledge: final,
        cache: finalCache, simCache, record: false, joints: 'deferred', traceOnly: true, hidden,
      });
      if (!pass) break;
      result.passes++;
      work.passes++;
      count('settle final passes');
      let moved = false;
      for (const r of pass.recs) moved = intersectKnowledge(final.get(r.id), r.keys, r.flat, r.ties) || moved;
      for (const o of pass.orders) finalOrderMap.set(orderKey(o), o);
      finalOrders = [...finalOrderMap.values()];
      finalJoints = pass.readJoints?.() ?? finalJoints;
      if (!settleJointSupport(final, finalJoints, finalOrders, stars) && !moved) break;
    }
  }

  // The display and audit still need names that appear beyond the
  // evidence boundary, even though those names cannot settle a hit.
  if (before < Infinity && built.report.complete) {
    for (const line of lines) {
      const [, kind, actor] = line.split('|');
      if (!['switch', 'drag', 'replace'].includes(kind)) continue;
      const side = identSide(actor);
      const i = sets[Number(side[1]) - 1]?.findIndex(set => (set.name || set.species) === identName(actor));
      if (i >= 0) result.seen.add(`${side}:${i}`);
    }
  }
  const pokemon = [];
  for (const [s, team] of sets.entries()) {
    for (const [i, set] of team.entries()) {
      const id = `p${s + 1}:${i}`;
      const kn = final.get(id);
      pokemon.push({
        id,
        side: `p${s + 1}`,
        species: set.species || set.name,
        known: known[s],
        seen: result.seen.has(id),
        from: spreadsLeft(blank.get(id)),
        afterEvents: result.afterFirst?.get(id) ?? spreadsLeft(kn),
        ...summarise(kn),
        used: picks[s][i],
        contains: (evs, nature = null) => containsSpread(kn, evs, nature),
      });
    }
  }

  const resolvePlainChecks = async (res) => {
    const confirmed = [];
    for (const g of gaps.values()) {
      if (g.found) {
        if (!(await g.verify?.())) confirmed.push(g.entry);
      } else if (!rebuiltPast(g.at)) {
        confirmed.push(g.entry);
      }
    }
    if (confirmed.length) res.checks = [...result.checks, ...confirmed, ...res.checks.slice(result.checks.length)];
    res.limits = [...limits].sort();
    return res;
  };

  const itemConflict = built.report.complete && (pin || ((expandedFormat(formatid) || closedPlayerView(formatid, channel)) && sets.some(team => team.some(set => set?.boxes))))
    && sets.some(team => itemClauseProblems(formatid, team)?.length);
  const plain = await spareDisguises({
    complete: built.report.complete && !itemConflict,
    rounds,
    seconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    built,
    sets,
    picks,
    pokemon,
    events: result.events,
    orders: finalOrders,
    checks: [...result.checks],
    cutoff: result.cutoff,
    passes: result.passes,
    knowledge: final,
    joints: finalJoints,
    work,
    warnings,
    lost,
    stop: itemConflict ? 'item-clause' : stop,
    emptiedIds,
    partners: result.partners,
    hitPartners: result.hitPartners,
    coupled: result.coupled ?? Infinity,
  }, triedReadings);

  // Where the search starts decides, more than anything, whether a hard battle
  // rebuilds: the same battle can give up from one start and rebuild from
  // another. So a search that gave up starts once more, from bulk and the stat
  // each nature boosts (`plain`), with a budget of its own; and one that gave up from both
  // once more from the first guess, with the fallback and the joint guesses
  // `WIDE` times wider (`wide`). More of either is no better everywhere - the
  // fallback can hold a guess that gets past one line and leads nowhere - so
  // it is a start of its own, after the two, not a wider first one: a battle
  // either rebuilds takes the path it always took. Every spread any of them
  // removed was removed by evidence, so each Pokemon keeps only what all
  // left, and the rebuild is the one that reproduced the log, if one did:
  // never worse than the first search alone. With both sides guessed, one
  // that gave up from all three tries the opposite HP lookahead setting
  // (`ahead`). One that gave up from all of them
  // runs them all once more with every limit `WIDE` times wider (`widest`),
  // as `--budget` widens them, and no wider after that: a battle any earlier
  // start rebuilds never gets there.
  const provedImpossible = plain.stop === 'impossible' && [...plain.knowledge.values()].some(kn => !kn.known && emptied(kn));
  if (plain.complete || itemConflict || provedImpossible || (alternativeReading && stop === 'switchReading')
    || noRestarts || wide || readAhead || partyLookahead || start !== 'default' || Date.now() >= deadline) {
    ahead?.cancel();
    if (plain.complete || (!wide && !readAhead && start === 'default' && readings)) await resolvePlainChecks(plain);
    return plain;
  }
  const starts = [plain];
  const partyStop = !widest && sets.every(team => team.every(set => set.nature && !set.boxes))
    && plain.built.partyReads?.includes(plain.built.report.diffs[0]?.turn);
  for (const next of restarts(partyStop)) {
    if (next.key !== 'plain' && (starts.some(r => r.complete) || Date.now() >= deadline)) break;
    onProgress(next.note);
    starts.push(absorb(await (ahead?.take(next.key) ?? inferSpreads(next.options))));
  }
  ahead?.cancel();
  const kept = starts.find(r => r.complete) || plain;
  if (kept === plain) await resolvePlainChecks(plain);
  let narrowed = false;
  for (const partner of starts) {
    if (partner === kept) continue;
    for (const p of kept.pokemon) {
      if (p.known) continue;
      const kn = kept.knowledge.get(p.id);
      const other = partner.knowledge.get(p.id);
      if (!kn || !other) continue;
      narrowed = intersectKnowledge(kn, maskKeys(other.keys), other.dom, other.ties, other.natures) || narrowed;
    }
  }
  if (narrowed) {
    settleJointSupport(kept.knowledge, kept.joints, kept.orders);
    for (const p of kept.pokemon) {
      if (p.known) continue;
      const kn = kept.knowledge.get(p.id);
      Object.assign(p, summarise(kn), { contains: (evs, nature = null) => containsSpread(kn, evs, nature) });
    }
  }
  return Object.assign(kept, { work, warnings, lost, limits: [...limits].sort() });

  /**
   * The starts a search that gives up runs next, in order, each run only while
   * none before it rebuilt the log (above): from bulk and the stat each nature
   * boosts, where that is another start; the fallback and the joint guesses wider;
   * the opposite HP lookahead setting with both sides guessed; every limit wider. `need` is how many starts each runs next in turn.
   */
  function restarts(partyStop = false) {
    const from = { first: firstGuesses('default'), plain: firstGuesses('plain') };
    const differs = sets.some((team, s) => team.some((set, i) => !sameGuess(from.first[s][i], from.plain[s][i])));
    const list = [];
    if (differs) {
      list.push({
        key: 'plain', need: 0, note: 'the search gave up; searching again from bulk and the stat each nature boosts',
        options: { ...options, start: 'plain', spend: { rebuilds: FALLBACK_TOTAL * budgetScale, fruitless: new Set() } },
      });
    }
    // Not for the inferences run again under another reading of an Illusion
    // (`readings: false`): a battle that rebuilds keeps its path.
    if (!readings) return list;
    // The widest search runs this start too, on its wider limits: of the 18
    // spectator cases of the 2026-11-29 corpus that gave up from every start,
    // at least 12 rebuild from it, and the benchmark's one give-up too.
    list.push({
      key: 'wide', need: 0, note: `the search gave up; searching once more with ${WIDE} times the fallback's rebuilds and the joint guess tries`,
      options: { ...options, wide: true, spend: { rebuilds: FALLBACK_TOTAL * WIDE * budgetScale, fruitless: new Set() } },
    });
    // Both sides guessed: also try the opposite choice of HP lookahead.
    if (sets.filter((_, s) => !known[s]).length > 1) {
      list.push({
        key: 'ahead', need: 0, note: openSheet && !widest
          ? 'the search gave up; searching again without reading past HP figures'
          : 'the search gave up; searching again reading on past the HP figures it stops on',
        options: { ...options, readAhead: true, spend: { rebuilds: FALLBACK_TOTAL * budgetScale, fruitless: new Set() } },
      });
    }
    if (partyStop) {
      list.push({
        key: 'party', need: 0, note: 'the search gave up where a hit read the hidden party; searching again with its chosen party in the lookahead',
        options: { ...options, partyLookahead: true, spend: { rebuilds: FALLBACK_TOTAL * budgetScale, fruitless: new Set() } },
      });
    }
    if (!widest) {
      list.push({
        key: 'widest', need: differs ? 1 : 0, note: `the search gave up from every start; searching from each again with every limit ${WIDE} times wider`,
        options: { ...options, widest: true, budgetScale: budgetScale * WIDE, spend: { rebuilds: FALLBACK_TOTAL * WIDE * budgetScale, fruitless: new Set() } },
      });
    }
    return list;
  }

  /**
   * A switch-in nothing settles could have been the Illusion user in disguise
   * (`unsettledStays`), and one the search read as the Illusion user because
   * that reading got further is not proved one either: a search that ran out
   * proves nothing (audit A50). Each such switch-in can be read either way,
   * and each way gives the turns after it other attackers and targets on both
   * sides: a disguised hit narrowed its target's defences under the attacker
   * shown. So with up to `MAX_READINGS` of them, every assignment of them is
   * inferred - each one shown or the Illusion user - and every Pokemon of both
   * sides keeps whatever any reading leaves it. With more, every Pokemon keeps
   * every spread. A reading is kept whether or not it
   * rebuilds, and one the deadline cut short widens every Pokemon to every
   * spread.
   */
  async function spareDisguises(res, memo = new Map()) {
    // The readings below add to `limits`, which `res` carries a copy of.
    const done = () => Object.assign(res, { limits: [...limits].sort() });
    // A closed prefix ends before the identities branch. Alternate
    // readings can still help a search that has not rebuilt the log.
    if (!readings || (res.complete && finalBefore < Infinity)) return done();
    const packed = packOf(picks);
    const given = [...(forced || [])];
    const base = res.built.forced || [];
    const late = () => {
      if (Date.now() < deadline) return false;
      limits.add('deadline');
      return true;
    };
    const unite = (from, sides, spare = null) => {
      // A link belongs to one reading. Another reading may allow that pair.
      res.joints = [];
      for (const s of sides) {
        if (known[s]) continue;
        for (const [i, set] of sets[s].entries()) {
          const id = `p${s + 1}:${i}`;
          if (spare === s && toID(set.ability) === 'illusion') continue;
          const rkn = res.knowledge.get(id);
          uniteKnowledge(rkn, from.get(id));
          tighten(rkn);
          Object.assign(res.pokemon.find(p => p.id === id), summarise(rkn), { contains: (evs, nature = null) => containsSpread(rkn, evs, nature) });
        }
      }
    };
    const stays = disguisableStays(formatid, packed, channel, observed, guessed);
    const turnOf = at => stays.find(x => x.at === at)?.turn ?? 0;
    const chosen = base.filter(at => !given.includes(at));
    const unsettled = unsettledDisguises(formatid, packed, channel, observed, guessed).filter(x => !base.includes(x.at));
    const open = [...chosen, ...unsettled.map(x => x.at)];
    let seeded = !stays.valid || stays.valid(base);
    const merge = (from, sides, fromOrders = [], spare = null) => {
      // Another reading, or every spread, leaves every Pokemon a spread.
      res.emptiedIds = [];
      res.orders = seeded ? commonOrders(res.orders, fromOrders) : fromOrders.slice();
      if (!seeded) {
        for (const s of sides) {
          if (known[s]) continue;
          for (const [i, set] of sets[s].entries()) {
            const id = `p${s + 1}:${i}`;
            if (spare === s && toID(set.ability) === 'illusion') continue;
            const kn = res.knowledge.get(id);
            kn.keys.fill(0);
            for (const st of FLAT) kn.dom[st].fill(0);
            kn.ties = {};
            if (kn.natures) {
              for (const sub of kn.natures.values()) {
                sub.keys.fill(0);
                for (const st of FLAT) sub.dom[st].fill(0);
                sub.ties = {};
              }
            }
          }
        }
        seeded = true;
      }
      unite(from, sides, spare);
    };
    if (!open.length) {
      if (!seeded) merge(blank, [0, 1]);
      return done();
    }
    const read = async (ats) => {
      const nextForced = [...given, ...ats];
      const key = [...nextForced].sort((a, b) => a - b).join(',');
      if (memo.has(key)) return memo.get(key);
      const forcedSets = setsForForced(sets, known, lines, formatid, nextForced, pin?.id, channel);
      const changed = open.filter(at => base.includes(at) !== nextForced.includes(at));
      const out = absorb(await inferSpreads({
        ...options, sets: forcedSets, forced: nextForced, readings: false, fixedReadings: true, alternativeReading: res.complete,
        readingHint: guessBefore(Math.min(...changed.map(turnOf)), res),
      }));
      memo.set(key, out);
      return out;
    };
    const has = new Set(base);
    const resImpossible = [...res.knowledge.values()].some(kn => !kn.known && emptied(kn));
    if (resImpossible) seeded = false;
    if (open.length <= MAX_READINGS) {
      onProgress(`reading ${open.length} switch-in(s) each way, as the Pokemon shown and as the Illusion user`);
      for (let mask = 0; mask < 1 << open.length; mask++) {
        const ats = open.filter((_, k) => mask & (1 << k));
        const same = seeded && ats.length === chosen.length && ats.every(at => has.has(at));
        if (same) continue;
        if (stays.valid && !stays.valid([...given, ...ats])) continue;
        const other = late() ? null : await read(ats);
        const otherImpossible = other && [...other.knowledge.values()].some(kn => !kn.known && emptied(kn));
        if (!otherImpossible) {
          merge(other ? other.knowledge : blank, [0, 1], other?.orders);
        }
        if (other?.complete && !res.complete) {
          Object.assign(res, { complete: true, built: other.built, sets: other.sets, picks: other.picks, stop: other.stop, emptiedIds: other.emptiedIds });
          for (const p of res.pokemon) p.used = other.pokemon.find(q => q.id === p.id)?.used ?? p.used;
        }
      }
      if (!seeded) merge(blank, [0, 1]);
    } else {
      onProgress(`${open.length} switch-ins could each be the Illusion user: every Pokemon keeps every spread`);
      merge(blank, [0, 1]);
    }
    res.checks.push({
      turn: Math.min(...open.map(turnOf)),
      what: `the switch-ins at lines ${open.join(', ')}`,
      reason: 'each could have been the Illusion user, so every reading of them was kept',
    });
    return done();
  }
}

function usesLogSets(source) {
  return source.sets.some((team, s) => !source.known?.[s] && team.some(set => set.boxes));
}

/**
 * The inference as a recording carries it: each inferred Pokemon's ranges and
 * what survives for it, every event that narrowed one and every check, so a
 * recording opened later shows what the replay showed.
 */
export function inferenceRecord(inf, inferred, certified = null, source = null) {
  const snapshot = source && closedPlayerView(source.formatid, source.channel) && usesLogSets(source)
    ? closedUsageFor(source.formatid, source.battleDate, source.usageFormat) : null;
  let equipmentCut = null;
  if (snapshot) {
    const dex = Dex.forFormat(source.formatid);
    const candidates = closedEquipmentCandidates(source.formatid, dex, snapshot, source.sets);
    equipmentCut = {
      month: snapshot.month,
      format: snapshot.format,
      teams: source.sets.map((team, s) => source.known?.[s] || !team.some(set => set.boxes) ? null : team.map((set, i) => ({
        species: broughtSpecies(dex, set.species),
        items: candidates(s, i, 'item', source.sets).map(toID),
        abilities: candidates(s, i, 'ability', source.sets).map(toID),
      }))),
    };
  }
  return {
    inferred,
    ...(inf.training ? { training: inf.training } : {}),
    complete: inf.complete,
    rounds: inf.rounds,
    pokemon: inf.pokemon.filter(p => !p.known)
      .map(({ contains, known, ...rest }) => {
        const equipment = inf.equipment?.get(rest.id);
        return {
          ...rest, knowledge: inf.training?.evs ? inf.knowledge.get(rest.id) : packKnowledge(inf.knowledge.get(rest.id)),
          ...(equipment ? { items: equipment.items, abilities: equipment.abilities } : {}),
        };
      }),
    events: inf.events,
    checks: inf.checks,
    ...(certified ? { certified } : {}),
    ...(source ? {
      equipmentCut,
      source: {
        ...source,
        // The room log can contain chat and links to private games in the set.
        observed: battleLines(source.observed),
        sets: source.sets.map(team => team.map(set => ({ ...set, ...(set.boxes ? { boxes: set.boxes } : {}) }))),
      },
    } : {}),
  };
}

/**
 * One game's inference narrowed by the other games of its best-of set. Both
 * players bring one team to every game of a set, Stat Points included
 * (`bestOfFromLog` in `replay-source.mjs`), so what is still possible for a
 * Pokemon is what every game leaves it. Every spread a game removes is one the
 * simulator proved could not have produced that game, so the intersection
 * keeps the real spread whenever each game does.
 *
 * A game goes in only when it is certainly the same set and the same team -
 * the same set, format and player on each side, both sheets alike in every
 * field but gender, and their equipment eligible under the game's saved usage
 * cut. A sibling inferred from the log must record whether a cut was used.
 * A game goes in only when it rebuilt line for line, as the game
 * narrowed must have too. A game that never reproduced its whole log can stand
 * on a reading the rest of the log would have overturned - an Illusion user
 * taken for what it showed - or on a mechanic the inference does not model, and
 * either can have removed the real spread; a complete rebuild is what vouches
 * for the rest. Two different replays that both claim one game of the set
 * leave it uncombined. A game whose Pokemon were assumed to spend all 66
 * points narrows only a game that assumed the same.
 *
 * @param game    a recording: `bestOf`, `complete`, `p1`, `p2`, `format`, `inference`
 * @param others  other recordings, of any set, each with a `recording` name
 * @returns `{ inference, combined, skipped }`: the game's inference with each
 *          inferred Pokemon's surviving set intersected with what every
 *          combined game leaves it, the events and checks of every one of those
 *          games, each marked with its `game`, and `inference.combined` naming
 *          them; `combined` lists the other games, `skipped` every other game
 *          of the set left out and why. With nothing combined, the inference as
 *          it was.
 */
export function combineGames(game, others) {
  const own = game.bestOf;
  const inf = game.inference;
  const out = { inference: inf || null, combined: [], skipped: [] };
  if (!own || !inf) return out;
  const mates = others.filter(o => o !== game && o.bestOf?.set === own.set);
  const skip = (o, reason) => out.skipped.push({ game: o.bestOf.game, recording: o.recording || null, reason });

  const games = [game, ...mates];
  for (const [i, a] of games.entries()) {
    const twin = games.slice(i + 1).find(b => b.bestOf.game === a.bestOf.game && a.bestOf.replay && b.bestOf.replay && a.bestOf.replay !== b.bestOf.replay);
    if (twin) {
      for (const o of mates) skip(o, `two different replays are both game ${a.bestOf.game} of this set`);
      return out;
    }
  }

  const assumes = rec => rec.inference.pokemon.some(p => p.knowledge?.spent);
  const whyNot = (o) => {
    if (o.format !== game.format) return 'it is another format';
    if (o.p1 !== game.p1 || o.p2 !== game.p2) return 'its players are not on the same sides';
    if (![0, 1].every(s => sameSheet(o.bestOf.sheets?.[s], own.sheets?.[s]))) return 'its team sheets are not this game\'s';
    if (game.complete !== true || inf.complete !== true) return 'this game did not rebuild line for line';
    if (!o.inference) return 'it inferred no Stat Points';
    if (o.complete !== true || o.inference.complete !== true) return 'it did not rebuild line for line';
    if (assumes(o) && !assumes(game)) return 'it assumed every Stat Point spent';
    // Recordings without source metadata were written before the usage cut existed.
    const { equipmentCut: cut, source } = o.inference;
    if (cut) {
      const dex = Dex.forFormat(o.format);
      for (const [s, team] of cut.teams.entries()) {
        if (!team) continue;
        const published = Teams.unpack(own.sheets[s]);
        if (published?.length !== team.length || team.some(({ species, items, abilities }, i) => {
          const set = published[i];
          return broughtSpecies(dex, set.species) !== species
            || !items.includes(toID(set.item)) || !abilities.includes(toID(set.ability));
        })) return `its ${cut.month} ${cut.format} usage cut excludes equipment on the published sheets`;
      }
    } else if (cut === undefined && source && (!source.sets || usesLogSets(source))) {
      return 'its saved inference does not establish whether equipment was limited by usage';
    }
    const misplaced = inf.pokemon.some((p) => {
      const q = o.inference.pokemon.find(x => x.id === p.id);
      return q && toID(q.species) !== toID(p.species);
    });
    if (misplaced) return 'its Pokemon are not in this game\'s order';
    return '';
  };
  const using = [];
  for (const o of mates) {
    // Another copy of this game, or of one already taken, says nothing new.
    if (o.bestOf.game === own.game || using.some(u => u.bestOf.game === o.bestOf.game)) continue;
    const reason = whyNot(o);
    if (reason) skip(o, reason);
    else using.push(o);
  }
  if (!using.length) return out;

  const pokemon = inf.pokemon.map((p) => {
    if (!p.knowledge) return p;
    const kn = unpackKnowledge(p.knowledge);
    let seen = p.seen;
    for (const o of using) {
      const q = o.inference.pokemon.find(x => x.id === p.id);
      if (!q?.knowledge) continue;
      const other = unpackKnowledge(q.knowledge);
      intersectKnowledge(kn, maskKeys(other.keys), other.dom, other.ties, other.natures);
      seen ||= q.seen;
    }
    tighten(kn);
    return { ...p, seen, ...summarise(kn), knowledge: packKnowledge(kn) };
  });
  out.combined = using.map(o => ({ game: o.bestOf.game, replay: o.bestOf.replay, recording: o.recording || null }))
    .sort((a, b) => a.game - b.game);
  // Every game's events and checks, each marked with its game, in the set's
  // order. The sheets are alike set for set, so a Pokemon has the same id in
  // every game; another game's cuts are kept for the Pokemon narrowed here.
  const ids = new Set(inf.pokemon.map(p => p.id));
  const sources = [game, ...using].sort((a, b) => a.bestOf.game - b.bestOf.game);
  const mark = (rec, list) => (list || []).map(e => ({ ...e, game: rec.bestOf.game }));
  out.inference = {
    ...inf,
    pokemon,
    events: sources.flatMap(rec => (rec === game ? mark(rec, inf.events)
      : mark(rec, rec.inference.events).map(e => ({ ...e, cuts: e.cuts.filter(c => ids.has(c.id)) })).filter(e => e.cuts.length))),
    checks: sources.flatMap(rec => mark(rec, rec.inference.checks)),
    combined: { of: own.of, games: sources.map(rec => rec.bestOf.game), with: out.combined },
  };
  return out;
}

/**
 * `inferOnce` with what it cost: `work.events`, every event the simulator
 * dispatched for it, and `cpu`, its threads' CPU seconds (null where the
 * runtime cannot say), the starts it took from other threads included.
 */
let inferring = 0;
export async function inferSpreads(options) {
  keepRules(options.formatid);
  if (expandedFormat(options.formatid) && !options.deferSharedAttacks) {
    options = { ...options, usage: formatGuesses(options.formatid, options.battleDate)?.spreads || null };
  }
  const from = meter(), reused = reusedRowEvents, adjustment = readingEvents() - eventsNow();
  // The census counts the outermost inference on this thread, the ones it
  // runs inside included.
  if (!inferring++) clearCensus();
  let res;
  try {
    if (options.pinStart) {
      res = await inferOnce({ ...options, noRestarts: true, readings: false });
      if (!res?.complete || res.pokemon.some(p => !p.spreads || !p.contains(p.used))) res = null;
      options = { ...options, pinStart: null };
    }
    res ??= expandedFormat(options.formatid) && trainingFor(options.formatid).evs
      ? await inferClosed(options, {}) : await inferOnce(options);
    if (!options.deferSharedAttacks && res.complete && !options.hidden && res.joints?.length) {
      const moved = projectSharedAttacks(res.knowledge, res.joints, res.orders);
      for (const id of projectTeamConsistency(res.knowledge, res.joints, res.orders)) moved.add(id);
      for (const p of res.pokemon) {
        if (moved.has(p.id)) Object.assign(p, summarise(res.knowledge.get(p.id)));
      }
    }
  } finally { inferring--; }
  const used = since(from);
  if (res?.work) res.work.events = used.events;
  const change = readingEvents() - eventsNow() - adjustment;
  if (res && (reusedRowEvents > reused || change)) {
    rowWork.set(res, { reused: reusedRowEvents - reused, adjustment: change });
  }
  if (res) res.cpu = used.cpu === null ? null : Number(used.cpu.toFixed(2));
  if (res && !inferring) res.census = takeCensus();
  return res;
}

/**
 * Which ends of each inferred range a rebuild proves: a spread at that end,
 * every other Pokemon where the inference left it, that reproduces the whole
 * log line for line. That rebuild is a witness anyone can replay. The search
 * has a budget, so an end it does not prove is not shown impossible. The
 * spreads the inference settled on are a witness already when they rebuilt.
 *
 * With `outside`, each range is also tried one Stat Point beyond each end, a
 * value the inference removed: a rebuild that reproduces the log there is a
 * spread removed wrongly - a defect found without knowing the real spreads.
 *
 * @returns per Pokemon id, per stat, `{ min, max }` as true (proved) or false,
 *          and `outside`, the values beyond an end that rebuilt the log.
 */
export async function certifyRanges(inf, {
  formatid, sets, known, battleDate, usageFormat, playerNames, observed, channel = 1, sampleSeed = 1,
  maxProbes = 600, threads, outside = false, onProgress = () => {},
}) {
  const baseSets = inf.sets || sets;
  const sliders = new Map();
  const pickAt = (kn, stat, value, current) => {
    if (kn.kind !== 'evs') return spreadAt(kn, stat, value, current);
    if (!sliders.has(kn)) sliders.set(kn, evSliders(kn));
    return sliders.get(kn).move(current, stat, value)?.spread;
  };
  // Every range probe uses these same items. Changing Stat Points cannot make
  // an equipment hypothesis eligible or fix a duplicate item.
  const closed = closedPlayerView(formatid, channel) && baseSets.some(team => team.some(set => set?.boxes));
  if (closed && (inf.stop === 'equipment-cut' || baseSets.some(team => itemClauseProblems(formatid, team)?.length))) return {};
  const snapshot = closed && closedUsageFor(formatid, battleDate, usageFormat);
  if (snapshot && hasIneligibleEquipment(baseSets, known,
    closedEquipmentCandidates(formatid, Dex.forFormat(formatid), snapshot, sets || baseSets))) return {};
  const seed = sampler(sampleSeed ^ 0x5eed).seed();
  const tried = new Map();
  const signature = picks => JSON.stringify(picks.map(team => team.map(e => (e.nature ? [...STAT_IDS.map(s => e[s]), e.nature] : STAT_IDS.map(s => e[s])))));
  if (inf.complete) tried.set(signature(inf.picks), true);
  const witness = async (picks) => {
    const sig = signature(picks);
    if (!tried.has(sig)) {
      const packedTeams = baseSets.map((team, s) => {
        const candidate = team.map((set, i) => startingForme(formatid, {
          ...set, ...(set.nature ? {} : { nature: picks[s][i]?.nature || 'Serious' }), evs: fullEvs(picks[s][i]),
        }));
        const legal = expandedFormat(formatid) ? checkedTeam(formatid, candidate, `p${s + 1}`, { trial: true }) : candidate;
        return legal && Teams.pack(legal);
      });
      if (packedTeams.some(team => !team)) return false;
      const built = await reconstruct({
        formatid, packedTeams, playerNames, observed, channel, forced: inf.built.forced, seed, sampleSeed, maxProbes, maxBacktracks: 2, threads,
      });
      tried.set(sig, built.report.complete);
    }
    return tried.get(sig);
  };
  const out = {};
  const certifiable = inf.pokemon.filter(p => !p.known && p.seen && p.spreads);
  const placeOf = p => [Number(p.side[1]) - 1, Number(p.id.split(':')[1])];
  // First every Pokemon at the same end of one stat at once: one rebuild that
  // reproduces the log proves all those ends.
  const joint = new Map();
  for (const stat of STAT_IDS) {
    for (const end of ['min', 'max']) {
      const picks = inf.picks.map(team => team.map(e => ({ ...e })));
      let all = true;
      for (const p of certifiable) {
        const [s, i] = placeOf(p);
        const pick = p.stats[stat] && pickAt(inf.knowledge.get(p.id), stat, p.stats[stat][end], inf.picks[s][i]);
        if (!pick) { all = false; break; }
        picks[s][i] = pick;
      }
      if (!all || !certifiable.length) continue;
      onProgress(`certifying every ${stat} ${end} at once`);
      if (await witness(picks)) joint.set(`${stat}|${end}`, true);
    }
  }
  for (const p of certifiable) {
    const [s, i] = placeOf(p);
    const kn = inf.knowledge.get(p.id);
    out[p.id] = {};
    for (const stat of STAT_IDS) {
      const range = p.stats[stat];
      if (!range) continue;
      out[p.id][stat] = {};
      for (const [end, value] of [['min', range.min], ['max', range.max]]) {
        if (joint.get(`${stat}|${end}`)) { out[p.id][stat][end] = true; continue; }
        const pick = pickAt(kn, stat, value, inf.picks[s][i]);
        if (!pick) { out[p.id][stat][end] = false; continue; }
        const picks = inf.picks.map(team => team.map(e => ({ ...e })));
        picks[s][i] = pick;
        onProgress(`certifying ${p.species}'s ${stat} ${end} (${value})`);
        out[p.id][stat][end] = await witness(picks);
      }
      if (!outside) continue;
      out[p.id][stat].outside = [];
      for (const value of [range.min - 1, range.max + 1]) {
        if (value < 0 || value > (inf.training?.cap ?? SPAN - 1)) continue;
        // The inference's own spread with this stat moved out, the others
        // lowered, largest first, where that breaks the budget.
        const pick = { ...inf.picks[s][i], [stat]: value };
        let over = STAT_IDS.reduce((t, x) => t + pick[x], 0) - (inf.training?.budget ?? BUDGET);
        for (const x of [...STAT_IDS].filter(y => y !== stat).sort((a, b) => pick[b] - pick[a])) {
          if (over <= 0) break;
          const cut = Math.min(over, pick[x]);
          pick[x] -= cut;
          over -= cut;
        }
        const picks = inf.picks.map(team => team.map(e => ({ ...e })));
        picks[s][i] = pick;
        onProgress(`trying ${p.species}'s ${stat} at ${value}, outside its range`);
        if (await witness(picks)) out[p.id][stat].outside.push(value);
      }
    }
  }
  return out;
}
