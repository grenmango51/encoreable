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

import { hearEquipment, startingForme } from './hearing.mjs';
import { createRequire } from 'module';

import { expandedFormat } from '../formats.mjs';
import { checkedTeam, guessTeam, replayMovePool, trainingFor } from '../replay-teams.mjs';
import { evSliders, inferEVs } from './evs.mjs';
import { battleLines, illusionStays, unmaskIllusion, unsettledStays } from '../protocol.mjs';
import {
  HP_FIELD, couldDisguise, disguisableStays,
  identName, identSide, keepRules, setsIllusion, splitTurns, tagsOf, trialDisguises, unsettledDisguises,
} from '../reconstruct.mjs';
import { forcedBefore, illusionEntrances, illusionSheetsFromLog, sameSheet, setsFromLog, withPreviewed } from '../replay-source.mjs';
import {
  BUDGET, FLAT, SPAN, STAT_IDS, cloneKnowledge, containsSpread, freshKnowledge, fullEvs,
  intersectKnowledge, maskKeys, packKnowledge, pinKnowledge, sameNatureKnowledge, spreadAt, spreadsLeft, summarise,
  orderSpeeds, speedOrderKey, syncKnowledge, tighten, uniteKnowledge, unpackKnowledge,
} from './knowledge.mjs';
import { broughtSpecies, closedPlayerView, closedUsageFor, closedUsageShares, formatAbilities, formatGuesses, requiredItems, shownAbilities, withinUsageCut } from './usage.mjs';
import { searchReplay, workings } from './replay-search.mjs';
import { NATURE_ITSELF, NATURE_STATS, evidencePass as readEvidence, readingEvents } from './evidence.mjs';
import { applyJoints, indexJoints, projectSharedAttacks, projectTeamConsistency } from './joints.mjs';
import { clearCensus, count, eventsNow, takeCensus, useEvents } from './census.mjs';

const require = createRequire(import.meta.url);
const { Battle, Dex, TeamValidator, Teams, toID } = require('pokemon-showdown');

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

/** Drops from `survivingItems` and `survivingAbilities` what the replay rules out, and gives what was heard (`hearing.mjs`). */
function hearClosedEquipment({ formatid, built, bestSets, observed, channel, known, fielded, survivingItems, survivingAbilities, deadline, budgetScale = 1 }) {
  const ids = fielded.map(({ s, i }) => `p${s + 1}:${i}`), from = eventsNow();
  const heard = hearEquipment({
    formatid, built, sets: bestSets, observed, channel, known, within: () => Date.now() < deadline && eventsNow() - from < HEARING_EVENTS * budgetScale,
    lists: new Map(ids.map(id => [id, { item: survivingItems.get(id).map(toID), ability: survivingAbilities.get(id).map(toID) }])),
  });
  for (const id of ids) {
    for (const [field, surviving] of [['ability', survivingAbilities], ['item', survivingItems]]) {
      const kept = surviving.get(id).filter(v => !heard.out.has(`${id}|${field}|${toID(v)}`));
      if (!kept.length) continue;
      count(`heard ${field}s ruled out`, surviving.get(id).length - kept.length);
      surviving.set(id, kept);
    }
  }
  if (globalThis.process?.env?.ENCOREABLE_CLOSED_DEBUG) for (const [k, why] of heard.why) globalThis.process.stderr.write(`[heard] ${k}: ${heard.out.has(k) ? 'out' : 'kept'}, ${why}\n`);
  return heard;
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
      return { pass: from.pass, shared: true };
    }
    // The caller narrows its knowledge in place once the pass is read.
    const before = cloneKnowledge(new Map([[id, sub]])).get(id);
    const read = await pass();
    if (from && said(from.pass) !== said(read)) {
      throw new Error(`VERIFY_NATURES: ${id} reads otherwise as ${nature} than as ${from.nature} (read ${from.pass.natureRead})`);
    }
    if (!from && read.natureRead !== undefined && !read.hiddenTaint) done.push({ nature, sub: before, pass: read });
    return { pass: read, shared: false };
  };
}

