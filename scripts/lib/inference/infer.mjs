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

import { askEveryone } from './asked.mjs';
import { createRequire } from 'module';

import { expandedFormat } from '../formats.mjs';
import { checkedTeam, guessTeam, replayMovePool, trainingFor } from '../replay-teams.mjs';
import { evSliders, inferEVs } from './evs.mjs';
import { battleLines, illusionStays, unmaskIllusion, unsettledStays } from '../protocol.mjs';
import { install } from '../rng-control.mjs';
import {
  HP_FIELD, couldDisguise, disguisableStays,
  identName, identSide, keepRules, sameButHp, setsIllusion, splitTurns, tagsOf, trialDisguises, unsettledDisguises, verifiedReplay,
} from '../reconstruct.mjs';
import { forcedBefore, illusionEntrances, illusionSheetsFromLog, sameSheet, setsFromLog, withPreviewed } from '../replay-source.mjs';
import {
  BUDGET, FLAT, SPAN, STAT_IDS, cloneKnowledge, containsSpread, freshKnowledge, fullEvs,
  intersectKnowledge, maskKeys, packKnowledge, pinKnowledge, sameNatureKnowledge, spreadAt, spreadsLeft, summarise,
  orderSpeeds, speedOrderKey, syncKnowledge, tighten, uniteKnowledge, unpackKnowledge,
} from './knowledge.mjs';
import { broughtSpecies, closedPlayerView, closedUsageFor, closedUsageShares, formatAbilities, formatGuesses, requiredItems, shownAbilities, withinUsageCut } from './usage.mjs';
import { effectMatchesLooked, installClosedLookups, itemEquivMap, rosterIndexOf } from './equipment.mjs';
import { searchReplay, workings } from './replay-search.mjs';
import { NATURE_ITSELF, NATURE_STATS, creditReused, evidencePass as readEvidence, readingEvents, reusedRowEvents } from './evidence.mjs';
import { applyJoints, indexJoints, projectSharedAttacks, projectTeamConsistency } from './joints.mjs';
import { clearCensus, count, eventsNow, takeCensus, useEvents } from './census.mjs';

const require = createRequire(import.meta.url);
const { Battle, BattleStream, Dex, TeamValidator, Teams, toID } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

// What an inference costs, the same on every machine: every event the
// simulator dispatches, in every battle it plays - rebuilds, probes,
// evidence passes, dry damage rows. Time goes where the simulator
// runs, and a count of it cannot hide work inside a probe or a pass the way the
// counts of probes and passes can. `npm run score` compares it with the
// baseline. The thread's CPU seconds go with it, which differ from machine to
// machine and are never compared.
const METER = { events: 0 };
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
const meter = () => ({ events: METER.events, cpu: threadCpu() });
const since = (from) => {
  const cpu = threadCpu();
  return { events: METER.events - from.events, cpu: cpu === null || from.cpu === null ? null : cpu - from.cpu };
};

/** Switch-ins that could each be the Illusion user, up to which every reading of them is inferred. */
const MAX_READINGS = 3;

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

// ------------------------------------------------------ closed-sheet hypotheses