/**
 * One evidence pass over the rebuild with `hidden` open, for all or for `focusId` alone (`alone`:
 * the hits of others say nothing of it, as where its foes are known). With `natures`, every Pokemon
 * whose hits ask for its nature is read again under each it still has.
 */
async function readHidden({ built, observed, channel, knowledge, focusId = null, alone = false, hidden, cache, simCache, natures = false, deadline }) {
  const kn = cloneKnowledge(knowledge), ours = focusId ? [focusId] : [...kn.keys()];
  const pass = on => readEvidence({
    inputLog: built.inputLog, observed, channel, cache, simCache, record: false, joints: false, hidden: Object.keys(hidden).length ? hidden : null, disguiseCandidates: new Set(), focusSet: alone ? new Set([focusId]) : null, ...on,
  });
  const { recs, orders = [] } = await pass({ knowledge: kn, natureHits: { project: focusId || true } });
  const settle = () => { orderSpeeds(kn, orders); for (const id of ours) tighten(kn.get(id)); };
  for (const r of recs) if (ours.includes(r.id)) intersectKnowledge(kn.get(r.id), r.keys, r.flat, r.ties, null, r.natureSupport);
  settle();
  for (const { id } of natures ? recs.filter(r => r.seen && r.needsNaturePass && kn.get(r.id)?.natures) : []) {
    const own = kn.get(id), readNature = natureReader(Dex, id);
    let moved = false;
    for (const [nature, sub] of own.natures) {
      if (isEmptiedKn(sub) || Date.now() >= deadline) continue;
      const { pass: { recs: [...read] } } = await readNature(nature, sub, () => pass({ knowledge: new Map(kn).set(id, sub), natureHits: id, natureOf: id }));
      const r = read.find(x => x.id === id);
      if (r && intersectKnowledge(sub, r.keys, r.flat, r.ties)) { tighten(sub); moved = true; }
    }
    if (moved) { syncKnowledge(own); settle(); }
  }
  return { knowledge: kn, orders };
}

// Simulator events for hearing what the replay rules out, and for reading the classes that are left.
const HEARING_EVENTS = 5_000_000, CLASS_EVENTS = 5_000_000;

async function inferClosed(options) {
  options = { ...options, formatid: withPreviewed(options.formatid, options.observed) };
  const { formatid, known, observed, channel = 1, deadline = Infinity, budgetScale = 1 } = options;
  const player = expandedFormat(formatid) || closedPlayerView(formatid, channel);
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
          own = await playback.playedWith(`p${s + 1}`, i, { item, ability, [field]: value }, { maxProbes: 64, maxTrials }, sets => rareIn(sets) < rareIn(currentSets));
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
    return inferEVs(options, playback, { candidatesFor, fielded, hear: hearClosedEquipment });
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
  // `hidden`: what each Pokemon could have in place of what it holds here.
  const readPlayback = async (hidden, caches = {}) => {
    best = absorb(await inferSpreads({
      ...options, sets: bestSets, playback, forced: playback.built.forced, readings: false, deferSharedAttacks: true,
      finalIfRebuilt: true, hidden, finalBefore, joints: false, ...caches,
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
  // Everything the log leaves open for a Pokemon, by its id.
  const listed = () => {
    const lists = { item: new Map(), ability: new Map() };
    for (const [s, team] of bestSets.entries()) {
      for (const [i, set] of known?.[s] ? [] : team.entries()) {
        for (const field of ['item', 'ability']) lists[field].set(`p${s + 1}:${i}`, set.boxes?.[field] === 'assumed' ? candidatesFor(s, i, field, bestSets) : [set[field] || '']);
      }
    }
    propagateClosedItemClause(bestSets, known, lists.item, itemClause);
    return lists;
  };
  /** Takes what the replay rules out of `lists`, and says what it heard. */
  const hear = (built, lists) => {
    options.onProgress?.('closed sheet: trying each unseen item and ability');
    const heard = hearClosedEquipment({
      formatid, built, bestSets, observed, channel, known, fielded, survivingItems: lists.item, survivingAbilities: lists.ability, deadline, budgetScale,
    });
    propagateClosedItemClause(bestSets, known, lists.item, itemClause);
    return heard;
  };
  const equipmentFrom = (lists, classesOf = () => null) => new Map(best.pokemon.filter(p => !p.known).map(({ id }) => {
    const items = lists.item.get(id) || [''], abilities = lists.ability.get(id) || [];
    return [id, { items, abilities, classes: classesOf(id) ?? [{ items, abilities, knowledge: best.knowledge.get(id) }] }];
  }));
  if (!runStage2) {
    await readPlayback(hiddenOf(bestSets));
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
      const lists = listed(), { out } = hear(best.built, lists);
      if (out.size) count('closed equipment refuted before an incomplete rebuild stopped', out.size);
      equipment = equipmentFrom(lists);
    }
    }
  } else {
    // Heard before it is read: every value ruled out is a combination less for each hit.
    const lists = listed(), { alike, pairs } = hear(built, lists), from = eventsNow();
    const idOf = ({ s, i }) => `p${s + 1}:${i}`;
    const hooksOf = (field, value) => (value ? Object.keys((field === 'item' ? dex.items : dex.abilities).get(value)).filter(k => /^on[A-Z]/.test(k)).length : 0);
    /** `values` of a Pokemon by what they did in the replay: in each group what the rebuild holds, then those with the least to say. */
    const grouped = (id, field, values) => {
      const groups = new Map(), held = toID(bestSets[id[1] - 1][id.split(':')[1]][field]);
      for (const v of values) { const key = alike(id, field, toID(v)); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(v); }
      return [...groups.values()].map(group => group.sort((a, b) => (toID(b) === held) - (toID(a) === held) || hooksOf(field, a) - hooksOf(field, b)));
    };
    // What the others could have while `id` has `as`. Of values that do the same a few are enough: with a team of six,
    // Item Clause still leaves one of them to whoever could hold any.
    const TEAM = 6;
    const hiddenBut = (id = null, as = null) => {
      const out = as ? { [id]: as } : {}, taken = itemClause && as?.items.length === 1 ? toID(as.items[0]) : '';
      for (const slot of fielded) {
        const other = idOf(slot);
        if (other === id) continue;
        const items = lists.item.get(other).filter(x => !taken || other[1] !== id[1] || toID(x) !== taken);
        out[other] = { items: grouped(other, 'item', items).flatMap(g => g.slice(0, TEAM)), abilities: grouped(other, 'ability', lists.ability.get(other)).map(([a]) => a) };
      }
      return out;
    };
    // Every reading is of the one rebuilt battle, and shares its tables.
    const simCache = new Map(), cache = new Map(built.rawLog ? [['scaffold', built]] : []);
    await readPlayback(hiddenBut(), { simCache, finalCache: cache });
    options.onProgress?.('closed sheet: rebuilt, narrowed under every hidden item and ability');

    // ---- one class of equipment at a time
    // What did the same wherever it was heard is one class, and the least of it stands for the rest. A Pokemon keeps
    // what any of its classes leaves it. A list that got shorter is a reason to read the teammates' classes again.
    const kn = cloneKnowledge(best.knowledge), classes = new Map();
    const until = readingEvents() + CLASS_EVENTS * budgetScale, within = () => Date.now() < deadline && readingEvents() < until;
    const clampTo = (x, bound) => {
      const out = cloneOneKn(bound);
      if (x && !isEmptiedKn(x) && intersectKnowledge(out, x.keys, x.dom, x.ties, x.natures)) tighten(out);
      return isEmptiedKn(out) ? cloneOneKn(bound) : out;
    };
    for (const slot of fielded) {
      const id = idOf(slot), ruled = pairs.get(id) ?? new Set(), goes = (x, a) => !ruled.has(`${toID(x)}|${toID(a)}`), own = [];
      for (const items of grouped(id, 'item', lists.item.get(id))) {
        for (const abilities of grouped(id, 'ability', lists.ability.get(id))) {
          const c = { items: items.filter(x => abilities.some(a => goes(x, a))), abilities: abilities.filter(a => items.some(x => goes(x, a))), knowledge: kn.get(id), orders: best.orders };
          if (c.items.length && c.abilities.length) own.push(c);
        }
      }
      classes.set(id, own);
    }
    /** Leaves `id` what its classes leave it, of the items its team leaves it. Whether that is less than it was. */
    const settle = (id) => {
      const before = spreadsLeft(kn.get(id)), allowed = new Set(lists.item.get(id).map(toID)), all = classes.get(id);
      for (const c of all) c.items = c.items.filter(x => allowed.has(toID(x)));
      const left = all.filter(c => !c.empty && c.items.length);
      if (!left.length) { count('closed holders no class of theirs can be'); return false; }
      const union = cloneOneKn(left[0].knowledge);
      for (const c of left.slice(1)) uniteKnowledge(union, c.knowledge);
      tighten(union);
      kn.set(id, clampTo(union, kn.get(id)));
      for (const c of left) c.knowledge = clampTo(c.knowledge, kn.get(id));
      classes.set(id, left);
      for (const [field, of] of [['item', 'items'], ['ability', 'abilities']]) lists[field].set(id, lists[field].get(id).filter(x => left.some(c => c[of].includes(x))));
      return left.length < all.length || spreadsLeft(kn.get(id)) < before;
    };
    const open = fielded.filter(slot => ['item', 'ability'].some(f => lists[f].get(idOf(slot)).length > 1)).sort((a, b) => classes.get(idOf(a)).length - classes.get(idOf(b)).length);
    for (let pass = 0, moved = open.length > 0; moved && pass < 3; pass++) {
      moved = false;
      for (const slot of open) {
        const id = idOf(slot);
        for (const c of classes.get(id)) {
          const as = { items: c.items.slice(0, TEAM), abilities: c.abilities.slice(0, 1) };
          const hidden = hiddenBut(id, as), asked = JSON.stringify(Object.entries(hidden).sort());
          if (c.asked === asked) continue;
          if (!within()) { count('closed classes kept unread at the budget'); continue; }
          const read = await readHidden({ built: best.built, observed: lines, channel, knowledge: kn, focusId: id, alone: known.some(Boolean), hidden, cache, simCache, natures: false, deadline }), own = read.knowledge.get(id), empty = isEmptiedKn(own);
          count(`closed classes read${pass ? ' again' : ''}, ${empty ? 'ruled out' : spreadsLeft(own) < spreadsLeft(c.knowledge) ? 'narrower' : 'as wide'}`);
          if (globalThis.process?.env?.ENCOREABLE_CLOSED_DEBUG) globalThis.process.stderr.write(`[class] ${id} ${as.items[0] || 'nothing'} (${c.items.length}) ${as.abilities[0]} (${c.abilities.length}): ${empty ? 'ruled out' : spreadsLeft(own)} of ${spreadsLeft(c.knowledge)}\n`);
          Object.assign(c, { asked, empty }, !empty && { knowledge: clampTo(own, c.knowledge), orders: read.orders });
        }
        moved = settle(id) || moved;
      }
      if (propagateClosedItemClause(bestSets, known, lists.item, itemClause)) { moved = true; for (const slot of open) settle(idOf(slot)); }
    }
    // What is now known of each is read once more with everybody's.
    if (Date.now() < deadline) {
      const all = await readHidden({ built: best.built, observed: lines, channel, knowledge: kn, hidden: hiddenBut(), cache, simCache, natures: true, deadline });
      for (const [id, x] of all.knowledge) if (!kn.get(id).known) kn.set(id, clampTo(x, kn.get(id)));
      if (all.orders?.length) best.orders = all.orders;
    }
    count('closed class events', eventsNow() - from);
    for (const p of best.pokemon) {
      if (p.known) continue;
      const own = kn.get(p.id);
      best.knowledge.set(p.id, own);
      Object.assign(p, summarise(own), { afterEvents: spreadsLeft(own), contains: (evs, nature = null) => containsSpread(own, evs, nature) });
    }
    equipment = equipmentFrom(lists, id => classes.get(id)?.map(c => ({ items: c.items, abilities: c.abilities, knowledge: clampTo(c.knowledge, kn.get(id)), ...(c.orders?.length ? { orders: c.orders } : {}) })));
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
  const from = meter();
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