const FORMAT_ITEMS = new Map();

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
export async function searchReadings(options, { priorityPools = false } = {}) {
  const { formatid, sets, known, channel, pin, onProgress = () => {}, deadline = Infinity } = options;
  const lines = options.observed.filter(l => typeof l === 'string');
  const open = disguisedStays(options, lines);
  // The single-user sheet leaves a side with several possible disguisers
  // open. Use the trial's own move sets to choose whom to edit, as playback does.
  const multiple = sets.some(team => team.filter(set => toID(set.ability) === 'illusion').length > 1);
  const byMoves = multiple || open.some(stay => stay.proved);
  const reading = forced => byMoves || forced.length ? linesForForced(sets, known, lines, formatid, forced) : null;
  if (!open.length && !multiple) return searchReplay(options, { priorityPools });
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
    const before = String(options.from?.built.forced || []) === String(forced) ? options.from : undefined;
    const trial = await searchReplay({ ...options, from: before, forced, unmasked, sets: teams, doubts }, { priorityPools, opening: true });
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
  const found = () => readings.some(r => r.trial.built.report.complete);
  for (const forced of [options.from && (options.from.built.forced || []), marked.size > steady[0].length && [...marked].sort((a, b) => a - b), steady[0]]) {
    if (forced && !found() && !tried.has(String(forced))) await read(forced);
  }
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
 * Choices and dice under which these two teams print the replay. `from` is a play of the battle to go
 * on from, `{ sets, built }`, also one with other teams. What prints it all proves that the teams can have
 * played it. Where none is found, nothing is proved.
 */
export async function rebuildTeams({ packedTeams, ...options }) {
  const dex = Dex.forFormat(options.formatid), level = dex.formats.getRuleTable(dex.formats.get(options.formatid)).defaultLevel;
  const sets = packedTeams.map(team => Teams.unpack(team).map(set => ({ ...set, level: set.level || level, evs: fullEvs(set.evs) })));
  const { built, work, capped } = await searchReadings({ ...options, sets, known: [true, true] });
  return { ...built, work, capped };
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

function tagsOfLine(line) {
  return Object.fromEntries(String(line || '').split('|').slice(2)
    .map(f => /^\[([a-z]+)\]\s*(.*)$/.exec(f.trim())).filter(Boolean).map(m => [m[1], m[2]]));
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
 * `unswept` stops at the first run, and `top` goes on from it. With `within`
 * a sweep can be long, for as long as that allows, unless it is to be `quick`.
 */
function guardedClosedCandidate(formatid, dex, base, candSets, channel, known, targetSide, targetIdx, field, val, extraPatches = [], opts = {}) {
  const canCache = Boolean(base?.probeCache && candSets === base.sets
    && !opts.preForced && !opts.sweptDice && !opts.hpInject && !opts.ohkoBoost && !opts.forceDice?.size);
  const hasWithin = Boolean(opts.within) && !opts.quick;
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
  const top = opts.top || guardedClosedCandidateRun(formatid, dex, base, candSets, channel, known, targetSide, targetIdx, field, val, extraPatches, opts);
  // A run inside another's sweep is covered by that sweep.
  if (!top.contradicted || opts.preForced || opts.sweptDice || opts.hpInject) return storeCache(top);
  // What one run contradicts proves nothing yet: its dice are still to be swept, from this run (`top`).
  if (opts.unswept) return top;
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
    const long = opts.within && !opts.quick;
    if (post.length > (long ? 5 : 3) || runs > (long ? 512 : 64)) {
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
  const staticGuardStatus = (val, looked, moveInfo, terrains = base.seenTerrains, baseInert = true, pid = null) => {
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
        && (field !== 'item' || !staticGuardStatus(v, looked, moveInfo, base.seenTerrains, true, pid))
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
          && (ofield !== 'item' || staticGuardStatus(v, oLook, oInfo, terrainsAll, true, opid) !== 'inert'));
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
      && staticGuardStatus(val, looked, baseMoveInfo, base.seenTerrains, baseInert, pid) === 'inert'
      && holderAbilities.every(abil => {
        if (abil === null || toID(abil) === toID(bestSets[s][i].ability || '')) return true;
        const rb = baseRun(abil);
        return Boolean(rb) && !rb.contradicted && rb.divIdx >= base.visLines.length
          && (!effectMatchesLooked(dex, 'item', val, rb.targetLooked)
            || staticGuardStatus(val, rb.targetLooked, rb.targetMoveInfo, rb.seenTerrains, baseInert, pid) === 'inert');
      });
    const staticActivePure = (val, baseInert = true) => field === 'item' && Boolean(val)
      && staticGuardStatus(val, looked, baseMoveInfo, base.seenTerrains, baseInert, pid) === 'activePure'
      && holderAbilities.every(abil => {
        if (abil === null || toID(abil) === toID(bestSets[s][i].ability || '')) return true;
        const rb = baseRun(abil);
        return Boolean(rb) && !rb.contradicted && rb.divIdx >= base.visLines.length
          && !stage2ARefutable(dex, 'item', val, rb.targetLooked)
          && (!effectMatchesLooked(dex, 'item', val, rb.targetLooked)
            || staticGuardStatus(val, rb.targetLooked, rb.targetMoveInfo, rb.seenTerrains, baseInert, pid) === 'activePure');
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
        {
          const kind = w => String(w ?? '').replace(/^combo \(.*?\).*/s, 'combo').replace(/^combos .*/s, 'combos').replace(/^(pre|post)-dice-alt.*/s, '$1-dice-alt').replace(/[\d(@>].*$/s, '').trim().slice(0, 40);
          const whys = [...new Set(outcomes.filter(o => !o.refuted).map(o => kind(o.why)))].sort().join('+');
          const did = val && !bearsAny && ranOut ? 'inert' : !r0.acted ? 'never acted' : !r0.effectActed ? 'acted, no effect' : 'acted';
          count(`2A kept [${field}] ${did}: ${whys} events`, eventsNow() - valEv);
          count(`2A kept [${field}] ${did}: ${whys}`);
          if (whys === 'same-log' || whys === 'hp-only' || whys === 'hp-only+same-log') count(`2A val ${field} ${toID(val)} ${did} ${whys} events`, eventsNow() - valEv);
        }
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
  let whole = false;
  let anyMoved = false;
  let prevMovedNatures = null;
  for (let pass = 0; pass < maxPasses; pass++) {
    if (pass > 0 && (Date.now() >= deadline || readingEvents() >= eventDeadline)) break;
    const basePass = await readEvidence({
      inputLog, observed, channel, knowledge: kn, cache, simCache, record: false,
      joints: false, hidden: activeHidden, natureHits: { project: focusId || true }, disguiseCandidates, focusSet, beforeTurn,
    });
    orders = basePass.orders || [];
    whole = basePass.reach === null;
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
  return { knowledge: kn, focusKn, orders, empty: focusId ? isEmptiedKn(focusKn) : false, moved: anyMoved, cutShort, whole };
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
// How many teams a class of equipment may take to play the whole battle.
const CLASS_PLAY = { maxTrials: 6, maxProbes: 64 };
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

async function inferClosed(options) {
  options = { ...options, formatid: withPreviewed(options.formatid, options.observed) };
  const { formatid, known, observed, channel = 1, deadline = Infinity, budgetScale = 1 } = options;
  const player = expandedFormat(formatid) || closedPlayerView(formatid, channel);
  const stage2Least = !expandedFormat(formatid) && player ? STAGE2_LEAST : 1;
  const usage = player ? closedUsageFor(formatid, options.battleDate, options.usageFormat) : null;
  const dex = Dex.forFormat(formatid);
  const lines = observed.filter(l => typeof l === 'string');
  const { itemClause } = formatItems(formatid);
  const baseOf = sp => toID(dex.species.get(String(sp || '').replace(/-\*$/, '')).baseSpecies || sp);

  // A legal completion of the hidden equipment with which the whole battle plays again, or as much of
  // it as can be, under each reading of who came in where a Pokemon could have been the Illusion user.
  let playback = await searchReadings(options, { priorityPools: !expandedFormat(formatid) });
  if (!playback) {
    // Say why there is none.
    for (const [s, team] of options.sets.entries()) if (!known?.[s]) checkedTeam(formatid, guessTeam(formatid, team, options.battleDate), `p${s + 1}`, { noStart: true });
    throw Object.assign(new Error('No legal starting team found.'), { noStart: true });
  }
  let currentSets = cloneTeamsWithBoxes(playback.sets);
  const fielded = [];
  for (const [s, team] of currentSets.entries()) {
    if (known?.[s] || !team.some(x => x?.boxes)) continue;
    const side = `p${s + 1}`;
    for (const [i, set] of team.entries()) {
      if (!set?.boxes) continue;
      const key = `${s}:${i}`;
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
  // The search takes whatever mends a line, so what people do run is first tried in its place: one with which the
  // battle plays as it is, and then one that a second team plays.
  const rare = (teams, s, i) => ['ability', 'item'].filter(field => teams[s][i].boxes?.[field] === 'assumed' &&
    !available(s, i, field, teams).some(x => toID(x) === toID(teams[s][i][field])));
  const rareIn = teams => fielded.reduce((n, { s, i }) => n + rare(teams, s, i).length, 0);
  for (const { s, i } of usage && playback.playedWith && playback.built.report.complete ? fielded : []) {
    for (const field of rare(currentSets, s, i)) {
      const shares = closedUsageShares(usage, dex, options.sets[s][i], field) || {}, { item, ability } = currentSets[s][i];
      const usual = available(s, i, field, currentSets).sort((a, b) => (shares[toID(b)] ?? 0) - (shares[toID(a)] ?? 0));
      let own = null;
      for (const maxTrials of [1, 2]) {
        const kinds = new Set();
        for (const value of own ? [] : usual) {
          // A spread is fitted for one of each kind. What does the same here needs the same.
          const kind = workings((field === 'item' ? dex.items : dex.abilities).get(value));
          if (own || maxTrials > 1 && kinds.has(kind)) continue;
          kinds.add(kind);
          own = await playback.playedWith(`p${s + 1}`, i, { item, ability, [field]: value }, { ...CLASS_PLAY, maxTrials }, sets => rareIn(sets) < rareIn(currentSets));
        }
      }
      count(`closed rare ${field} ${own ? 'not needed' : 'needed'}`);
      if (!own) continue;
      playback = { ...playback, ...own };
      currentSets = cloneTeamsWithBoxes(own.sets);
    }
  }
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
  if (usage && playback.built.report.complete) admit(currentSets);
  if (trainingFor(formatid).evs) {
    return inferEVs(options, playback, { candidatesFor, fielded, refute: refuteClosedEquipment, itemClause });
  }
  const { work, lost, limits, absorb } = tally(), blank = blankOf(options);
  // The final pass can stop before the first ambiguous entrance.
  // Never reuse an earlier order from a search under one disguise.
  const disguises = fielded.filter(({ s, i }) => couldDisguise(dex, currentSets[s][i]));
  const identities = disguises.length ? currentSets.flatMap((team, s) => team.flatMap((set, i) =>
    couldDisguise(dex, set) ? [illusionEntrances(lines, formatid, `p${s + 1}`, i)] : [])) : [];
  const finalBefore = Math.min(...identities.map(x => x.before));
  // The damage and speed unions use every candidate inside the cut.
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

  let exhausted = false;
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
    // And whoever holds what it holds in the rebuild comes before one that got
    // an item here (a bench the search left without): the log was played with it.
    const played = ({ i }) => toID(team[i].item) === toID(currentSets[s][i].item);
    const kept = [...holders];
    const keep = team.slice();
    const clashing = [];
    for (const slot of [...slots.filter(played), ...slots.filter(slot => !played(slot))]) {
      const set = team[slot.i];
      if (itemClauseProblems(formatid, [...kept, set])?.length) clashing.push(slot);
      else kept.push(set);
    }
    if (assign(clashing, kept, keep)) return keep;
    const next = team.slice();
    return assign(slots, [...holders], next) ? next : team;
  });
  const startOf = teams => withItemClause(usage ? cloneTeamsWithBoxes(teams, (s, i, set) => (
    !known?.[s] && set.boxes?.item === 'assumed' ? select(set, 'item', candidatesFor(s, i, 'item', teams)) : {}
  )) : teams);
  const bestSets = startOf(currentSets);
  let best;
  const moveVetoes = new Map();
  const readPlayback = async () => {
    best = absorb(await inferSpreads({
      ...options, sets: bestSets, playback, forced: playback.built.forced, readings: false, deferSharedAttacks: true,
      finalIfRebuilt: true, hidden: hiddenOf(bestSets), finalBefore, joints: false, moveVetoes,
    }));
    // The team replays whatever its bench holds, and a slot the usage cut
    // leaves nothing for still makes the reading partial.
    if (player && usage && best.complete && bestSets.some((team, s) => !known?.[s] && team.some((set, i) =>
      ['item', 'ability'].some(field => set.boxes?.[field] === 'assumed' && !candidatesFor(s, i, field, bestSets).length)))) {
      Object.assign(best, { complete: false, stop: 'equipment-cut' });
    }
  };
  const { built } = playback;
  const itemConflict = (options.pin || expandedFormat(formatid) || closedPlayerView(formatid, channel)) && bestSets.some(team => itemClauseProblems(formatid, team)?.length);
  const equipmentCut = player && usage && bestSets.some((team, s) => !known?.[s] && team.some((set, i) =>
    ['item', 'ability'].some(field => set.boxes?.[field] === 'assumed' && !candidatesFor(s, i, field, bestSets).length)));
  const rebuilt = built.report.complete && !itemConflict && !equipmentCut;

  // The simulator follows the revealed actor back to its entrance.
  // Equipment refutations still use raw names, so keep them out of
  // a battle with a replacement or a switch-in as the Illusion user.
  const before = Math.min(finalBefore, forcedBefore(lines, built.forced));
  const settled = !exhausted && rebuilt && (!disguises.length || before === Infinity);
  const prefix = !exhausted && rebuilt && finalBefore < Infinity && before > 0;
  const statsOnly = disguises.length && (!player || identities.length > 1 || !identities[0].previewOnly);
  const runStage2 = settled && !statsOnly;
  let equipment = null;
  if (!runStage2) {
    await readPlayback();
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
    const readFirst = !doubles;
    if (readFirst) await readPlayback();
    const stageStartEvents = eventsNow();
    const stage2aPrior = readFirst ? stage2Question(best, stage2Least) : stage2Least;
    const stage2aEventCap = STAGE2_SCALE * Math.min(1_000_000, Math.max(300_000, Math.floor(stage2aPrior * 0.15)));
    // A doubles replay can reach this point without any reading. Let
    // callback counts size its probes up to the VGC player allowance.
    const stage2aEventCapMax = STAGE2_SCALE * Math.max(1_000_000, Math.floor(stage2aPrior * 0.5),
      readFirst ? 0 : STAGE2_LEAST / 2);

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

    options.onProgress?.('closed sheet: trying each unseen item and ability');
    const askedLists = Object.fromEntries(fielded.map(({ s, i }) => [`p${s + 1}:${i}`, { items: [...survivingItems.get(`p${s + 1}:${i}`)], abilities: [...survivingAbilities.get(`p${s + 1}:${i}`)] }]));
    const { base: refBase, unprobedItems, provedInertItems, provedInertAbilities, refutedPairs, refutedCount, prove } = refuteClosedEquipment({
      formatid, dex, built: built, bestSets, observed, channel, known, fielded, survivingItems, survivingAbilities, itemClause, deadline,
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
    const diffPatches = (candSets, from = bestSets) => {
      const out = [];
      for (let cs = 0; cs < candSets.length; cs++) {
        for (let ci = 0; ci < candSets[cs].length; ci++) {
          const a = candSets[cs][ci];
          const b = from[cs][ci];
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
    const baseLogKey = built.inputLog.join('\n');
    const cacheFor = (inputLog) => {
      const key = inputLog.join('\n');
      let c = cacheByLog.get(key);
      if (!c) {
        if (cacheByLog.size >= 16) {
          for (const k of cacheByLog.keys()) {
            if (k !== baseLogKey) { cacheByLog.delete(k); break; }
          }
        }
        cacheByLog.set(key, c = new Map(built.rawLog && built.inputLog === inputLog ? [['scaffold', built]] : []));
      }
      return c;
    };
    const disguiseCandidates = new Set();
    const prunedBaseHidden = prunedHiddenOf(bestSets);

    if (!readFirst) {
      // One final reading on the Stage-2A-pruned hidden lists.
      best = absorb(await inferSpreads({
        ...options, sets: bestSets, playback, forced: built.forced, readings: false, deferSharedAttacks: true,
        finalIfRebuilt: true, hidden: prunedBaseHidden, joints: false, moveVetoes,
        simCache, finalCache: cacheFor(built.inputLog),
      }));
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
    if (globalThis.process?.env) {
      const out = askEveryone({ inputLog: refBase.rawInput, known, candidates: askedLists });
      for (const [k, { s, i }] of fielded.entries()) {
        const pid = `p${s + 1}:${i}`, slot = out.slots[pid], part = partitions[k];
        if (!slot) continue;
        const sig = who => who.answers.join(';'), groups = f => { const g = new Map(); for (const w of slot[f].values()) g.set(sig(w), [...g.get(sig(w)) || [], w]); return [...g.values()]; };
        const row = { pid, species: bestSets[s][i].species, base: slot.base, gone: slot.gone, direct: Object.fromEntries(Object.entries(slot.direct).map(([f, d]) => [f, Object.fromEntries(d)])),
          items: askedLists[pid].items.length, abilities: askedLists[pid].abilities.length, itemsLeft: part.items.length, abilitiesLeft: part.abilities.length,
          rawClasses: part.trivial ? 1 : part.rawClasses.length, inert: (part.inertItems || []).map(toID),
          itemGroups: groups('item').map(g => ({ n: g.length, ids: g.slice(0, 4).map(w => w.id), acts: g[0].acts, answers: g[0].answers.length, some: g[0].answers.slice(0, 3), reads: [...g[0].reads] })),
          abilityGroups: groups('ability').map(g => ({ n: g.length, ids: g.map(w => w.id), acts: g[0].acts, answers: g[0].answers.length, some: g[0].answers.slice(0, 3), reads: [...g[0].reads] })),
          refutedItems: askedLists[pid].items.filter(x => !part.items.includes(x)).map(toID) };
        if (process.env.ENCOREABLE_ASKED === 'show') process.stderr.write(`[asked] ${JSON.stringify(row)}\n`);
        {
          const cut = expandedFormat(formatid) ? 'all items' : 'usage cut', quietOf = f => new Set([...slot[f].values()].filter(w => !w.answers.length).map(w => w.id));
          const quiet = quietOf('item'), inert = new Set((part.inertItems || []).map(toID)), refuted = new Set(askedLists[pid].items.filter(x => !part.items.includes(x)).map(toID));
          const acting = row.itemGroups.filter(g => g.acts).length, numbers = row.itemGroups.filter(g => !g.acts && g.answers).length;
          const size = n => (n <= 1 ? '1' : n <= 4 ? '2-4' : n <= 8 ? '5-8' : n <= 16 ? '9-16' : n <= 32 ? '17-32' : n <= 48 ? '33-48' : '49+');
          count(`asked ${cut}: slots`);
          count(`asked ${cut}: items`, row.items); count(`asked ${cut}: items quiet`, quiet.size); count(`asked ${cut}: item groups`, row.itemGroups.length);
          count(`asked ${cut}: item groups that act`, acting); count(`asked ${cut}: item groups of numbers only`, numbers); count(`asked ${cut}: ability groups`, row.abilityGroups.length);
          count(`asked ${cut}: raw classes now`, row.rawClasses); count(`asked ${cut}: slots with ${size(row.itemGroups.length * row.abilityGroups.length)} groups`);
          count(`asked ${cut}: slots with ${size(row.rawClasses)} raw classes now`);
          for (const id of slot.item.keys()) {
            const w = slot.item.get(id), kind = !w.answers.length ? 'quiet' : w.acts ? 'acts' : w.changes ? 'changes' : 'numbers', now = !id ? 'none' : refuted.has(id) ? 'refuted' : inert.has(id) ? 'inert' : part.trivial ? 'trivial' : 'apart';
            count(`asked ${cut}: item ${kind}, 2A ${now}`);
            if (kind === 'quiet' && now === 'refuted' || kind !== 'quiet' && now === 'inert') count(`asked odd: ${id} ${w.answers[0]?.replace(/^\d+:/, '').slice(0, 60) ?? 'quiet'}, 2A ${now}`);
            if (kind === 'quiet' && now === 'apart') count(`asked quiet but apart: ${id}`);
            const told = x => x.what.replace(/(prints -?\w+ ).*/, '$1').slice(0, 60);
            const how = w.acts ? `${w.changes && w.changes.seq < w.acts.seq ? 'changes, then ' : ''}${told(w.acts)}${w.acts.reads.length ? ` [${w.acts.reads}]` : ''}` : w.changes ? told(w.changes) : w.answers.length ? 'numbers' : 'quiet';
            count(`asked how ${cut}: ${how}, 2A ${now}`);
            if (now === 'refuted') count(`asked refuted: ${id} ${how}`);
          }
          for (const [from, n] of slot.direct.item) count(`asked item read by ${from}`, n);
          for (const [from, n] of slot.direct.ability) count(`asked ability read by ${from}`, n);
          const keptAbilities = new Set(part.abilities.map(toID));
          for (const w of slot.ability.values()) count(`asked ability ${w.acts ? 'acts' : w.changes ? 'changes' : w.answers.length ? 'numbers' : 'quiet'}, 2A ${keptAbilities.has(w.id) ? 'kept' : 'refuted'}`);
          for (const w of slot.ability.values()) if (!keptAbilities.has(w.id)) count(`asked refuted ability: ${w.id} ${(w.acts || w.changes)?.what.slice(0, 60) ?? (w.answers.length ? 'numbers' : 'quiet')}`);
        }
      }
      count('asked ms', out.ms); count('asked calls', out.calls); count('asked questions', out.asked);
      count(`asked play ${out.log.length === refBase.rawLog.length ? 'the same' : 'DIFFERENT'}`);
      if (process.env.ENCOREABLE_ASKED === 'show') process.stderr.write(`[asked] ${JSON.stringify({ questions: out.asked, calls: out.calls, ms: out.ms, same: out.log.length === refBase.rawLog.length && out.log.every((l, n) => l === refBase.rawLog[n] || l.startsWith('|t:|')) })}\n`);
    }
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
    // A Pokemon is as wide as its widest class, and one never read is as wide
    // as before. A class its first run contradicts has its dice swept at once,
    // since the reads can leave nothing for that. But one sweep can cost as much
    // as all of them: one that takes a third of what is left stops there, and
    // starts again when every class has been read.
    const contradicted = [];
    const sweep = ({ entry, dbg2, cls, refuted }, within) => {
      const from = eventsNow(), probe = refuted(within);
      count(`closed 2B class probes, ${probe ? 'refuted' : 'kept'} events`, eventsNow() - from);
      entry.events += eventsNow() - from;
      if (!probe) return false;
      count('closed equipment class refuted by simulator');
      dbg2?.(cls, `refuted by its probe (${JSON.stringify(probe.expected)} -> ${JSON.stringify(probe.actual)})`);
      return true;
    };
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
        const preEv = eventsNow();
        const candSets = withItemClause(cloneTeamsWithBoxes(bestSets, (cs, ci) => (cs === s && ci === i ? { item: cls.repItem, ability: cls.repAbil } : {})), s, i);
        const classHidden = prunedHiddenOf(candSets, pid, cls.items.length === 1);
        const patches = diffPatches(candSets);
        const swapLog = patches.length ? patchInputLogTeams(refBase.rawInput, formatid, patches) : best.built.inputLog;

        // Fast exact check on swapped scaffold input log (0 rebuilds!).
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
        let complete = !patches.length, swept = null;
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
          const rest = [...others, ...own];
          const top = guardedClosedCandidate(formatid, dex, refBase, bestSets, channel, known, s, i, field, val, rest, { unswept: true });
          complete = top.divIdx >= refBase.visLines.length && !top.contradicted;
          if (top.contradicted && (!rest.length || top.ours)) {
            swept = { entry, surviving, dbg2, cls, refuted: (within) => {
              const probe = guardedClosedCandidate(formatid, dex, refBase, bestSets, channel, known, s, i, field, val, rest, { top, within, quick: true });
              return probe.contradicted && within() && prove(s, i, field, val, probe, rest, within).refuted && probe;
            } };
          }
        }
        count(`closed 2B class probes, ${complete ? 'replayed whole' : 'kept'} events`, eventsNow() - probeEv);
        entry.events += eventsNow() - probeEv;
        if (swept) {
          const until = readingEvents() + (stage2EventDeadline - readingEvents()) / 3, within = () => withinStage2() && readingEvents() < until;
          if (sweep(swept, within)) continue;
          if (within()) swept = null;
        }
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
        dbg2?.(cls, `diverges, kept on its read (${spreadsLeft(classKn)} spreads)`);
        surviving.push({ items: cls.items, abilities: cls.abilities, knowledge: classKn, wide: isWide, stopped: cls });
        if (swept) contradicted.push({ ...swept, kept: surviving.at(-1) });
      }
    }
    for (const waiting of contradicted) {
      if (!withinStage2()) break;
      if (sweep(waiting, withinStage2)) waiting.surviving.splice(waiting.surviving.indexOf(waiting.kept), 1);
    }
    // Another item can throw a die more or take other spreads. With those it can play the whole battle too,
    // and be read to the end. What is left of a Pokemon is what any of its classes leaves: one that leaves
    // nothing the others do not already needs no play. First comes the one that adds the largest share.
    const sizeOf = c => spreadsLeft(c.knowledge), settled = c => !c.stopped || c.noPlay;
    const addsMost = (q) => {
      if (!q.sum) {
        const [first, ...others] = q.surviving.filter(settled);
        q.sum = first && cloneOneKn(first.knowledge);
        for (const c of others) uniteKnowledge(q.sum, c.knowledge);
      }
      for (const c of q.surviving.filter(c => !settled(c)).sort((a, b) => sizeOf(b) - sizeOf(a))) {
        if (!q.sum) return { c, gain: sizeOf(c) };
        const sum = cloneOneKn(q.sum);
        uniteKnowledge(sum, c.knowledge);
        const gain = spreadsLeft(sum) / spreadsLeft(q.sum);
        if (gain > 1) return { c, gain };
        c.noPlay = true;
      }
      return null;
    };
    // A class read on another play than the rebuild: what either reading rules out is out, and with a play to the end it is done.
    const readOn = async ({ s, i, pid, entry, surviving, dbg2 }, c, candSets, inputLog) => {
      const { stopped: cls } = c, holdsOne = cls.items.length === 1, hidden = prunedHiddenOf(candSets, pid, holdsOne);
      const read = await settleClosedFocus({
        inputLog, observed: lines, channel, baseKnowledge: prunedBaseKn, focusId: pid, hidden, cache: cacheFor(inputLog), simCache, disguiseCandidates,
        deadline, eventDeadline: stage2EventDeadline, focusSet: focusSetFor(pid), ...QUICK_READ,
      });
      if (!withinStage2()) return;
      if (read.empty) {
        surviving.splice(surviving.indexOf(c), 1);
        dbg2?.(cls, 'refuted on another play');
        return;
      }
      if (read.focusKn && !isEmptiedKn(read.focusKn)) c.knowledge = clampTo(read.focusKn, c.knowledge);
      c.wide = sizeOf(c) >= entry.beforeSp;
      if (!read.whole) return;
      delete c.stopped;
      if (read.orders?.length) c.orders = read.orders;
      c.reread = { inputLog, candSets, holdsOne, hiddenKey: hiddenSig(hidden) };
      dbg2?.(cls, `played in full (${sizeOf(c)} spreads)`);
    };
    while (withinStage2()) {
      const next = queued.map(q => ({ q, ...addsMost(q) })).filter(x => x.c).reduce((a, b) => (a && a.gain >= b.gain ? a : b), null);
      if (!next) break;
      const { q, c } = next, { s, i, entry, surviving } = q, from = eventsNow(), at = `p${s + 1}`;
      const own = await playback.playedWith?.(at, i, { item: c.stopped.repItem, ability: c.stopped.repAbil }, CLASS_PLAY);
      count(`closed 2B classes ${own ? 'played in full' : 'not played in full'}`);
      q.sum = null;
      if (own) {
        const teams = cloneTeamsWithBoxes(bestSets, (cs, ci) => { const { item, ability } = own.sets[cs][ci]; return { item, ability }; });
        await readOn(q, c, teams, own.built.inputLog);
        // Others that the rebuild's dice stopped can play on these as they are.
        for (const other of [...surviving]) {
          if (settled(other) || other === c || !withinStage2()) continue;
          const sets = withItemClause(cloneTeamsWithBoxes(teams, (cs, ci) => (cs === s && ci === i
            ? { item: other.stopped.repItem, ability: other.stopped.repAbil } : {})), s, i);
          const patches = diffPatches(sets, teams);
          await readOn(q, other, sets, patches.length ? patchInputLogTeams(own.built.inputLog, formatid, patches) : own.built.inputLog);
        }
      }
      if (c.stopped) c.noPlay = true;
      entry.events += eventsNow() - from;
    }
    for (const { entry, surviving } of queued) {
      if (surviving.some(c => c.stopped)) entry.budgetHit = true;
      for (const c of surviving) { delete c.stopped; delete c.noPlay; }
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
    // It serves the whole team, so it has work of its own, whatever single classes took.
    const finalHidden = prunedHiddenOf(bestSets);
    const tfEv = eventsNow();
    if (stage2bChanged && Date.now() < deadline) {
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
        eventDeadline: Math.max(stage2EventDeadline, readingEvents() + stage2bEventCap), maxPasses: 1, unchangedSkipIds,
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
        // The classes of these items, each cut off from the other items it has.
        const classesOf = (pid, names) => {
          const covered = new Set(names), classes = equipClasses.get(pid) || [];
          for (const c of [...classes]) {
            const items = c.items.filter(name => covered.has(name));
            if (!items.length || items.length === c.items.length) continue;
            classes.push({ ...c, items: c.items.filter(name => !covered.has(name)) });
            c.items = items;
          }
          return classes.filter(c => covered.has(c.items[0]));
        };
        const unfinishedOf = [...unfinished];
        // A holder keeps what any of its classes leaves.
        const cover = (pid) => {
          const classes = equipClasses.get(pid) || [], base = prunedBaseKn.get(pid);
          if (!classes.length) return false;
          const union = cloneOneKn(classes[0].knowledge);
          for (const c of classes.slice(1)) uniteKnowledge(union, c.knowledge);
          tighten(union);
          const bound = clampTo(union, base);
          if (spreadsLeft(bound) >= spreadsLeft(base)) return false;
          prunedBaseKn.set(pid, bound);
          const narrow = byClassKnowledge(kn => clampTo(kn, bound));
          for (const c of classes) c.knowledge = narrow(c.knowledge);
          return true;
        };
        // Each group was read on the rebuild, with the item it holds there among its own. Where that one takes part in
        // a hit it leaves a group more than its own items do. So the widest is read again without it, the one of them
        // that does the least in its place, for as long as that tells more.
        const readWithoutHeld = async () => {
          for (const { s, i, pid, abilities } of unfinishedOf) {
            const held = bestSets[s][i].item || '', gone = new Set(), read = new Set();
            classesOf(pid, [held]);
            while (withinGroups()) {
              const classes = equipClasses.get(pid) || [], volume = byClassKnowledge(kn => spreadsLeft(kn));
              const open = classes.filter(c => toID(c.items[0]) !== toID(held) && !read.has(c.knowledge)), most = Math.max(0, ...open.map(c => volume(c.knowledge)));
              const pool = [...new Set(open.filter(c => volume(c.knowledge) === most).flatMap(c => c.items))].sort((a, b) => itemHooks(a) - itemHooks(b));
              if (!pool.length) break;
              const candSets = withItemClause(cloneTeamsWithBoxes(bestSets, (cs, ci) => (cs === s && ci === i ? { item: pool[0] } : {})), s, i), patches = diffPatches(candSets);
              const last = refBase.moveInfoByPid.get(pid)?.lastTurn ?? Infinity, inputLog = patches.length ? patchInputLogTeams(refBase.rawInput, formatid, patches) : best.built.inputLog;
              const { empty, focusKn } = await settleClosedFocus({
                inputLog, observed: lines, channel, baseKnowledge: prunedBaseKn, focusId: pid, cache: cacheFor(inputLog), simCache, disguiseCandidates, deadline, eventDeadline: until,
                hidden: { ...prunedHiddenOf(candSets, pid, pool.length === 1), [pid]: { ...(pool.length > 1 ? { items: pool } : {}), ...(abilities ? { abilities } : {}) } },
                focusSet: focusSetFor(pid), beforeTurn: last + 1 < full ? last + 1 : Infinity, ...QUICK_READ,
              });
              count(`closed item groups read without the rebuild's item, ${empty ? 'emptied' : focusKn && spreadsLeft(focusKn) < most ? 'narrower' : 'as wide'}`);
              const own = classesOf(pid, pool);
              if (empty) {
                for (const name of pool) gone.add(name);
                equipClasses.set(pid, equipClasses.get(pid).filter(c => !own.includes(c)));
                continue;
              }
              const narrow = byClassKnowledge(kn => (focusKn ? clampTo(focusKn, kn) : kn));
              for (const c of own) read.add(c.knowledge = narrow(c.knowledge));
              if (Math.max(...own.map(c => volume(c.knowledge))) >= most) break;
            }
            if (gone.size && equipClasses.get(pid).length) survivingItems.set(pid, survivingItems.get(pid).filter(name => !gone.has(name)));
            if (cover(pid)) count('closed holders narrowed without the item of the rebuild');
          }
        };
        // One odd item leaves the group it is in as wide as it is by itself, and then the half with it as well. So the
        // group that adds most to its holder is halved until that item is alone or neither half tells more.
        const splitOn = async () => {
          for (const { s, i, pid, abilities } of unfinishedOf) {
            const last = refBase.moveInfoByPid.get(pid)?.lastTurn ?? Infinity, settled = new Set();
            while (withinGroups()) {
              const classes = equipClasses.get(pid) || [], kinds = [];
              for (const c of classes) {
                const alike = kinds.find(kn => sameClassKnowledge(kn, c.knowledge));
                if (alike) c.knowledge = alike;
                else kinds.push(c.knowledge);
              }
              const without = kn => kinds.reduce((sum, other) => {
                if (other === kn) return sum;
                if (!sum) return cloneOneKn(other);
                uniteKnowledge(sum, other);
                return sum;
              }, null);
              const all = without(null), added = kn => (kinds.length > 1 ? spreadsLeft(all) - spreadsLeft(without(kn)) : Infinity);
              const most = kinds.filter(kn => !settled.has(kn)).map(kn => ({ kn, adds: added(kn) })).filter(x => x.adds > 0).reduce((a, b) => (a && a.adds >= b.adds ? a : b), null);
              if (!most) break;
              const wide = spreadsLeft(most.kn), pool = [...new Set(classes.filter(c => c.knowledge === most.kn).flatMap(c => c.items))];
              let told = false;
              for (const half of pool.length > 1 ? split(pool) : []) {
                if (!withinGroups()) break;
                const { empty, focusKn } = await settleClosedFocus({
                  inputLog: best.built.inputLog, observed: lines, channel, baseKnowledge: prunedBaseKn, focusId: pid, cache: cacheFor(best.built.inputLog), simCache, disguiseCandidates,
                  deadline, eventDeadline: until, hidden: { ...finalHidden, [pid]: { items: [...new Set([bestSets[s][i].item || '', ...half.pool])], abilities } },
                  focusSet: focusSetFor(pid), beforeTurn: last + 1 < full ? last + 1 : Infinity, ...QUICK_READ,
                });
                count('closed item groups split on');
                if (empty || !focusKn) continue;
                const both = clampTo(focusKn, most.kn);
                if (spreadsLeft(both) >= wide) continue;
                told = true;
                for (const c of classesOf(pid, half.pool)) if (c.knowledge === most.kn) c.knowledge = both;
              }
              if (!told) settled.add(most.kn);
            }
            if (cover(pid)) count('closed holders narrowed by splitting on');
          }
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
            const narrow = byClassKnowledge(kn => clampTo(read.focusKn, kn));
            for (const c of classesOf(pid, pool || [item])) c.knowledge = narrow(c.knowledge);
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
        if (channel) {
          await readWithoutHeld();
          await splitOn();
          applyItemCuts();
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

// What an inference spent, with that of every other one it ran.
const tally = () => {
  const work = { rounds: 0, rebuilds: 0, probes: 0, passes: 0 }, lost = [], limits = new Set();
  const absorb = (res) => {
    for (const k of Object.keys(work)) work[k] += res.work[k] || 0;
    lost.push(...(res.lost || []));
    for (const l of res.limits) limits.add(l);
    return res;
  };
  return { work, lost, limits, absorb };
};
// Every spread each Pokemon could have before anything is read.
const blankOf = ({ formatid, sets, known, allSpent = false, pin }) => {
  const dex = Dex.forFormat(formatid), blank = new Map();
  for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) {
    const id = `p${s + 1}:${i}`;
    blank.set(id, freshKnowledge(set, known[s], allSpent && pin?.id !== id, dex));
    if (pin?.id === id) pinKnowledge(blank.get(id), pin.evs);
  }
  return blank;
};
const emptied = kn => !kn.keys.includes(1) || FLAT.some(x => !kn.dom[x].includes(1));
// How many teams the search tries for another reading of who came in.
const OTHER_READING_TRIALS = 96;

/**
 * Reads what one play of the battle proves of the Stat Points of every side marked unknown. The search
 * finds that play (`playback`): the whole replay line for line, or as much of it as it can.
 *
 * @param sets     both teams as set objects - everything the sheets publish. A
 *                 known side's sets carry their real Stat Points.
 * @param known    `[p1Known, p2Known]`
 * @param allSpent assume every unknown set spends all 66 points, as real sets do.
 *                 An assumption, not evidence: off unless asked for.
 * @param deadline a time from Date.now() past which nothing is searched or read
 *                 further - for a page that waits on it; none by default, so the
 *                 answer never depends on the machine's speed
 * @param forced   the switch-ins that were the Illusion user, each other one the Pokemon shown
 * @param readings read every switch-in that nothing settles both ways (`spareDisguises`)
 * @param pin      one inferred Pokemon's fixed Stat Points. Its nature is still
 *                 read from the set or inferred, as without the pin.
 * @param pinStart what was inferred without the pin, by Pokemon
 * @param truth    the spreads the battle was really played with, by Pokemon
 *                 (`p2:0`), where a grader knows them: nothing is decided by
 *                 them. Each step that removes one is reported (`lost`).
 * @param hidden   with a closed sheet, what each inferred Pokemon could hold or
 *                 have in place of an item or ability the log never showed:
 *                 `{ [id]: { items, abilities } }`, null for one the log showed.
 *                 Each hit and speed is read under every one of them.
 * @param finalIfRebuilt read nothing unless the play is the whole replay
 * @returns the surviving spreads per Pokemon, the events that removed the rest and the play; `work`,
 *          what it spent with what every other reading of an Illusion spent added in: `rebuilds`, the
 *          teams the search played, `probes`, the runs of the battle those took, `passes`, every
 *          evidence pass. With no deadline two runs give the same counts on any machine. `stop`, why it ended (`complete`, `searches`, `trialTeams`, `impossible`),
 *          and `limits`, every limit that cut a search short on the way.
 */
async function readPlay(options) {
  const { formatid, sets, known, observed, channel = 1, forced = null, readings = true, finalIfRebuilt = false, budgetScale = 1,
    pin = null, pinStart = null, truth = null, deadline = Infinity, eventDeadline = Infinity, finalBefore = Infinity,
    // Keep the cross-Pokemon links. `false` leaves a spread a hit already ruled out beside its partner.
    joints: wantJoints = true, onProgress = () => {}, simCache = new Map() } = options;
  let { hidden = null } = options;
  const started = Date.now(), dex = Dex.forFormat(formatid), lines = observed.filter(l => typeof l === 'string');
  const { work, lost, limits, absorb } = tally(), blank = blankOf(options);
  const overBudget = () => Date.now() >= deadline || readingEvents() >= eventDeadline;
  const markBudgetLimit = () => { limits.add(Date.now() >= deadline ? 'deadline' : 'eventCap'); };
  // The sides inferred: their spreads in a rebuild are guesses.
  const guessed = [0, 1].filter(s => !known?.[s]).map(s => `p${s + 1}`);
  // Packed rebuild teams lose which abilities are assumptions.
  const disguiseCandidates = new Set(sets.flatMap((team, s) => team.flatMap((set, i) => (couldDisguise(dex, set) ? [`p${s + 1}:${i}`] : []))));
  const evidencePass = options => readEvidence({ ...options, disguiseCandidates });
  const playback = options.playback || await (readings && !forced?.length ? searchReadings(options) : searchReplay(options));
  const { built, picks } = playback;
  onProgress('evidence: reading what each line proves');
  Object.assign(work, playback.work, { rounds: 1 + (playback.work.rounds || 0) });
  const settle = async (inputLog, knowledge, cache, record, beforeTurn) => {
    const counts = () => new Map([...knowledge].map(([id, kn]) => [id, spreadsLeft(kn)]));
    let readJoints = null;
    const natureJoints = wantJoints ? new Map() : null;
    const passOrdersRead = new Map();
    const keepOrders = pass => {
      for (const o of pass.orders || []) passOrdersRead.set(orderKey(o), o);
    };
    let first = null;
    let afterFirst = null;
    let passes = 0;
    const gone = () => new Set([...knowledge].filter(([id, kn]) => truth[id] && !kn.known && !containsSpread(kn, truth[id])).map(([id]) => id));
    let was = truth ? gone() : null;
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
          const named = [...passOrdersRead.values()].filter(o => o.fast === id || o.slow === id);
          by = named.filter(o => (o.strict
            ? speedOf(o.fast, o.tf, Math.max) <= speedOf(o.slow, o.ts, Math.min)
            : speedOf(o.fast, o.tf, Math.max) < speedOf(o.slow, o.ts, Math.min)));
          if (!by.length) by = named;
          by = by.map(o => ({ turn: o.turn, what: o.what || `${o.fast} before ${o.slow}` }));
        }
        lost.push({ id, real: fullEvs(truth[id]), step, ...(forced?.length ? { reading: [...forced] } : {}), by: by.slice(0, 6) });
      }
      was = now;
    };
    if (!record) {
      for (const kn of knowledge.values()) while (!kn.known && tighten(kn));
      if ([...knowledge.values()].some(kn => !kn.known && emptied(kn))) {
        return {
          events: [], orders: [], checks: [], cutoff: null, seen: new Set(), afterFirst: null, passes: 0,
        };
      }
    }
    const multiIds = [...knowledge].filter(([, kn]) => !kn.known && kn.natures).map(([id]) => id);
    if (!multiIds.length) {
      while (passes < 8 * budgetScale) {
        if (passes > 0 && overBudget()) { markBudgetLimit(); break; }
        // Only the last pass supplies links. Release the previous pass's
        // tables before running another simulation.
        readJoints = null;
        const before = truth ? cloneKnowledge(knowledge) : null;
        const pass = await evidencePass({ inputLog, observed: lines, channel, knowledge, cache, simCache, record: record && !first, beforeTurn, joints: wantJoints ? 'deferred' : false, hidden });
        if (pass.readJoints) {
          readJoints = pass.readJoints;
          delete pass.readJoints;
        }
        keepOrders(pass);
        passes++;
        work.passes++;
        let moved = false;
        for (const r of pass.recs) moved = intersectKnowledge(knowledge.get(r.id), r.keys, r.flat, r.ties) || moved;
        if (truth) await report('evidence', before);
        moved = orderSpeeds(knowledge, pass.orders || []) || moved;
        if (truth) await report('orders');
        for (const kn of knowledge.values()) moved = tighten(kn) || moved;
        if (truth) await report('budget');
        if (!first) {
          first = pass;
          if (record) afterFirst = counts();
        }
        if (!moved) break;
        if (passes === 8 * budgetScale) limits.add('evidencePasses');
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
      while (passes < 8 * budgetScale) {
        if (passes > 0 && overBudget()) { markBudgetLimit(); break; }
        readJoints = null;
        const before = truth ? cloneKnowledge(knowledge) : null;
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
        const moveVetoes = !first && options.moveVetoes ? new Map() : null;
        const keepBaseLinks = wantJoints && [...knowledge.values()].filter(jointSlice).length > 1;
        const basePass = await evidencePass({
          inputLog, observed: lines, channel, knowledge, cache, simCache, record: needRecord, beforeTurn,
          joints: keepBaseLinks ? 'deferred' : false, hidden,
          // Read the union once.
          natureHits: !first,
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
        const passOrders = basePass.orders || [];
        baseMoved = orderSpeeds(knowledge, passOrders) || baseMoved;
        for (const kn of knowledge.values()) baseMoved = tighten(kn) || baseMoved;

        const seenNow = new Set(basePass.recs.filter(r => r.seen).map(r => r.id));
        const needNatureSet = new Set(basePass.recs.filter(r => r.seen && r.needsNaturePass).map(r => r.id));
        const activeMulti = multiIds.filter(id => seenNow.has(id));
        const subTargets = (passes > 1 && !baseMoved && !prevSubMoved ? [] : activeMulti.filter(id => needNatureSet.has(id)));
        const subEvents = new Map();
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
            // others, as the base pass reads them.
            const pass = () => evidencePass({ inputLog, observed: lines, channel, knowledge: passKn, cache, simCache, record: needRecord, beforeTurn, joints: keepLinks ? 'deferred' : false, hidden, natureHits: !first ? id : false, natureOf: id, focusSet: keepLinks ? null : subFocus });
            // The links are this nature's own, so its pass is never shared.
            const { pass: subPass, shared } = keepLinks ? { pass: await pass(), shared: false } : await readNature(n, seedSub, pass);
            if (!shared) work.passes++;
            const r = subPass.recs.find(x => x.id === id);
            if (r && aliveSub(sub) && intersectKnowledge(sub, r.keys, r.flat, r.ties)) { tighten(sub); subMoved = true; movedSet.add(n); }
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

        if (truth) await report('evidence', before);
        if (anySubMoved) {
          const beforePost = new Map(activeMulti.map(oid => [oid, spreadsLeft(knowledge.get(oid))]));
          anySubMoved = orderSpeeds(knowledge, passOrders) || anySubMoved;
          if (truth) await report('orders');
          for (const kn of knowledge.values()) anySubMoved = tighten(kn) || anySubMoved;
          if (truth) await report('budget');
          for (const oid of activeMulti) {
            if (spreadsLeft(knowledge.get(oid)) < beforePost.get(oid)) {
              nextMovedIds.add(oid);
              nextMovedNatures.delete(oid);
            }
          }
        } else if (truth) {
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
          };
          if (record) afterFirst = counts();
        }
        if (!moved) break;
        if (passes === 8 * budgetScale) limits.add('evidencePasses');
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
      seen: new Set(first.recs.filter(r => r.seen).map(r => r.id)),
      partners: new Map(first.recs.map(r => [r.id, r.partners || []])),
      hitPartners: new Map(first.recs.map(r => [r.id, r.hitPartners || []])),
      coupled: first.coupled ?? Infinity,
      afterFirst,
      passes,
      joints: passJoints,
    };
  };

  const before = finalBefore < Infinity ? Math.min(finalBefore, forcedBefore(lines, built.forced)) : Infinity;
  if (!hidden && before < Infinity) hidden = {};
  const final = blankOf(options);
  for (const [id, p] of pinStart || []) if (id !== pin.id) final.set(id, unpackKnowledge(p.knowledge));
  const cache = options.finalCache || new Map(built.rawLog ? [['scaffold', built]] : []);
  const readFrom = eventsNow();
  const result = before === 0 || !built.report.complete && finalIfRebuilt
    ? { events: [], orders: [], checks: [], cutoff: null, seen: new Set(), passes: 0, joints: [], afterFirst: null }
    : await settle(built.inputLog, final, cache, !pinStart, before);
  if (result.passes) {
    count('settle final');
    count('settle final passes', result.passes);
    count('settle final events', eventsNow() - readFrom);
  }
  const finalOrderMap = new Map(result.orders.map(o => [orderKey(o), o]));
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
        inputLog: built.inputLog, observed: lines, channel, knowledge: final,
        cache, simCache, record: false, joints: 'deferred', traceOnly: true, hidden,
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

  const itemConflict = built.report.complete && (pin || ((expandedFormat(formatid) || closedPlayerView(formatid, channel)) && sets.some(team => team.some(set => set?.boxes))))
    && sets.some(team => itemClauseProblems(formatid, team)?.length);
  // With a pin, what the battle proves up to where it got can leave another nothing.
  const stop = itemConflict ? 'item-clause' : built.report.complete ? 'complete' : [...final.values()].some(kn => !kn.known && emptied(kn)) ? 'impossible' : playback.capped ? 'trialTeams' : 'searches';
  if (stop === 'trialTeams' || stop === 'searches') limits.add(stop);
  return spareDisguises({
    complete: built.report.complete && !itemConflict,
    rounds: work.rounds,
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
    warnings: [],
    lost,
    stop,
    partners: result.partners,
    hitPartners: result.hitPartners,
    coupled: result.coupled ?? Infinity,
  });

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
  async function spareDisguises(res) {
    // The readings below add to `limits`, which `res` carries a copy of.
    const done = () => Object.assign(res, { limits: [...limits].sort() });
    // A closed prefix ends before the identities branch. Alternate
    // readings can still help a search that has not rebuilt the log.
    if (!readings || (res.complete && finalBefore < Infinity)) return done();
    const packed = sets.map((team, s) => Teams.pack(team.map((set, i) => startingForme(formatid, { ...set, ...(set.nature ? {} : { nature: picks[s][i].nature || 'Serious' }), evs: picks[s][i] }))));
    const given = forced || [];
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
      const forcedSets = setsForForced(sets, known, lines, formatid, nextForced, pin?.id, channel);
      return absorb(await inferSpreads({
        ...options, sets: forcedSets, playback: null, pinStart: null, forced: nextForced, readings: false, deferSharedAttacks: true,
        maxTrials: OTHER_READING_TRIALS,
      }));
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
          Object.assign(res, { complete: true, built: other.built, sets: other.sets, picks: other.picks, stop: other.stop });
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
 * dispatched for it, and `cpu`, its CPU seconds (null where the runtime cannot say).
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
    const evs = expandedFormat(options.formatid) && trainingFor(options.formatid).evs;
    if (options.pin && !evs) options = { ...options, sets: setsWithPinnedItem(options.sets, options.formatid, options.pin) };
    const closed = evs || !options.playback && options.sets.some((team, s) => !options.known?.[s] && team.some(set => set?.boxes));
    res = await (closed ? inferClosed(options) : readPlay(options));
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
  maxProbes = 600, outside = false, onProgress = () => {},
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
      const built = await rebuildTeams({
        formatid, packedTeams, playerNames, observed, channel, battleDate, sampleSeed, maxProbes, from: { sets: inf.sets, built: inf.built },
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
